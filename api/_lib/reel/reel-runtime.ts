import { neon } from "@neondatabase/serverless";
import { ActivityBudgetEngine } from "../activity-budget.js";
import { ImageGenerationMetering, technicalEventsFromImageResult } from "../image-generation-metering.js";
import { generateRoutedImage } from "../routed-image.js";
import { normalizeBrandVisualIdentity } from "../brand-visual-identity.js";
import { loadEditorialProfile, loadProfileBrandContext } from "../personal-brand-sources.js";
import { CapabilityMeter } from "./capability-meter.js";
import { generateReelScript } from "./reel-script.js";
import { synthesizeSaraNarration } from "./sara-tts.js";
import { synthesizeRealtimeNarration } from "./openai-realtime-voice.js";
import { synthesizeNarration } from "./openai-tts.js";
import { assessItalianNarration } from "./reel-voice-comparison.js";
import { synthesizeCoralNarration } from "./openai-audio-narration.js";
import { SARA_CLOUD_MODEL, SARA_CLOUD_VOICE } from "./reel-design.js";
import { fetchArtifact, storeReelArtifact } from "./reel-storage.js";
import { finalizeRenderJob, saveRenderStep } from "./render-jobs.js";
import { ReelPipelineError, type Metered, type ReelContext, type ReelDeps, type RenderJob } from "./reel-pipeline.js";
import { cinematicConfig } from "./reel-cinematic.js";
import { pollHiggsfieldReel, submitHiggsfieldReel } from "../reel-video-provider.js";
import { pollWavespeedShot, submitWavespeedShot } from "./wavespeed-video.js";

export type ReelRuntimeEnv = Record<string, string | undefined>;

async function realtimeVoice(input: Parameters<typeof synthesizeRealtimeNarration>[0]) {
  const spoken = await synthesizeRealtimeNarration(input);
  return {
    value: { audio: spoken.audio, model: spoken.model, voice: spoken.voice, mimeType: "audio/wav" as const, matchedScript: spoken.matchedScript },
    usage: [{ operation: "REEL_TTS", model: spoken.model, inputTokens: spoken.usage.inputTokens, outputTokens: spoken.usage.outputTokens,
      costUsd: spoken.usage.costUsd, metadata: { voice: spoken.voice, request_id: spoken.requestId, cost_basis: spoken.usage.costBasis } }],
  };
}

async function downloadCinematicClip(rawUrl: string, hosts: string[]) {
  const url = new URL(rawUrl);
  if (url.protocol !== "https:" || url.port || url.username || url.password || !hosts.includes(url.hostname))
    throw new ReelPipelineError("REEL_CINEMATIC_MEDIA_HOST_UNTRUSTED", false);
  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(35_000) })
    .catch(() => { throw new ReelPipelineError("REEL_CINEMATIC_DOWNLOAD_FAILED", true); });
  if (!response.ok || !response.body) throw new ReelPipelineError("REEL_CINEMATIC_DOWNLOAD_FAILED", response.status === 429 || response.status >= 500);
  const maxBytes = 32_000_000;
  const mimeType = response.headers.get("content-type")?.split(";", 1)[0].trim();
  if ((mimeType && !["video/mp4", "application/octet-stream"].includes(mimeType)) || Number(response.headers.get("content-length")) > maxBytes) {
    await response.body.cancel().catch(() => undefined);
    throw new ReelPipelineError("REEL_CINEMATIC_CLIP_INVALID", false);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new ReelPipelineError("REEL_CINEMATIC_CLIP_INVALID", false);
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const data = Buffer.concat(chunks, bytes);
  if (data.length < 12 || data.toString("ascii", 4, 8) !== "ftyp") throw new ReelPipelineError("REEL_CINEMATIC_CLIP_INVALID", false);
  return data;
}

function base64ToBytes(value: string) {
  return new Uint8Array(Buffer.from(value, "base64"));
}

