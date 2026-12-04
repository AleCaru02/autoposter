import { neon } from "@neondatabase/serverless";
import { isSupportedReelVoice, type RenderJob, type ReelArtifacts, type ReelStep, type ReelContext } from "./reel-pipeline.js";
import { ITALIAN_NARRATION_MODEL, REALTIME_NARRATION_MODEL } from "./openai-realtime-voice.js";
import { normalizeDurationPolicy, resolveDurationPolicy, type ReelDurationPolicy } from "./reel-duration.js";
import { readCinematicQuote, type CinematicQuote } from "./reel-cinematic.js";
import { DEFAULT_DESIGN_NARRATOR } from "./reel-design.js";

/**
 * Persistence for render_jobs. Every write after a claim is guarded by claim_token, so a
 * worker whose lease expired can never overwrite the progress of the worker that resumed it.
 */
type Sql = ReturnType<typeof neon>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/**
 * Lease longer than the function's maxDuration (800 s): a lease can expire only after the
 * invocation holding it has certainly been terminated, so no second runner can ever claim a
 * job whose first runner is still alive (no concurrent render, no duplicate output).
 */
export const RENDER_FUNCTION_MAX_DURATION_SECONDS = 800;
export const RENDER_LEASE_SECONDS = RENDER_FUNCTION_MAX_DURATION_SECONDS + 40;

type JobRow = {
  id: string; profile_id: string; source_variant_id: string | null; step: ReelStep; steps_completed: number; steps_total: number;
  attempt_count: number; max_attempts: number; claim_token: string | null; artifacts: unknown; cost_usd: number | string; input?: unknown; kind?: string;
};

function inputDuration(input: unknown): ReelDurationPolicy | undefined {
  if (!input || typeof input !== "object") return undefined;
  const duration = (input as Record<string, unknown>).duration as Record<string, unknown> | undefined;
  const source = duration?.source === "CONTENT" || duration?.source === "PROFILE" ? duration.source : "DEFAULT";
  return normalizeDurationPolicy(duration, source) ?? undefined;
}

function toJob(row: JobRow): RenderJob {
  if (!row.claim_token) throw new Error("RENDER_JOB_NOT_CLAIMED");
  const designMode = (row.input as { designMode?: unknown } | null)?.designMode;
  const designNarrator = (row.input as { designNarrator?: unknown } | null)?.designNarrator;
  return {
    id: row.id, profile_id: row.profile_id, source_variant_id: row.source_variant_id, step: row.step,
    steps_completed: Number(row.steps_completed), steps_total: Number(row.steps_total), attempt_count: Number(row.attempt_count),
    max_attempts: Number(row.max_attempts), claim_token: row.claim_token,
    artifacts: (row.artifacts && typeof row.artifacts === "object" ? row.artifacts : {}) as ReelArtifacts,
    cost_usd: Number(row.cost_usd) || 0,
    dry_run: Boolean(row.input && typeof row.input === "object" && (row.input as Record<string, unknown>).dryRun === true),
    duration: inputDuration(row.input),
    cinematic: readCinematicQuote((row.input as { cinematic?: unknown } | null)?.cinematic),
    designMode: designMode === "OPENAI" || designMode === "COMPARE" ? designMode : undefined,
    designNarrator: designNarrator === "REALTIME" || designNarrator === "SARA" || designNarrator === "ITALIAN" || designNarrator === "CORAL" ? designNarrator : undefined,
    voiceTrial: (row.input as { voiceTrial?: unknown } | null)?.voiceTrial === true,
    kind: row.kind === "REEL_AVATAR" ? "REEL_AVATAR" : "REEL_FACELESS",
  };
}

type ReelRequest = { profileId: string; sourceVariantId: string; requestId: string; dryRun?: boolean; kind?: "REEL_FACELESS" | "REEL_AVATAR"; coralTrial?: boolean };

function reelRequestKey(input: ReelRequest) {
  if (![input.profileId, input.sourceVariantId, input.requestId].every((value) => UUID.test(value))) throw new Error("REEL_ENQUEUE_INPUT_INVALID");
  const prefix = input.coralTrial ? "reel-coral" : input.kind === "REEL_AVATAR" ? "avatar" : "reel";
  return `${prefix}${input.dryRun ? "-dry" : ""}:v1:${input.sourceVariantId}:${input.requestId}`;
}

