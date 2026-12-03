import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { neon } from "@neondatabase/serverless";
import { del, head, issueSignedToken, put } from "@vercel/blob";
import { DEFAULT_REEL_DURATION, REEL_MAX_VOICE_PAUSE_SECONDS } from "./reel-duration.js";
import { reelOutputDurationOutOfRange } from "./reel-pipeline.js";
import { longestNarrationPause, loudnessQa, measureLoudness, probeReel, reelTechnicalQa } from "./reel-probe.js";
import { extractFrame } from "./reel-render.js";
import { loadReelContext } from "./reel-runtime.js";
import { fetchArtifact } from "./reel-storage.js";

type Sql = ReturnType<typeof neon>;
export const LOCAL_REEL_MAX_BYTES = 100_000_000;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const sourceFormats = ["POST", "STORY", "CAROUSEL"];

export function localReelPath(profileId: string, sourceId: string, importId: string) {
  if (![profileId, sourceId, importId].every(value => uuid.test(value))) throw new Error("LOCAL_REEL_INPUT_INVALID");
  return `reels/${profileId}/local/${sourceId}/${importId}/video.mp4`;
}

async function localSource(sql: Sql, profileId: string, sourceId: string) {
  const [row] = await sql`select format from public.content_variants where id=${sourceId}::uuid and profile_id=${profileId}::uuid` as Array<{ format: string }>;
  if (!row || !sourceFormats.includes(row.format)) throw new Error("REEL_SOURCE_NOT_ELIGIBLE");
  return loadReelContext(sql, { profile_id: profileId, source_variant_id: sourceId });
}

export async function signLocalReelUpload(sql: Sql, profileId: string, sourceId: string, importId: string, requestedPath: string, token: string) {
  const pathname = localReelPath(profileId, sourceId, importId);
  if (requestedPath !== pathname) throw new Error("LOCAL_REEL_INPUT_INVALID");
  await localSource(sql, profileId, sourceId);
  const validUntil = Date.now() + 15 * 60_000;
  const limits = { allowedContentTypes: ["video/mp4"], maximumSizeInBytes: LOCAL_REEL_MAX_BYTES, validUntil };
  const signed = await issueSignedToken({ pathname, operations: ["put"], ...limits, token });
  return { token: signed, urlOptions: { ...limits, addRandomSuffix: false, allowOverwrite: false } };
}

export async function inspectLocalReelFile(path: string) {
  const probe = await probeReel(path).catch(() => null);
  if (!probe || reelTechnicalQa(probe).status !== "PASS" ||
      reelOutputDurationOutOfRange(probe.videoDurationSeconds ?? probe.durationSeconds, DEFAULT_REEL_DURATION)) {
    throw new Error("LOCAL_REEL_INVALID_MEDIA");
  }
  const loudness = await measureLoudness(path);
  if (loudnessQa(loudness).length) throw new Error("LOCAL_REEL_INVALID_AUDIO");
  const pause = await longestNarrationPause(path, probe.durationSeconds, "anull");
  if (pause > REEL_MAX_VOICE_PAUSE_SECONDS) throw new Error("REEL_VOICE_PAUSE_TOO_LONG");
  return { probe, loudness, pause };
}