/** Loads the source content and brand context for a job (shared by the real and dry-run runtimes). */
export async function loadReelContext(sql: ReturnType<typeof neon>, job: Pick<RenderJob, "profile_id" | "source_variant_id">): Promise<ReelContext> {
  if (!job.source_variant_id) throw new ReelPipelineError("REEL_SOURCE_NOT_ELIGIBLE", false);
  const rows = await sql`
    select variant.content_id::text as content_id, variant.provider, variant.hook, variant.caption, variant.cta, variant.visual_brief,
           item.topic, item.objective, item.pillar, item.title, item.editorial_cta,
           item.decision_record->>'intent' as editorial_intent
    from public.content_variants variant
    join public.content_items item on item.id=variant.content_id and item.profile_id=variant.profile_id
    where variant.id=${job.source_variant_id}::uuid and variant.profile_id=${job.profile_id}::uuid
    limit 1` as unknown as Array<{ content_id: string; provider: string; hook: string | null; caption: string | null; cta: string | null; visual_brief: string | null; topic: string; objective: string | null; pillar: string | null; title: string | null; editorial_cta: string | null; editorial_intent: string | null }>;
  const row = rows[0];
  if (!row) throw new ReelPipelineError("REEL_SOURCE_NOT_ELIGIBLE", false);
  const profile = await loadEditorialProfile(sql, job.profile_id, null);
  const brand = await loadProfileBrandContext(sql, profile);
  const visual = normalizeBrandVisualIdentity(brand.visualIdentity, profile.industry);
  const plannedCta = row.editorial_cta?.trim();
  const editorialCta = plannedCta?.toUpperCase() === "NONE" ? "" : plannedCta || row.cta?.trim() || "";
  return {
    contentId: row.content_id,
    provider: row.provider === "FACEBOOK" ? "FACEBOOK" : "INSTAGRAM",
    brandAccent: visual.activeSocialPalette?.primary ?? null,
    source: {
      profileName: profile.name,
      industry: profile.industry ?? null,
      tone: brand.brand.tone ?? null,
      topic: row.topic,
      hook: row.hook,
      caption: row.caption,
      cta: row.cta,
      visualBrief: row.visual_brief,
      confirmedFacts: [brand.brand.description, brand.brand.userContext, brand.brand.location, brand.brand.serviceArea].filter((value): value is string => Boolean(value)),
      direction: {
        editorial: { objective: row.objective, pillar: row.pillar, angle: row.title, intent: row.editorial_intent, cta: editorialCta },
        brand: {
          profileType: profile.profile_type,
          palette: visual.colors,
          accent: visual.colors[0] ?? visual.activeSocialPalette.primary,
          fonts: visual.fonts,
          visualStyle: visual.visualStyle,
        },
      },
    },
  };
}