export async function findRequestedReelJob(sql: Sql, input: ReelRequest) {
  const rows = await sql`
    select id::text, state, false as created from public.render_jobs
    where profile_id=${input.profileId}::uuid and idempotency_key=${reelRequestKey(input)} limit 1
  ` as unknown as Array<{ id: string; state: string; created: boolean }>;
  return rows[0];
}

export async function voiceTrialSource(sql: Sql, profileId: string, jobId: string, coral = false) {
  const [source] = await sql`
    select source_variant_id::text, jsonb_build_object('script', artifacts->'script', 'saraSample', artifacts->'saraSample') as artifacts
    from public.render_jobs
    where id=${jobId}::uuid and profile_id=${profileId}::uuid and state='READY_FOR_REVIEW' and kind='REEL_FACELESS'
      and input->>'designMode'='COMPARE' and not (input ? 'voiceTrial')
      and ((${coral} and artifacts->'voice'->>'model'=${ITALIAN_NARRATION_MODEL}) or
           (not ${coral} and artifacts->'voice'->>'model' not in (${REALTIME_NARRATION_MODEL},${ITALIAN_NARRATION_MODEL})))
      and jsonb_typeof(artifacts->'script')='object' and jsonb_typeof(artifacts->'saraSample')='object'` as unknown as
    Array<{ source_variant_id: string; artifacts: Pick<ReelArtifacts, "script" | "saraSample"> }>;
  return source?.source_variant_id && source.artifacts.script && source.artifacts.saraSample ? source : null;
}

export async function enqueueReelJob(sql: Sql, input: ReelRequest & { requestedBy: string | null; duration?: unknown; cinematic?: CinematicQuote; designMode?: RenderJob["designMode"]; voiceTrial?: Pick<ReelArtifacts, "script" | "saraSample"> }) {
  const confirmed = await findRequestedReelJob(sql, input);
  if (confirmed) return confirmed;
  const kind = input.kind ?? "REEL_FACELESS";
  const stepsTotal = kind === "REEL_AVATAR" ? 4 : 5;
  const dryRun = input.dryRun === true;
  const sources = await sql`
    select variant.id::text, profile.reel_min_seconds as min_seconds, profile.reel_max_seconds as max_seconds from public.content_variants variant
    join public.profiles profile on profile.id=variant.profile_id and profile.archived_at is null
    where variant.id=${input.sourceVariantId}::uuid and variant.profile_id=${input.profileId}::uuid
      and coalesce(variant.format,'') <> 'REEL' and length(coalesce(variant.caption,'')) >= 40
    limit 1` as unknown as Array<{ id: string; min_seconds: number | null; max_seconds: number | null }>;
  if (!sources[0]) throw new Error("REEL_SOURCE_NOT_ELIGIBLE");
  if (input.duration !== undefined && input.duration !== null && !normalizeDurationPolicy(input.duration, "CONTENT")) throw new Error("REEL_DURATION_INVALID");
  // Resolved once here (content > profile > default) and stored, so every resume uses the same limits.
  const duration = resolveDurationPolicy({ content: input.duration, profile: { minSeconds: sources[0].min_seconds, maxSeconds: sources[0].max_seconds } });
  // One active job per source (unique partial index render_jobs_one_active_per_source): a double
  // click or a second tab with a new requestId gets the job already running, never a second paid run.
  const activeForSource = () => sql`
    select id::text, state, false as created, (input ? 'cinematic') as cinematic, input->>'designMode' as design_mode,
      (input ? 'voiceTrial') as voice_trial, (input->>'designNarrator'='CORAL') as coral_trial from public.render_jobs
    where profile_id=${input.profileId}::uuid and source_variant_id=${input.sourceVariantId}::uuid and kind=${kind}
      and state in ('QUEUED','RUNNING') and coalesce((input->>'dryRun')::boolean,false)=${dryRun}
    order by created_at limit 1` as unknown as Promise<Array<{ id: string; state: string; created: boolean; cinematic: boolean; design_mode: string | null; voice_trial: boolean; coral_trial: boolean | null }>>;
  const reuse = (job: Awaited<ReturnType<typeof activeForSource>>[number]) => {
    if (Boolean(job.cinematic) !== Boolean(input.cinematic) || (job.design_mode ?? undefined) !== input.designMode || Boolean(job.voice_trial) !== Boolean(input.voiceTrial) || Boolean(job.coral_trial) !== Boolean(input.coralTrial))
      throw new Error("REEL_CINEMATIC_SOURCE_BUSY");
    return job;
  };
  const existing = await activeForSource();
  if (existing[0]) return reuse(existing[0]);
  const active = await sql`
    select count(*)::int as count from public.render_jobs
    where profile_id=${input.profileId}::uuid and state in ('QUEUED','RUNNING')` as unknown as Array<{ count: number }>;
  if ((active[0]?.count ?? 0) >= 3) throw new Error("REEL_QUEUE_FULL");
  const designNarrator = input.voiceTrial ? input.coralTrial ? "CORAL" : "REALTIME" : input.designMode === "COMPARE" ? "ITALIAN" : input.designMode ? DEFAULT_DESIGN_NARRATOR : undefined;
  try {
    const rows = await sql`
      insert into public.render_jobs (profile_id,source_variant_id,kind,steps_total,idempotency_key,input,requested_by,step,steps_completed,artifacts)
      values (${input.profileId}::uuid,${input.sourceVariantId}::uuid,${kind},${stepsTotal},${reelRequestKey(input)},
              ${JSON.stringify({ sourceVariantId: input.sourceVariantId, dryRun, duration, cinematic: input.cinematic, designMode: input.designMode, designNarrator, ...(input.voiceTrial ? { voiceTrial: true } : {}) })}::jsonb,
              ${input.requestedBy},${input.voiceTrial ? "VOICE" : "SCRIPT"},${input.voiceTrial ? 1 : 0},${JSON.stringify(input.voiceTrial ?? {})}::jsonb)
      on conflict (idempotency_key) do update set updated_at=public.render_jobs.updated_at
      returning id::text, state, (xmax = 0) as created` as unknown as Array<{ id: string; state: string; created: boolean }>;
    return rows[0];
  } catch (reason) {
    // Lost the race against a concurrent enqueue for the same source: return the winner.
    if ((reason as { code?: string })?.code === "23505") {
      const winner = await activeForSource();
      if (winner[0]) return reuse(winner[0]);
    }
    throw reason;
  }
}