export async function importLocalReel(sql: Sql, profileId: string, sourceId: string, importId: string, token: string) {
  const pathname = localReelPath(profileId, sourceId, importId);
  const context = await localSource(sql, profileId, sourceId);
  const matches = async () => (await sql`select v.id
    from public.content_variants v join public.assets a on a.id=v.video_asset_id and a.profile_id=v.profile_id
    where v.id=${importId}::uuid and v.profile_id=${profileId}::uuid and v.content_id=${context.contentId}::uuid
      and v.format='REEL' and a.metadata->>'local_source_variant_id'=${sourceId}`).length > 0;
  if (await matches()) return { variantId: importId };
  const uploaded = await head(pathname, { token }).catch(() => null);
  if (!uploaded) throw new Error("LOCAL_REEL_UPLOAD_MISSING");
  if (uploaded.pathname !== pathname || uploaded.size < 1 || uploaded.size > LOCAL_REEL_MAX_BYTES || uploaded.contentType !== "video/mp4") {
    throw new Error("LOCAL_REEL_INVALID_MEDIA");
  }
  const temp = await mkdtemp(join(tmpdir(), "autoposter-reel-import-"));
  try {
    const videoFile = join(temp, "video.mp4");
    const coverFile = join(temp, "cover.png");
    await writeFile(videoFile, await fetchArtifact(uploaded.url, LOCAL_REEL_MAX_BYTES));
    const { probe, loudness, pause } = await inspectLocalReelFile(videoFile);
    await extractFrame(videoFile, .8, coverFile);
    const coverPath = pathname.replace(/video\.mp4$/, "cover.png");
    const cover = await put(coverPath, await readFile(coverFile), {
      access: "public", contentType: "image/png", addRandomSuffix: false, allowOverwrite: false, token,
    }).catch(() => head(coverPath, { token }));
    const videoId = randomUUID();
    const coverId = randomUUID();
    const tags = JSON.stringify(["REEL", "LOCAL_IMPORT", context.provider]);
    const metadata = JSON.stringify({
      storage_mode: "VERCEL_BLOB_PUBLIC_V1", local_source_variant_id: sourceId, probe,
      audio_qa: { longest_narration_pause_seconds: pause, loudness }, creative_direction: context.source.direction,
    });
    // Serialize a retried completion and bind it to a still-existing source in the same profile.
    await sql.transaction([
      sql`select pg_advisory_xact_lock(hashtextextended(${importId},0))`,
      sql`select id from public.content_variants where id=${sourceId}::uuid and profile_id=${profileId}::uuid for key share`,
      sql`insert into public.assets (id,profile_id,content_id,source,kind,name,storage_url,mime_type,tags,metadata,model,cost_eur,width,height,format,quality_status,identity_status)
        select ${videoId}::uuid,${profileId}::uuid,${context.contentId}::uuid,'REEL_RENDER','VIDEO','reel-locale.mp4',${uploaded.url},'video/mp4',
          ${tags}::jsonb,${metadata}::jsonb,'local-import',0,${probe.width},${probe.height},'9:16','PASS','NOT_REQUIRED'
        where not exists (select 1 from public.content_variants where id=${importId}::uuid)
          and exists (select 1 from public.content_variants where id=${sourceId}::uuid and profile_id=${profileId}::uuid)`,
      sql`insert into public.assets (id,profile_id,content_id,source,kind,name,storage_url,mime_type,tags,metadata,model,cost_eur,width,height,format,quality_status,identity_status)
        select ${coverId}::uuid,${profileId}::uuid,${context.contentId}::uuid,'REEL_COVER','IMAGE','reel-locale-cover.png',${cover.url},'image/png',
          ${tags}::jsonb,'{"storage_mode":"VERCEL_BLOB_PUBLIC_V1"}'::jsonb,'local-import',0,${probe.width},${probe.height},'9:16','PENDING','NOT_REQUIRED'
        where not exists (select 1 from public.content_variants where id=${importId}::uuid)
          and exists (select 1 from public.content_variants where id=${sourceId}::uuid and profile_id=${profileId}::uuid)`,
      sql`insert into public.content_variants (id,content_id,profile_id,provider,format,eligible,hook,caption,cta,hashtags,
          visual_brief,image_asset_id,video_asset_id,alt_text,approval_status,workflow_status,qa_status,approval_mode)
        select ${importId}::uuid,s.content_id,s.profile_id,${context.provider},'REEL',true,s.hook,s.caption,s.cta,s.hashtags,s.visual_brief,
          ${coverId}::uuid,${videoId}::uuid,${`Copertina Reel: ${context.source.topic}`.slice(0, 300)},'PENDING','REVIEW_REQUIRED','PENDING','MANUAL'
        from public.content_variants s where s.id=${sourceId}::uuid and s.profile_id=${profileId}::uuid and s.content_id=${context.contentId}::uuid
          and not exists (select 1 from public.content_variants where id=${importId}::uuid)`,
    ]);
    if (!(await matches())) throw new Error("LOCAL_REEL_IMPORT_CONFLICT");
    return { variantId: importId };
  } catch (reason) {
    if (reason instanceof Error && /^(LOCAL_REEL_INVALID_(MEDIA|AUDIO)|REEL_VOICE_PAUSE_TOO_LONG)$/.test(reason.message)) {
      await del(pathname, { token }).catch(() => undefined);
    }
    throw reason;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