/** Production dependencies: Neon persistence, entitlement + budget metering, OpenAI, Vercel Blob. */
export function createReelRuntime(env: ReelRuntimeEnv): ReelDeps {
  if (!env.DATABASE_URL) throw new ReelPipelineError("DATABASE_URL_REQUIRED", false);
  if (!env.OPENAI_API_KEY) throw new ReelPipelineError("OPENAI_NOT_CONFIGURED", false);
  if (!env.BLOB_READ_WRITE_TOKEN) throw new ReelPipelineError("REEL_STORAGE_NOT_CONFIGURED", false);
  const sql = neon(env.DATABASE_URL);
  const budget = new ActivityBudgetEngine(env.DATABASE_URL);
  const apiKey = env.OPENAI_API_KEY;
  const kling = cinematicConfig(env, "KLING");
  const wavespeed = cinematicConfig(env, "WAVESPEED");
  let profileCache: { id: string; profile: Awaited<ReturnType<typeof loadEditorialProfile>>; brand: Awaited<ReturnType<typeof loadProfileBrandContext>> } | null = null;

  async function profileContext(profileId: string) {
    if (profileCache?.id === profileId) return profileCache;
    const profile = await loadEditorialProfile(sql, profileId, null);
    const brand = await loadProfileBrandContext(sql, profile);
    profileCache = { id: profileId, profile, brand };
    return profileCache;
  }

  const metered: Metered = async (input) => {
    const job = currentJob;
    if (!job) throw new ReelPipelineError("REEL_JOB_CONTEXT_MISSING", false);
    const meter = new CapabilityMeter(env.DATABASE_URL!, input.capability);
    const reservation = await meter.reserve({ profileId: job.profile_id, idempotencyKey: input.idempotencyKey, source: "REEL_ENGINE", referenceId: job.id });
    if (reservation.status === "DENIED") throw new ReelPipelineError(`CAPABILITY_${reservation.code}`, false);
    if (reservation.status === "COMPLETED") return { value: input.decode(reservation.cached), costUsd: 0 };
    if (reservation.status === "IN_PROGRESS") throw new ReelPipelineError("REEL_STEP_IN_PROGRESS", true);
    if (reservation.status === "RELEASED") throw new ReelPipelineError(reservation.failureCode, false);
    const eventId = reservation.eventId;
    const preflight = await budget.preflight({ profileId: job.profile_id, task: "COPY_FINAL", importance: "STANDARD", projectedOperationCostUsd: input.estimatedUsd, costBucket: input.costBucket ?? "OTHER_AI" });
    if (!preflight.allowed) {
      await meter.release(eventId, preflight.reason ?? "AI_BUDGET_HARD_STOP");
      throw new ReelPipelineError(preflight.reason ?? "AI_BUDGET_HARD_STOP", false);
    }
    try {
      await meter.markProviderStarted(eventId, input.costBucket === "HIGGSFIELD" || input.capability === "video.reel.clip.generate" ? input.estimatedUsd : undefined);
    } catch (error) {
      await meter.release(eventId, error instanceof Error ? error.message : "PROVIDER_COST_BUDGET_REACHED");
      throw new ReelPipelineError("PROVIDER_COST_BUDGET_REACHED", false);
    }
    // Once the call may have reached the provider, never repeat a released step automatically.
    let result: Awaited<ReturnType<typeof input.run>>;
    try {
      result = await input.run();
    } catch (error) {
      const reason = error instanceof ReelPipelineError ? error.code : error instanceof Error ? error.message.split(":", 1)[0] : "";
      const failureCode = /^[A-Z][A-Z0-9_]{3,119}$/.test(reason) ? reason : "REEL_PAID_STEP_FAILED";
      await meter.release(eventId, failureCode);
      throw new ReelPipelineError(failureCode, false);
    }
    await meter.persistUsage(job.profile_id, eventId, result.usage);
    await meter.commit(eventId, input.encode(result.value));
    const costUsd = result.usage.reduce((sum, event) => sum + (event.costUsd ?? 0), 0);
    return { value: result.value, costUsd };
  };

  let currentJob: RenderJob | null = null;

  return {
    now: () => Date.now(),
    async loadContext(job) {
      currentJob = job;
      return loadReelContext(sql, job);
    },
    metered,
    async generateScript(source, options) {
      const result = await generateReelScript({ apiKey, source, ...options });
      return { value: result.script, usage: [{ operation: "REEL_SCRIPT", model: result.model, inputTokens: result.inputTokens, outputTokens: result.outputTokens, costUsd: result.costUsd, metadata: { response_id: result.responseId } }] };
    },
    async generateSceneImage({ job, context, index, visualBrief, voiceover }) {
      const imageMeter = new ImageGenerationMetering(env.DATABASE_URL!);
      const reservation = await imageMeter.reserve({ profileId: job.profile_id, source: "MANUAL", operationIdentity: `reel:${job.id}:scene:${index}`, referenceId: job.id, requestFingerprint: { visualBrief, index } });
      if (reservation.status === "DENIED") throw new ReelPipelineError(`CAPABILITY_${reservation.code}`, false);
      if (reservation.status === "IN_PROGRESS") throw new ReelPipelineError("REEL_STEP_IN_PROGRESS", true);
      if (reservation.status === "COMPLETED") {
        const cached = reservation.cached.response as { url?: string; sizeBytes?: number; contentType?: string } | undefined;
        if (cached?.url) return { stored: { url: cached.url, sizeBytes: Number(cached.sizeBytes ?? 0), contentType: cached.contentType ?? "image/png" }, costUsd: 0 };
      }
      if (reservation.status !== "RESERVED") throw new ReelPipelineError("REEL_SCENE_IMAGE_RELEASED", false);
      const eventId = reservation.eventId;
      const preflight = await budget.preflight({ profileId: job.profile_id, task: "IMAGE_STANDARD", importance: "STANDARD", projectedOperationCostUsd: 0.25, costBucket: "OTHER_AI" });
      if (!preflight.allowed) {
        await imageMeter.release(eventId, preflight.reason ?? "AI_BUDGET_HARD_STOP");
        throw new ReelPipelineError(preflight.reason ?? "AI_BUDGET_HARD_STOP", false);
      }
      const { profile, brand } = await profileContext(job.profile_id);
      const visual = normalizeBrandVisualIdentity(brand.visualIdentity);
      const direction = (job.artifacts.script?.direction ?? context.source.direction)?.brand;
      try {
        await imageMeter.markProviderStarted(eventId);
      } catch (error) {
        await imageMeter.release(eventId, error instanceof Error ? error.message : "PROVIDER_COST_BUDGET_REACHED");
        throw new ReelPipelineError("PROVIDER_COST_BUDGET_REACHED", false);
      }
      let image: Awaited<ReturnType<typeof generateRoutedImage>>;
      try {
        image = await generateRoutedImage({
          env: { OPENAI_API_KEY: apiKey }, budget: preflight, importance: "STANDARD",
          profileName: profile.name, profileType: profile.profile_type === "PERSONAL_BRAND" ? "PERSONAL_BRAND" : "BUSINESS",
          industry: profile.industry, tone: brand.brand.tone,
          brandColors: direction?.palette.length ? direction.palette : [
            direction?.accent ?? visual.activeSocialPalette.primary,
            visual.activeSocialPalette.secondary, visual.activeSocialPalette.accent, visual.activeSocialPalette.neutral,
          ],
          brandFonts: direction?.fonts ?? visual.fonts, brandVisualStyle: direction?.visualStyle ?? visual.visualStyle,
          provider: context.provider, format: "STORY", visualBrief, caption: voiceover,
          additionalDirection: "Fotogramma di un Reel verticale 9:16. Nessun testo nell'immagine. Lascia libera la fascia centrale-bassa per i sottotitoli. Mostra correttamente anatomia, vestiti, impugnatura e orientamento degli oggetti a contatto.",
          typography: null,
        });
      } catch (error) {
        await imageMeter.release(eventId, error instanceof Error ? error.message : "IMAGE_PROVIDER_FAILED");
        throw error;
      }
      await imageMeter.persistTechnicalEvents(job.profile_id, eventId, technicalEventsFromImageResult(image, { source: "REEL_ENGINE", render_job_id: job.id, scene_index: index }));
      const png = base64ToBytes(image.base64);
      const stored = await storeReelArtifact({ profileId: job.profile_id, jobId: job.id, name: `scene-${index}.png`, body: png, contentType: image.mimeType, token: env.BLOB_READ_WRITE_TOKEN });
      await imageMeter.storeResult(eventId, { response: { url: stored.url, sizeBytes: stored.sizeBytes, contentType: stored.contentType }, assetId: null, variantId: null });
      await imageMeter.commit(eventId);
      const costUsd = image.technicalEvents.reduce((sum, event) => sum + (event.costUsd ?? 0), 0) || 0.25;
      return { stored, costUsd };
    },
    cinematic: kling || wavespeed ? {
      async submit({ index, prompt, seconds, quote, quotedCostUsd }) {
        const config = quote.provider === "WAVESPEED" ? wavespeed : kling;
        if (!config || config.rateUsd > quote.rateUsd || quote.capUsd > config.maxUsd + 1e-9)
          throw new ReelPipelineError("REEL_CINEMATIC_QUOTE_CHANGED", false);
        if (quote.provider === "WAVESPEED") return submitWavespeedShot(env.WAVESPEED_API_KEY!, index, prompt, fetch, quote.videoModel);
        const job = await submitHiggsfieldReel({ env, clip: {
          prompt, durationSeconds: seconds, resolution: "1080p", quotedCostUsd, authorizedMaxCostUsd: quote.capUsd,
        } });
        return { requestId: job.requestId, costUsd: quotedCostUsd };
      },
      async collect(job, index, requestId) {
        const useWaveSpeed = job.cinematic?.provider === "WAVESPEED";
        const config = useWaveSpeed ? wavespeed : kling;
        if (!config) throw new ReelPipelineError("REEL_CINEMATIC_NOT_CONFIGURED", false);
        let url: string | null;
        if (useWaveSpeed) {
          url = await pollWavespeedShot(env.WAVESPEED_API_KEY!, requestId);
        } else {
          const result = await pollHiggsfieldReel({ env, requestId });
          if (result.status === "queued" || result.status === "in_progress") return null;
          if (result.status !== "completed" || !result.videoUrl) throw new ReelPipelineError("REEL_CINEMATIC_PROVIDER_FAILED", false);
          url = result.videoUrl;
        }
        if (!url) return null;
        const bytes = await downloadCinematicClip(url, config.hosts);
        return storeReelArtifact({ profileId: job.profile_id, jobId: job.id, name: `scene-${index}.mp4`, body: bytes, contentType: "video/mp4", token: env.BLOB_READ_WRITE_TOKEN });
      },
    } : undefined,
    async synthesizeDesign(text, tone, policy, previousSeconds, narrator) {
      if (narrator === "CORAL") return synthesizeCoralNarration({ apiKey, text, targetSeconds: previousSeconds && previousSeconds < 28 ? 33 : 31 });
      if (narrator === "ITALIAN") {
        const targetSeconds = previousSeconds && previousSeconds < 28 ? policy.minSeconds + 3 : policy.minSeconds + 1;
        return realtimeVoice({ apiKey, text, tone, targetSeconds, italianDirection: true });
      }
      if (narrator === "REALTIME") {
        const targetSeconds = policy.maxSeconds - 1;
        return realtimeVoice({ apiKey, text, tone, targetSeconds });
      }
      if (narrator === "SARA") {
        const script = currentJob?.artifacts.script;
        if (!script) throw new ReelPipelineError("REEL_SCRIPT_MISSING", false);
        const { synthesizeSaraInWorker } = await import("./sara-cloud.js");
        const pace = previousSeconds ? Math.min(1.15, Math.max(0.82, 0.94 * previousSeconds / (policy.maxSeconds - 1))) : 0.94;
        const audio = await synthesizeSaraInWorker(script.scenes.map((scene) => scene.voiceover), pace);
        return { value: { audio, model: SARA_CLOUD_MODEL, voice: SARA_CLOUD_VOICE, mimeType: "audio/wav" }, usage: [] };
      }
      const { audio, model, voice, requestId } = await synthesizeNarration({ apiKey, text, tone, targetSeconds: policy.maxSeconds - 1, previousSeconds });
      return { value: { audio, model, voice }, usage: [{ operation: "REEL_TTS", model, inputTokens: null,
        outputTokens: null, costUsd: null, metadata: { provider_request_id: requestId } }] };
    },
    async synthesizeSaraSample(lines) {
      const { synthesizeSaraInWorker } = await import("./sara-cloud.js");
      return synthesizeSaraInWorker(lines);
    },
    assessVoices: (realtimeMp3, saraMp3) => assessItalianNarration(apiKey, realtimeMp3, saraMp3),
    async synthesize(text, tone, policy, recoverVoice) {
      try {
        if (!recoverVoice && env.FAL_KEY?.trim()) return await synthesizeSaraNarration(env.FAL_KEY, text);
      } catch (error) {
        const code = error instanceof Error && /^REEL_SARA_[A-Z0-9_]+$/.test(error.message) ? error.message : "REEL_SARA_REQUEST_FAILED";
        if (!/^REEL_SARA_HTTP_(401|403|404)$/.test(code)) throw new ReelPipelineError(code, false);
      }
      const targetSeconds = policy.minSeconds === policy.maxSeconds ? policy.maxSeconds - 2 : undefined;
      return realtimeVoice({ apiKey, text, tone, targetSeconds });
    },
    store: (job, name, body, contentType) => storeReelArtifact({ profileId: job.profile_id, jobId: job.id, name, body, contentType, token: env.BLOB_READ_WRITE_TOKEN }),
    fetchArtifact: (url) => fetchArtifact(url),
    saveStep: (job, patch) => saveRenderStep(sql, job, patch),
    finalize: (job, context, artifacts) => finalizeRenderJob(sql, job, context, artifacts),
  };
}