export async function claimRenderJob(sql: Sql, jobId: string) {
  const rows = await sql`select * from public.claim_render_job(${jobId}::uuid, ${RENDER_LEASE_SECONDS})` as unknown as JobRow[];
  return rows[0] ? toJob(rows[0]) : null;
}

export async function claimDueRenderJobs(sql: Sql, limit = 1) {
  const rows = await sql`select * from public.claim_due_render_jobs(${limit}, ${RENDER_LEASE_SECONDS})` as unknown as JobRow[];
  return rows.map(toJob);
}

export async function saveRenderStep(sql: Sql, job: RenderJob, patch: { step: ReelStep; stepsCompleted: number; artifacts: ReelArtifacts; costDeltaUsd: number }) {
  const rows = await sql`
    update public.render_jobs
    set step=${patch.step}, steps_completed=${patch.stepsCompleted}, artifacts=${JSON.stringify(patch.artifacts)}::jsonb,
        cost_usd=cost_usd+${Math.max(patch.costDeltaUsd, 0)}, last_error_code=null, last_error_message=null,
        lease_expires_at=clock_timestamp()+make_interval(secs => ${RENDER_LEASE_SECONDS}), updated_at=clock_timestamp()
    where id=${job.id}::uuid and claim_token=${job.claim_token}::uuid and state='RUNNING'
    returning id` as unknown as Array<{ id: string }>;
  if (!rows[0]) throw new Error("RENDER_LEASE_LOST");
}

/** Yields after a deadline: the work done is saved, the attempt is not consumed. */
export async function yieldRenderJob(sql: Sql, job: RenderJob, retryInSeconds = 0) {
  await sql`
    update public.render_jobs
    set state='QUEUED', claim_token=null, lease_expires_at=null, next_attempt_at=clock_timestamp()+make_interval(secs => ${retryInSeconds}),
        attempt_count=greatest(attempt_count-1,0), updated_at=clock_timestamp()
    where id=${job.id}::uuid and claim_token=${job.claim_token}::uuid and state='RUNNING'`;
}

export async function requeueDeniedReelVoice(sql: Sql, profileId: string, jobId: string) {
  const rows = await sql`
    update public.render_jobs
    set state='QUEUED', next_attempt_at=clock_timestamp(), claim_token=null, lease_expires_at=null,
        artifacts=case when last_error_code in ('REEL_VOICE_TOO_LONG','REEL_VOICE_TOO_SHORT','REEL_VOICE_PAUSE_TOO_LONG','REEL_VOICE_SCRIPT_MISMATCH') then
          (artifacts - 'voice') || jsonb_build_object('voiceTimingRetry', true, 'voiceTimingPreviousSeconds', artifacts->'voice'->'rawSeconds')
          else artifacts || '{"voiceRecovery":true}'::jsonb end, updated_at=clock_timestamp(),
        last_error_code=null, last_error_message=null
    where id=${jobId}::uuid and profile_id=${profileId}::uuid and state='FAILED' and step='VOICE' and kind='REEL_FACELESS'
      and ((input ? 'cinematic' and last_error_code in ('REEL_SARA_HTTP_401','REEL_SARA_HTTP_403','REEL_SARA_HTTP_404') and not (artifacts ? 'voiceRecovery'))
        or (not (artifacts ? 'voiceTimingRetry') and (
          (input ? 'cinematic' and last_error_code='REEL_VOICE_TOO_LONG')
          or (input->>'designMode' in ('OPENAI','COMPARE') and last_error_code in ('REEL_VOICE_TOO_LONG','REEL_VOICE_TOO_SHORT','REEL_VOICE_PAUSE_TOO_LONG'))
          or ((input->>'voiceTrial'='true' or input->>'designNarrator'='ITALIAN') and last_error_code='REEL_VOICE_SCRIPT_MISMATCH'))))
      and artifacts ? 'script' and attempt_count < max_attempts
    returning id::text` as unknown as Array<{ id: string }>;
  return rows[0];
}

export async function requeueSavedRealtimeVoice(sql: Sql, profileId: string, jobId: string) {
  const [job] = await sql`
    update public.render_jobs job
    set state='QUEUED', next_attempt_at=clock_timestamp(), claim_token=null, lease_expires_at=null, completed_at=null,
        artifacts=(job.artifacts - 'voice') || jsonb_build_object('voiceTimingSource', usage.metadata#>'{cached_result,voice}'),
        last_error_code=null, last_error_message=null, updated_at=clock_timestamp()
    from public.capability_usage_events usage
    where job.id=${jobId}::uuid and job.profile_id=${profileId}::uuid and job.state='FAILED' and job.step='VOICE'
      and job.input->>'voiceTrial'='true' and job.attempt_count < job.max_attempts and not (job.artifacts ? 'voiceTimingSource')
      and job.last_error_code in ('REEL_VOICE_TOO_LONG','REEL_VOICE_PAUSE_TOO_LONG','OPENAI_REALTIME_VOICE_PROVIDER_ERROR')
      and usage.profile_id=job.profile_id and usage.capability_key='ai.voice.tts' and usage.state='COMMITTED'
      and usage.idempotency_key='reel-tts:v1:' || job.id::text
      and usage.metadata#>>'{cached_result,voice,model}'=${REALTIME_NARRATION_MODEL}
      and usage.metadata#>>'{cached_result,voice,blocked,code}' in ('REEL_VOICE_TOO_LONG','REEL_VOICE_PAUSE_TOO_LONG')
    returning job.id::text` as unknown as Array<{ id: string }>;
  return job;
}

export async function requeueExpiredDesignRender(sql: Sql, profileId: string, jobId: string) {
  await sql`
    update public.render_jobs
    set state='QUEUED', claim_token=null, lease_expires_at=null, next_attempt_at=clock_timestamp(),
        last_error_code=null, last_error_message=null, updated_at=clock_timestamp()
    where id=${jobId}::uuid and profile_id=${profileId}::uuid and state='RUNNING' and step='RENDER'
      and input->>'designMode' in ('OPENAI','COMPARE') and lease_expires_at < clock_timestamp()
      and attempt_count < max_attempts`;
}

export async function requeueReelAudioLevel(sql: Sql, profileId: string, jobId: string) {
  const [job] = await sql`
    update public.render_jobs
    set state='QUEUED', claim_token=null, lease_expires_at=null, next_attempt_at=clock_timestamp(), completed_at=null,
        artifacts=artifacts || '{"audioLevelRecovery":true}'::jsonb,
        last_error_code=null, last_error_message=null, updated_at=clock_timestamp()
    where id=${jobId}::uuid and profile_id=${profileId}::uuid and state='FAILED' and step='QA'
      and last_error_code='REEL_TECHNICAL_QA_FAILED' and last_error_message='REEL_LOUDNESS_OUT_OF_RANGE'
      and artifacts ? 'video' and not (artifacts ? 'audioLevelRecovery') and attempt_count < max_attempts
    returning id::text` as unknown as Array<{ id: string }>;
  return job;
}

export async function requeueInterruptedReelClips(sql: Sql, profileId: string, jobId: string) {
  const rows = await sql`
    update public.render_jobs job
    set state='QUEUED', next_attempt_at=clock_timestamp(), claim_token=null, lease_expires_at=null,
        max_attempts=least(max_attempts + 1, 10), last_error_code=null, last_error_message=null, updated_at=clock_timestamp(),
        artifacts=artifacts || case when last_error_code='REEL_CINEMATIC_MEDIA_HOST_UNTRUSTED' then '{"clipHostRetry":true}'::jsonb
          else jsonb_build_object('clipThrottleRetryIndex', jsonb_array_length(coalesce(artifacts->'clipRequests','[]'::jsonb))) end
    where job.id=${jobId}::uuid and job.profile_id=${profileId}::uuid and job.state='FAILED' and job.step='VISUALS'
      and job.max_attempts < 10 and job.input->'cinematic'->>'provider'='WAVESPEED'
      and ((job.last_error_code='REEL_CINEMATIC_MEDIA_HOST_UNTRUSTED' and not (job.artifacts ? 'clipHostRetry')
          and jsonb_array_length(coalesce(job.artifacts->'clipRequests','[]'::jsonb)) > 0)
        or (job.last_error_code='REEL_WAVESPEED_HTTP_429' and not (job.artifacts ? 'clipThrottleRetryIndex')
          and jsonb_array_length(coalesce(job.artifacts->'clipRequests','[]'::jsonb)) < 6
          and exists (select 1 from public.capability_usage_events e
        where e.profile_id=job.profile_id and e.reference_id=job.id::text and e.state='RELEASED'
          and e.capability_key='video.reel.clip.generate'
          and e.idempotency_key='reel-wavespeed:v1:' || job.id::text || ':' || jsonb_array_length(coalesce(job.artifacts->'clipRequests','[]'::jsonb))::text
          and e.metadata->>'release_reason'='REEL_WAVESPEED_HTTP_429')))
    returning id::text` as unknown as Array<{ id: string }>;
  return rows[0];
}

export async function requeueReelReview(sql: Sql, profileId: string, jobId: string) {
  const rows = await sql`
    update public.render_jobs set state='QUEUED', next_attempt_at=clock_timestamp(), claim_token=null, lease_expires_at=null,
      max_attempts=least(max_attempts + 1, 10), last_error_code=null, last_error_message=null, updated_at=clock_timestamp()
    where id=${jobId}::uuid and profile_id=${profileId}::uuid and state='FAILED' and step='DONE'
      and last_error_code='REEL_SARA_REQUIRED' and output_variant_id is null and max_attempts < 10
      and artifacts->'qa'->>'technical'='PASS' and artifacts ? 'video' and artifacts ? 'cover'
      and artifacts->'voice'->>'model'=${REALTIME_NARRATION_MODEL} and artifacts->'voice'->>'voice'='marin'
      and not (artifacts->'voice' ? 'blocked')
    returning id::text` as unknown as Array<{ id: string }>;
  return rows[0];
}

export function classifyRenderError(code: string) {
  if (/^(AI_BUDGET_|PROVIDER_COST_BUDGET|CAPABILITY_|AUTOPILOT_IMAGE_BUDGET|MODEL_ROUTER_BLOCKED_BUDGET)/.test(code)) return { state: "BLOCKED" as const, retryable: false };
  if (/^OPENAI_[A-Z_]+_HTTP_(400|401|403|404)$/.test(code)) return { state: "FAILED" as const, retryable: false };
  if (/^(REEL_VOICE_TOO_LONG|REEL_VOICE_TOO_SHORT|REEL_VOICE_MISSING|REEL_VOICE_PAUSE_TOO_LONG|REEL_DURATION_INVALID)/.test(code)) return { state: "FAILED" as const, retryable: false };
  if (/^(IDENTITY_|AVATAR_(TRAINING_VIDEO_MISSING|NOT_READY|PROVIDER_NOT_ENABLED|PROVIDER_PRICE_UNKNOWN|JOB_STEP_INVALID|RENDER_FAILED)|FACELESS_JOB_STEP_INVALID|HEYGEN_HTTP_4)/.test(code)) return { state: "FAILED" as const, retryable: false };
  if (/^(REEL_SCRIPT_REJECTED|REEL_TECHNICAL_QA_FAILED|REEL_SOURCE_NOT_ELIGIBLE|REEL_STORAGE_NOT_CONFIGURED|OPENAI_NOT_CONFIGURED|REEL_RENDER_INPUTS_MISSING|REEL_SCRIPT_MISSING|REEL_VIDEO_MISSING)/.test(code)) return { state: "FAILED" as const, retryable: false };
  return { state: "FAILED" as const, retryable: true };
}

/** Retry delay after a transient failure: 30 s, 60 s, 120 s… (capped), short enough to resume in the cloud. */
export function renderRetryBackoffSeconds(attemptCount: number) {
  return Math.min(30 * 2 ** Math.max(attemptCount - 1, 0), 600);
}

export async function failRenderJob(sql: Sql, job: RenderJob, code: string, message: string, retryable: boolean, blocked = false) {
  const canRetry = retryable && job.attempt_count < job.max_attempts;
  const backoffSeconds = renderRetryBackoffSeconds(job.attempt_count);
  const state = blocked ? "BLOCKED" : canRetry ? "QUEUED" : "FAILED";
  const updated = await sql`
    update public.render_jobs
    set state=${state}, last_error_code=${code.slice(0, 120)}, last_error_message=${message.slice(0, 500)},
        claim_token=null, lease_expires_at=null,
        next_attempt_at=clock_timestamp()+make_interval(secs => ${canRetry && !blocked ? backoffSeconds : 0}),
        completed_at=case when ${state} in ('FAILED','BLOCKED') then clock_timestamp() else null end,
        updated_at=clock_timestamp()
    where id=${job.id}::uuid and claim_token=${job.claim_token}::uuid
    returning id` as unknown as Array<{ id: string }>;
  // Claim already gone (lease expired, job cancelled or revoked): nothing was written, no retry here.
  if (!updated[0]) return { state: "CLAIM_LOST", retryInSeconds: null };
  return { state, retryInSeconds: state === "QUEUED" ? backoffSeconds : null };
}

/** Creates the MP4 + cover assets and the REEL variant atomically, then closes the job. */
export async function finalizeRenderJob(sql: Sql, job: RenderJob, context: ReelContext, artifacts: ReelArtifacts) {
  const { script, video, cover, qa } = artifacts;
  if (!script || !video || !cover || qa?.technical !== "PASS") throw new Error("REEL_FINALIZE_INCOMPLETE");
  if (!job.dry_run && !isSupportedReelVoice(artifacts.voice, Boolean(job.designMode))) throw new Error("REEL_SARA_REQUIRED");
  const videoAssetId = crypto.randomUUID();
  const coverAssetId = crypto.randomUUID();
  const variantId = crypto.randomUUID();
  const costEur = Number(job.cost_usd.toFixed(4));
  const avatar = job.kind === "REEL_AVATAR";
  const tags = JSON.stringify([...(job.dry_run ? ["REEL", "DRY_RUN"] : ["REEL", "AI_GENERATED"]), ...(avatar ? ["AVATAR"] : []), context.provider]);
  // Avatar Reels keep the MP4/cover in the private identity store; the URL field holds a private: pathname.
  const storageMode = artifacts.privateMedia ? "VERCEL_BLOB_PRIVATE_IDENTITY" : "VERCEL_BLOB_PUBLIC_V1";
  const identityStatus = avatar ? "PENDING" : "NOT_REQUIRED";
  // Statement 1 locks the job row for this transaction; every insert runs only while this
  // runner still owns the claim, so a runner that lost its lease can never add a second output.
  const results = await sql.transaction([
    sql`select id from public.render_jobs where id=${job.id}::uuid and claim_token=${job.claim_token}::uuid and state='RUNNING' for update`,
    sql`insert into public.assets (id,profile_id,content_id,source,kind,name,storage_url,mime_type,tags,metadata,model,cost_eur,width,height,format,quality_status,identity_status,updated_at)
        select ${videoAssetId}::uuid,${job.profile_id}::uuid,${context.contentId}::uuid,'REEL_RENDER','VIDEO',${`reel-${job.id}.mp4`},${video.url},'video/mp4',${tags}::jsonb,
                ${JSON.stringify({ render_job_id: job.id, probe: video.probe, audio_qa: { longest_narration_pause_seconds: video.narrationPauseSeconds, loudness: video.loudness }, render_ms: video.renderMs, storage_mode: storageMode, creative_direction: script.direction ?? context.source.direction, narration: artifacts.voice ? { model: artifacts.voice.model, voice: artifacts.voice.voice, seconds: artifacts.voice.seconds } : null,
                  ...(job.designMode ? { design_renderer: "remotion-vector", sara_sample_url: artifacts.saraSample?.url, openai_cost_usd: job.cost_usd,
                    voice_assessment: artifacts.voiceAssessment } : {}) })}::jsonb,
                'ffmpeg-4.1-libx264',${costEur},${video.probe.width},${video.probe.height},'9:16','PASS',${identityStatus},now()
        where exists (select 1 from public.render_jobs where id=${job.id}::uuid and claim_token=${job.claim_token}::uuid and state='RUNNING')`,
    sql`insert into public.assets (id,profile_id,content_id,source,kind,name,storage_url,mime_type,tags,metadata,model,cost_eur,width,height,format,quality_status,identity_status,updated_at)
        select ${coverAssetId}::uuid,${job.profile_id}::uuid,${context.contentId}::uuid,'REEL_COVER','IMAGE',${`reel-${job.id}-cover.png`},${cover.url},'image/png',${tags}::jsonb,
                ${JSON.stringify({ render_job_id: job.id, aspect_ratio: "9:16", storage_mode: storageMode })}::jsonb,
                'ffmpeg-4.1-frame',0,${video.probe.width},${video.probe.height},'9:16','PENDING',${identityStatus},now()
        where exists (select 1 from public.render_jobs where id=${job.id}::uuid and claim_token=${job.claim_token}::uuid and state='RUNNING')`,
    sql`insert into public.content_variants (id,content_id,profile_id,provider,format,eligible,hook,caption,cta,hashtags,visual_brief,image_asset_id,video_asset_id,alt_text,approval_status,workflow_status,qa_status,approval_mode)
        select ${variantId}::uuid,${context.contentId}::uuid,${job.profile_id}::uuid,${context.provider},'REEL',${!job.dry_run},${script.hook},${script.caption},${script.cta},
                ${JSON.stringify(script.hashtags)}::jsonb,${script.scenes.map((scene) => scene.visualBrief).join(" | ").slice(0, 2000)},${coverAssetId}::uuid,${videoAssetId}::uuid,
                ${`Reel: ${script.coverText}`.slice(0, 300)},'PENDING','REVIEW_REQUIRED','PENDING',
                'MANUAL'
        where exists (select 1 from public.render_jobs where id=${job.id}::uuid and claim_token=${job.claim_token}::uuid and state='RUNNING')`,
    sql`update public.render_jobs
        set state='READY_FOR_REVIEW', step='DONE', steps_completed=steps_total, output_variant_id=${variantId}::uuid, video_asset_id=${videoAssetId}::uuid,
            qa=${JSON.stringify(qa)}::jsonb, claim_token=null, lease_expires_at=null, completed_at=clock_timestamp(), updated_at=clock_timestamp()
        where id=${job.id}::uuid and claim_token=${job.claim_token}::uuid and state='RUNNING'
        returning id`,
  ]) as unknown as Array<Array<{ id: string }>>;
  if (!results[0]?.length || !results[4]?.length) throw new Error("RENDER_LEASE_LOST");
  return { outputVariantId: variantId, videoAssetId };
}

export async function listRenderJobs(sql: Sql, profileId: string) {
  return await sql`
    select job.id::text, job.state, job.step, job.steps_completed, job.steps_total, job.attempt_count, job.max_attempts,
           job.last_error_code, job.last_error_message, job.cost_usd::float8 as cost_usd, job.created_at, job.updated_at, job.completed_at,
           (job.state='FAILED' and job.step='QA' and job.last_error_code='REEL_TECHNICAL_QA_FAILED' and job.last_error_message='REEL_LOUDNESS_OUT_OF_RANGE'
             and job.artifacts ? 'video' and not (job.artifacts ? 'audioLevelRecovery') and job.attempt_count < job.max_attempts) as audio_level_repair_available,
           job.source_variant_id::text, job.output_variant_id::text, coalesce((job.input->>'dryRun')::boolean,false) as dry_run, job.kind, (job.input ? 'cinematic') as cinematic, job.input->>'designMode' as design_mode,
           (job.input->>'voiceTrial'='true') as voice_trial, job.input->>'designNarrator' as design_narrator,
           (job.state='READY_FOR_REVIEW' and job.input->>'designMode'='COMPARE' and not (job.input ? 'voiceTrial')
             and job.artifacts->'voice'->>'model'=${ITALIAN_NARRATION_MODEL} and job.artifacts ? 'saraSample') as coral_trial_available,
           (job.state='FAILED' and job.step='VOICE' and job.input->>'voiceTrial'='true'
             and job.last_error_code in ('REEL_VOICE_TOO_LONG','REEL_VOICE_PAUSE_TOO_LONG','OPENAI_REALTIME_VOICE_PROVIDER_ERROR')
             and not (job.artifacts ? 'voiceTimingSource') and job.attempt_count < job.max_attempts) as voice_trial_fit_available,
           (job.state='READY_FOR_REVIEW' and job.input->>'designMode'='COMPARE' and not (job.input ? 'voiceTrial')
             and job.artifacts->'voice'->>'model' not in (${REALTIME_NARRATION_MODEL},${ITALIAN_NARRATION_MODEL}) and job.artifacts ? 'saraSample') as voice_trial_available,
           (job.state='RUNNING' and job.step='RENDER' and job.input->>'designMode' in ('OPENAI','COMPARE')
             and job.lease_expires_at < clock_timestamp() and job.attempt_count < job.max_attempts) as render_lease_expired,
           (job.artifacts ? 'voiceTimingRetry' or job.attempt_count >= job.max_attempts) as voice_timing_retry_exhausted,
           (case when job.last_error_code='REEL_CINEMATIC_MEDIA_HOST_UNTRUSTED' then job.artifacts ? 'clipHostRetry'
             else job.artifacts ? 'clipThrottleRetryIndex' end) as clip_retry_exhausted,
           asset.storage_url as video_url, cover.storage_url as cover_url,
           job.artifacts->'script'->>'title' as title, job.artifacts->'script'->>'hook' as hook,
           (job.artifacts->'video'->'probe'->>'durationSeconds')::float8 as duration_seconds,
           output.workflow_status as output_workflow_status, output.qa_status as output_qa_status, output.caption as output_caption
    from public.render_jobs job
    left join public.assets asset on asset.id=job.video_asset_id and asset.profile_id=job.profile_id
    left join public.content_variants output on output.id=job.output_variant_id and output.profile_id=job.profile_id
    left join public.assets cover on cover.id=output.image_asset_id and cover.profile_id=job.profile_id
    where job.profile_id=${profileId}::uuid
    order by job.created_at desc
    limit 20`;
}
