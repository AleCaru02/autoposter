import type { VercelRequest, VercelResponse } from "@vercel/node";
import { timingSafeEqual } from "node:crypto";
import { neon } from "@neondatabase/serverless";
import { waitUntil } from "@vercel/functions";
import { handleUploadPresigned, type HandleUploadPresignedBody } from "@vercel/blob/client";
import { advanceRenderJob, ReelPipelineError } from "./_lib/reel/reel-pipeline.js";
import { claimDueRenderJobs, claimRenderJob, classifyRenderError, enqueueReelJob, failRenderJob, findRequestedReelJob, listRenderJobs, requeueDeniedReelVoice, requeueExpiredDesignRender, requeueInterruptedReelClips, requeueReelAudioLevel, requeueReelReview, requeueSavedRealtimeVoice, voiceTrialSource, yieldRenderJob } from "./_lib/reel/render-jobs.js";
import { createReelRuntime, loadReelContext } from "./_lib/reel/reel-runtime.js";
import { reelStorageConfigured } from "./_lib/reel/reel-storage.js";
import { importLocalReel, signLocalReelUpload } from "./_lib/reel/local-reel-import.js";
import { renderSelfTest } from "./_lib/reel/reel-selftest.js";
import { createDryRunReelRuntime, dryRunAllowed } from "./_lib/reel/reel-dry-run.js";
import { checkOpenAiModelAccess } from "./_lib/reel/openai-access.js";
import { REEL_SCRIPT_MODEL } from "./_lib/reel/reel-script.js";
import { enqueueAutoReelPilot, reviewAutoReelPilot } from "./_lib/reel/auto-reel.js";
import { dispatchContinuation, parseContinuationQuery } from "./_lib/reel/render-continuation.js";
import type { RenderJob } from "./_lib/reel/reel-pipeline.js";
import { authorizedUser } from "./_lib/profile-access.js";
import { advanceAvatarReelJob, DEFAULT_AVATAR_JOB_MAX_COST_USD } from "./_lib/avatar/avatar-reel.js";
import { createAvatarReelRuntime } from "./_lib/avatar/avatar-runtime.js";
import { activeConsent, getSetup, listAssets } from "./_lib/avatar/identity-store.js";
import { identityStorageConfigured } from "./_lib/avatar/identity-storage.js";
import { avatarProviderReadiness } from "./_lib/avatar/avatar-provider.js";
import { authorizeCinematicQuote, cinematicCapability, cinematicConfig, cinematicMaxUsd, cinematicShotCount, WAVESPEED_VOICE_POLICY } from "./_lib/reel/reel-cinematic.js";
import { normalizeDurationPolicy, resolveDurationPolicy } from "./_lib/reel/reel-duration.js";
import { EntitlementUsageService } from "./_lib/entitlement-usage.js";
import { ActivityBudgetEngine } from "./_lib/activity-budget.js";
import { DEFAULT_DESIGN_NARRATOR, DESIGN_CORAL_TRIAL_CAP_USD, DESIGN_ITALIAN_DURATION, DESIGN_ITALIAN_REEL_CAP_USD, DESIGN_REEL_CAP_USD, DESIGN_REEL_DURATION, DESIGN_VOICE_TRIAL_CAP_USD } from "./_lib/reel/reel-design.js";

// Pro + Fluid compute: one invocation can finish a whole Reel (script, voice, 6 stills, render).
export const config = { maxDuration: 800 };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WORK_BUDGET_MS = workBudgetMs();

/** 760 s of work per invocation; an isolated preview may shorten it (REEL_WORK_BUDGET_MS) to test cloud resume. */
function workBudgetMs(env: Record<string, string | undefined> = process.env) {
  const override = Number(env.REEL_WORK_BUDGET_MS);
  return env.VERCEL_ENV === "preview" && Number.isFinite(override) && override >= 30_000 && override < 760_000 ? override : 760_000;
}
/** Minimum time left to start another in-place attempt after a short retry backoff. */
const MIN_RUN_MS = 120_000;
const MAX_IN_PLACE_ROUNDS = 12;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Fail-closed switch: the paid Reel pipeline runs only with REEL_ENGINE_ENABLED=true. */
export function reelEngineReadiness(env: Record<string, string | undefined> = process.env) {
  const missing: string[] = [];
  if (env.REEL_ENGINE_ENABLED?.trim().toLowerCase() !== "true") missing.push("REEL_ENGINE_ENABLED");
  if (!env.DATABASE_URL) missing.push("DATABASE_URL");
  if (!env.OPENAI_API_KEY) missing.push("OPENAI_API_KEY");
  if (!reelStorageConfigured(env)) missing.push("BLOB_READ_WRITE_TOKEN");
  return { ready: missing.length === 0, missing };
}

function bearer(req: VercelRequest) {
  const value = req.headers.authorization;
  return value?.startsWith("Bearer ") ? value.slice(7).trim() || null : null;
}

function routePath(value: string | string[] | undefined) {
  return (Array.isArray(value) ? value.join("/") : value || "").split("/").filter(Boolean).join("/");
}

function cronAuthorized(req: VercelRequest) {
  const secret = process.env.CRON_SECRET;
  const received = bearer(req);
  if (!secret || !received) return false;
  const a = Buffer.from(secret, "utf8");
  const b = Buffer.from(received, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export { authorizedUser };

type RunOutcome = { state: string; retryInSeconds: number | null };

/** Why an avatar Reel cannot be queued (null = allowed). Live renders need the provider switch. */
export async function avatarEnqueueBlock(sql: ReturnType<typeof neon>, profileId: string, dryRun: boolean) {
  if (!identityStorageConfigured()) return "IDENTITY_STORAGE_NOT_CONFIGURED";
  const consent = await activeConsent(sql, profileId);
  if (!consent?.scopes.includes("FACE")) return "IDENTITY_CONSENT_REQUIRED";
  if (dryRun) {
    const assets = await listAssets(sql, profileId);
    return assets.some((asset) => asset.kind === "VIDEO" && asset.status === "READY") ? null : "AVATAR_TRAINING_VIDEO_MISSING";
  }
  const setup = await getSetup(sql, profileId);
  if (!avatarProviderReadiness(setup.provider).live) return "AVATAR_PROVIDER_NOT_ENABLED";
  return setup.face_status === "READY" ? null : "AVATAR_NOT_READY";
}

async function runJob(job: RenderJob, deadlineAt: number): Promise<RunOutcome> {
  const sql = neon(process.env.DATABASE_URL!);
  try {
    if (job.cinematic && ["SCRIPT", "VOICE", "VISUALS"].includes(job.step)
        && !cinematicConfig(process.env, job.cinematic.provider ?? "KLING"))
      throw new ReelPipelineError("REEL_CINEMATIC_NOT_CONFIGURED", false);
    const deps = job.dry_run
      ? createDryRunReelRuntime({ DATABASE_URL: process.env.DATABASE_URL, BLOB_READ_WRITE_TOKEN: process.env.BLOB_READ_WRITE_TOKEN })
      : createReelRuntime(process.env);
    const configuredCap = Number(process.env.REEL_JOB_MAX_COST_USD);
    const maxCostUsd = Number.isFinite(configuredCap) && configuredCap > 0 ? Math.min(configuredCap, 10) : 2;
    let result;
    if (job.kind === "REEL_AVATAR") {
      // Consent is re-checked at every run: a revocation stops the job before any new step.
      const consent = await activeConsent(sql, job.profile_id);
      if (!consent?.scopes.includes("FACE")) throw new ReelPipelineError("IDENTITY_CONSENT_REQUIRED", false);
      const setup = await getSetup(sql, job.profile_id);
      const avatarCap = Number(process.env.AVATAR_JOB_MAX_COST_USD);
      const avatarDeps = createAvatarReelRuntime(process.env, deps, { dryRun: job.dry_run, provider: setup.provider });
      result = await advanceAvatarReelJob(job, avatarDeps, { deadlineAt, maxCostUsd: Number.isFinite(avatarCap) && avatarCap > 0 ? Math.min(avatarCap, 10) : DEFAULT_AVATAR_JOB_MAX_COST_USD });
    } else {
      result = await advanceRenderJob(job, deps, { deadlineAt, maxCostUsd });
    }
    console.log("reel-render", { jobId: job.id, profileId: job.profile_id, state: result.state, step: job.step, costUsd: job.cost_usd });
    if (result.state === "RUNNING") {
      const delay = "reason" in result && result.reason === "WAITING_FOR_CLIPS" ? 45 : 0;
      await yieldRenderJob(sql, job, delay);
      return { state: "YIELDED", retryInSeconds: delay };
    }
    return { state: result.state, retryInSeconds: null };
  } catch (reason) {
    const code = reason instanceof ReelPipelineError ? reason.code : reason instanceof Error ? reason.message.split(":")[0] : "UNKNOWN";
    const detail = reason instanceof Error ? reason.message : "Errore sconosciuto";
    const classified = classifyRenderError(code);
    const retryable = reason instanceof ReelPipelineError ? reason.retryable && classified.retryable : classified.retryable;
    const failed = await failRenderJob(sql, job, code, detail, retryable, classified.state === "BLOCKED").catch(() => ({ state: "UNKNOWN", retryInSeconds: null }));
    console.error("reel-render-failed", { jobId: job.id, profileId: job.profile_id, step: job.step, code, state: failed.state, retryInSeconds: failed.retryInSeconds });
    return failed;
  }
}

async function handOff(jobId: string, hop: number, delaySeconds: number) {
  const result = await dispatchContinuation(process.env, jobId, hop, delaySeconds);
  console.log("reel-render-continuation", { jobId, hop, delaySeconds, ...result });
}

/**
 * Drives one job inside this invocation: claims it (lease + claim_token), runs it, retries a
 * short backoff in place when time allows, otherwise hands off to a fresh invocation of this
 * deployment. Never waits for the hourly cron unless the hand-off itself is impossible.
 */
async function driveRenderJob(jobId: string | null, deadlineAt: number, hop: number) {
  const sql = neon(process.env.DATABASE_URL!);
  const states: string[] = [];
  let target = jobId;
  for (let round = 0; round < MAX_IN_PLACE_ROUNDS; round += 1) {
    const job = target ? await claimRenderJob(sql, target) : (await claimDueRenderJobs(sql, 1))[0];
    if (!job) break;
    const outcome = await runJob(job, deadlineAt);
    states.push(outcome.state);
    if (outcome.state === "YIELDED") {
      const delay = outcome.retryInSeconds ? outcome.retryInSeconds + 1 : 0;
      if (delay && round + 1 < MAX_IN_PLACE_ROUNDS && Date.now() + delay * 1_000 + MIN_RUN_MS < deadlineAt) {
        await sleep(delay * 1_000);
        target = job.id;
        continue;
      }
      await handOff(job.id, hop + 1, delay);
      break;
    }
    if (outcome.state === "QUEUED" && outcome.retryInSeconds !== null) {
      const waitMs = (outcome.retryInSeconds + 1) * 1_000;
      if (round + 1 < MAX_IN_PLACE_ROUNDS && Date.now() + waitMs + MIN_RUN_MS < deadlineAt) {
        await sleep(waitMs);
        target = job.id;
        continue;
      }
      await handOff(job.id, hop + 1, outcome.retryInSeconds + 1);
    }
    break;
  }
  return states;
}

function startReelJob(jobId: string) {
  const deadlineAt = Date.now() + WORK_BUDGET_MS;
  waitUntil(driveRenderJob(jobId, deadlineAt, 0).catch((reason) => {
    console.error("reel-render-start-failed", { jobId, detail: reason instanceof Error ? reason.message.split(":")[0] : "UNKNOWN" });
  }));
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  res.setHeader("cache-control", "no-store");
  const path = routePath(req.query.path);
  const readiness = reelEngineReadiness();

  if (path === "tick") {
    if (req.method !== "GET") return res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
    if (!process.env.CRON_SECRET) return res.status(503).json({ error: "CRON_NOT_CONFIGURED" });
    if (!cronAuthorized(req)) return res.status(401).json({ error: "UNAUTHORIZED_CRON" });
    if (!readiness.ready) return res.status(200).json({ ok: true, processed: 0, engine: "DISABLED_CONFIG", missing: readiness.missing });
    const deadlineAt = Date.now() + WORK_BUDGET_MS;
    const continuation = parseContinuationQuery(req.query as Record<string, unknown>);
    if (continuation.jobId) {
      // Continuation from a previous invocation: accept at once, work in the background.
      const { jobId, hop, delaySeconds } = continuation;
      waitUntil((async () => {
        if (delaySeconds) await sleep(delaySeconds * 1_000);
        await driveRenderJob(jobId, deadlineAt, hop);
      })().catch((reason) => console.error("reel-render-continuation-failed", { jobId, hop, detail: reason instanceof Error ? reason.message.split(":")[0] : "UNKNOWN" })));
      return res.status(202).json({ ok: true, accepted: jobId, hop });
    }
    // First finalize QA for completed renders from an earlier tick, then enqueue
    // at most one new weekly Reel. Both gates are opt-in, owner scoped and budgeted.
    const autoQa = await reviewAutoReelPilot(process.env).catch((reason) => {
      console.error("auto-reel-qa", { code: reason instanceof Error ? reason.message.split(":")[0] : "AUTO_REEL_QA_ERROR" });
      return { reviewed: 0, reason: "AUTO_REEL_QA_FAILED" };
    });
    const autoEnqueue = await enqueueAutoReelPilot(process.env).catch((reason) => {
      console.error("auto-reel-enqueue", { code: reason instanceof Error ? reason.message.split(":")[0] : "AUTO_REEL_ENQUEUE_ERROR" });
      return { queued: false, reason: "AUTO_REEL_ENQUEUE_FAILED" };
    });
    const states = await driveRenderJob(null, deadlineAt, 0);
    return res.status(200).json({ ok: true, processed: states.length, states, autoQa, autoEnqueue });
  }

  if (path === "selftest") {
    // Zero-cost cloud proof: synthetic stills + tone, real FFmpeg render inside this function.
    // No database, no provider call, no user data. Preview is behind Vercel SSO; production needs CRON_SECRET.
    if (req.method !== "GET") return res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
    if (process.env.VERCEL_ENV !== "preview" && !cronAuthorized(req)) return res.status(401).json({ error: "UNAUTHORIZED" });
    try {
      if (req.query.check === "openai") {
        // Model metadata only: no generation, no cost. Never returns the key.
        if (!process.env.OPENAI_API_KEY) return res.status(200).json({ ready: false, error: "OPENAI_API_KEY_MISSING" });
        return res.status(200).json(await checkOpenAiModelAccess(process.env.OPENAI_API_KEY, REEL_SCRIPT_MODEL));
      }
      return res.status(200).json(await renderSelfTest());
    } catch (reason) {
      return res.status(500).json({ ok: false, error: reason instanceof Error ? reason.message.slice(0, 300) : "UNKNOWN" });
    }
  }

  const token = bearer(req);
  if (!token) return res.status(401).json({ error: "AUTH_REQUIRED" });
  const upload = path === "local-import/upload" ? req.body as HandleUploadPresignedBody | undefined : undefined;
  let localImport: { profileId?: string; sourceVariantId?: string; importId?: string } | undefined;
  if (path === "local-import/upload") {
    if (req.method !== "POST") return res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
    if (!upload || upload.type !== "blob.generate-presigned-url") return res.status(400).json({ error: "LOCAL_REEL_INPUT_INVALID" });
    try { localImport = JSON.parse(String(upload.payload.clientPayload ?? "{}")) ?? undefined; }
    catch { return res.status(400).json({ error: "LOCAL_REEL_INPUT_INVALID" }); }
  }
  const profileId = String((req.method === "GET" ? req.query.profileId : localImport?.profileId ?? req.body?.profileId) ?? "");
  if (!UUID.test(profileId)) return res.status(400).json({ error: "PROFILE_ID_REQUIRED" });

  try {
    const access = await authorizedUser(token, profileId);
    if (!access) return res.status(404).json({ error: "PROFILE_NOT_FOUND" });

    if (path === "local-import/upload" || path === "local-import/complete") {
      if (req.method !== "POST") return res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
      if (!process.env.DATABASE_URL || !process.env.BLOB_READ_WRITE_TOKEN?.trim()) {
        return res.status(503).json({ error: "REEL_STORAGE_NOT_CONFIGURED" });
      }
      const sql = neon(process.env.DATABASE_URL);
      const storageToken = process.env.BLOB_READ_WRITE_TOKEN.trim();
      const sourceId = String((localImport ?? req.body)?.sourceVariantId ?? "");
      const importId = String((localImport ?? req.body)?.importId ?? "");
      if (!UUID.test(sourceId) || !UUID.test(importId)) return res.status(400).json({ error: "LOCAL_REEL_INPUT_INVALID" });
      if (upload) {
        const request = new Request(`https://${req.headers.host ?? "localhost"}${req.url ?? "/api/render/local-import/upload"}`, {
          method: "POST",
          headers: new Headers(Object.entries(req.headers).flatMap(([key, value]) => typeof value === "string" ? [[key, value]] : [])),
        });
        const result = await handleUploadPresigned({
          body: upload, request, webhookPublicKey: process.env.BLOB_WEBHOOK_PUBLIC_KEY || "callbacks-disabled",
          getSignedToken: pathname => signLocalReelUpload(sql, profileId, sourceId, importId, pathname, storageToken),
        });
        return res.status(200).json(result);
      }
      return res.status(200).json(await importLocalReel(sql, profileId, sourceId, importId, storageToken));
    }

    if (path === "local-brief") {
      if (req.method !== "GET") return res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
      if (!process.env.DATABASE_URL) return res.status(503).json({ error: "DATABASE_URL_REQUIRED" });
      const variantId = String(req.query.sourceVariantId ?? "");
      if (!UUID.test(variantId)) return res.status(400).json({ error: "REEL_ENQUEUE_INPUT_INVALID" });
      const sql = neon(process.env.DATABASE_URL);
      const [profile] = await sql`select reel_min_seconds, reel_max_seconds from public.profiles where id=${profileId}::uuid` as Array<{ reel_min_seconds: number | null; reel_max_seconds: number | null }>;
      const { source } = await loadReelContext(sql, { profile_id: profileId, source_variant_id: variantId });
      const requested = req.query.minSeconds !== undefined || req.query.maxSeconds !== undefined
        ? normalizeDurationPolicy({ minSeconds: Number(req.query.minSeconds), maxSeconds: Number(req.query.maxSeconds) }, "CONTENT")
        : undefined;
      if (requested === null) return res.status(400).json({ error: "REEL_DURATION_INVALID" });
      const duration = resolveDurationPolicy({ content: requested, profile: profile && { minSeconds: profile.reel_min_seconds, maxSeconds: profile.reel_max_seconds } });
      return res.status(200).json({ version: 1, duration, source });
    }

    if (path === "status") {
      if (req.method !== "GET") return res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
      if (!process.env.DATABASE_URL) return res.status(200).json({ engine: { ready: false, missing: readiness.missing }, jobs: [] });
      const jobs = await listRenderJobs(neon(process.env.DATABASE_URL), profileId);
      const cinematic = process.env.REEL_ALLOW_GENERATIVE_VIDEO === "true" ? cinematicConfig(process.env) : null;
      const provider = cinematic && "provider" in cinematic ? cinematic.provider : undefined;
      const entitlement = new EntitlementUsageService(process.env.DATABASE_URL);
      const clips = cinematic ? await entitlement.canUseCapability(profileId, cinematicCapability(provider), provider ? cinematicShotCount(WAVESPEED_VOICE_POLICY, provider) : 1) : null;
      const scripts = provider === "WAVESPEED" ? await entitlement.canUseCapability(profileId, "video.reel.budget.script") : null;
      const [designScript, designVoice] = await Promise.all([
        entitlement.canUseCapability(profileId, "video.reel.budget.script"), entitlement.canUseCapability(profileId, "ai.voice.tts"),
      ]);
      const durations = provider === "WAVESPEED" ? [[WAVESPEED_VOICE_POLICY.minSeconds, WAVESPEED_VOICE_POLICY.maxSeconds]] : [[30, 40], [40, 50], [30, 60]];
      const cinematicQuotes = cinematic && clips?.allowed && (!scripts || scripts.allowed) ? Object.fromEntries(durations.flatMap(([minSeconds, maxSeconds]) => {
        const cap = cinematicMaxUsd({ minSeconds, maxSeconds, source: "CONTENT" }, cinematic.rateUsd, provider);
        return cap <= cinematic.maxUsd + 1e-9 ? [[`${minSeconds}-${maxSeconds}`, cap]] : [];
      })) : {};
      const cinematicUnavailable = !cinematic ? "PROVIDER" : clips?.reason === "ENTITLEMENT_DISABLED" || scripts?.reason === "ENTITLEMENT_DISABLED" ? "PLAN"
        : !clips?.allowed || (scripts && !scripts.allowed) ? "MONTHLY_LIMIT" : Object.keys(cinematicQuotes).length ? null : "QUOTE";
      return res.status(200).json({ engine: { ...readiness, dryRunAvailable: dryRunAllowed(), cinematicQuotes, cinematicProvider: provider, cinematicUnavailable,
        designNarrator: DEFAULT_DESIGN_NARRATOR, designRealtimeAvailable: designVoice.allowed, designComparisonQuote: DESIGN_ITALIAN_REEL_CAP_USD,
        designQuote: readiness.ready && designScript.allowed && (DEFAULT_DESIGN_NARRATOR === "SARA" || designVoice.allowed) ? DESIGN_REEL_CAP_USD : null }, jobs });
    }

    if (path === "voice-trial" || path === "coral-trial") {
      if (req.method !== "POST") return res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
      if (!readiness.ready) return res.status(409).json({ error: "REEL_ENGINE_NOT_CONFIGURED", missing: readiness.missing });
      const jobId = String(req.body?.jobId ?? "");
      if (!UUID.test(jobId)) return res.status(400).json({ error: "REEL_ENQUEUE_INPUT_INVALID" });
      const coralTrial = path === "coral-trial";
      const approvedCap = coralTrial ? DESIGN_CORAL_TRIAL_CAP_USD : DESIGN_VOICE_TRIAL_CAP_USD;
      if (req.body?.approvedMaxCostUsd !== approvedCap) return res.status(409).json({ error: "REEL_CINEMATIC_BUDGET_NOT_APPROVED" });
      const databaseUrl = process.env.DATABASE_URL!;
      const sql = neon(databaseUrl);
      const source = await voiceTrialSource(sql, profileId, jobId, coralTrial);
      if (!source) return res.status(409).json({ error: "REEL_VOICE_TRIAL_SOURCE_UNAVAILABLE" });
      const request = { profileId, sourceVariantId: source.source_variant_id, requestId: jobId, coralTrial };
      const existing = await findRequestedReelJob(sql, request);
      if (existing) return res.status(202).json({ jobId: existing.id, state: existing.state, created: false });
      const entitlement = new EntitlementUsageService(databaseUrl);
      const [voice, assessment] = await Promise.all([
        entitlement.canUseCapability(profileId, "ai.voice.tts"), coralTrial ? null : entitlement.canUseCapability(profileId, "ai.content.generate_text"),
      ]);
      if (!voice.allowed || assessment?.allowed === false) return res.status(409).json({ error: "CAPABILITY_REEL_MONTHLY_LIMIT" });
      const funding = await new ActivityBudgetEngine(databaseUrl).preflight({
        profileId, task: "COPY_FINAL", importance: "STANDARD", projectedOperationCostUsd: approvedCap, costBucket: "OTHER_AI",
      });
      if (!funding.allowed) return res.status(409).json({ error: funding.reason ?? "AI_BUDGET_HARD_STOP" });
      const trial = await enqueueReelJob(sql, { ...request, requestedBy: access.ownerId, duration: coralTrial ? DESIGN_ITALIAN_DURATION : DESIGN_REEL_DURATION, designMode: "COMPARE", voiceTrial: source.artifacts });
      if (trial.created) startReelJob(trial.id);
      return res.status(202).json({ jobId: trial.id, state: trial.state, created: trial.created });
    }

    if (path === "resume") {
      if (req.method !== "POST") return res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
      if (!readiness.ready) return res.status(409).json({ error: "REEL_ENGINE_NOT_CONFIGURED", missing: readiness.missing });
      const jobId = String(req.body?.jobId ?? "");
      if (!UUID.test(jobId)) return res.status(400).json({ error: "REEL_ENQUEUE_INPUT_INVALID" });
      const sql = neon(process.env.DATABASE_URL!);
      await requeueExpiredDesignRender(sql, profileId, jobId);
      const [job] = await sql`
        select id from public.render_jobs
        where id=${jobId}::uuid and profile_id=${profileId}::uuid and state='QUEUED'`;
      if (!job) return res.status(409).json({ error: "REEL_RESUME_UNAVAILABLE" });
      startReelJob(jobId);
      return res.status(202).json({ jobId, state: "QUEUED" });
    }

    if (path === "recover-audio-level" || path === "recover-voice" || path === "recover-voice-audio" || path === "recover-clips" || path === "recover-review") {
      if (req.method !== "POST") return res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
      if (!readiness.ready) return res.status(409).json({ error: "REEL_ENGINE_NOT_CONFIGURED", missing: readiness.missing });
      const jobId = String(req.body?.jobId ?? "");
      if (!UUID.test(jobId)) return res.status(400).json({ error: "REEL_ENQUEUE_INPUT_INVALID" });
      const requeue = path === "recover-audio-level" ? requeueReelAudioLevel : path === "recover-voice" ? requeueDeniedReelVoice : path === "recover-voice-audio" ? requeueSavedRealtimeVoice : path === "recover-clips" ? requeueInterruptedReelClips : requeueReelReview;
      const job = await requeue(neon(process.env.DATABASE_URL!), profileId, jobId);
      if (!job) return res.status(409).json({ error: "REEL_VOICE_RECOVERY_UNAVAILABLE" });
      startReelJob(job.id);
      return res.status(202).json({ jobId: job.id, state: "QUEUED" });
    }

    if (path === "enqueue") {
      if (req.method !== "POST") return res.status(405).json({ error: "METHOD_NOT_ALLOWED" });
      const dryRun = req.body?.dryRun === true;
      if (dryRun && !dryRunAllowed()) return res.status(403).json({ error: "REEL_DRY_RUN_NOT_ALLOWED" });
      const missing = dryRun ? readiness.missing.filter((key) => key !== "OPENAI_API_KEY") : readiness.missing;
      const databaseUrl = process.env.DATABASE_URL;
      if (!databaseUrl) return res.status(409).json({ error: "REEL_ENGINE_NOT_CONFIGURED", missing });
      const sourceVariantId = String(req.body?.sourceVariantId ?? "");
      const requestId = String(req.body?.requestId ?? "");
      if (!UUID.test(sourceVariantId) || !UUID.test(requestId)) return res.status(400).json({ error: "REEL_ENQUEUE_INPUT_INVALID" });
      const sql = neon(databaseUrl);
      const kind = req.body?.kind === "REEL_AVATAR" ? "REEL_AVATAR" : "REEL_FACELESS";
      const wantsCinematic = req.body?.cinematic === true;
      const designMode = req.body?.designMode === "COMPARE" ? "COMPARE" : req.body?.designMode === "OPENAI" ? "OPENAI" : undefined;
      if ((wantsCinematic || designMode) && (dryRun || kind === "REEL_AVATAR" || (wantsCinematic && designMode)))
        return res.status(400).json({ error: "REEL_ENQUEUE_INPUT_INVALID" });
      if (!wantsCinematic && !designMode && !dryRun && kind === "REEL_FACELESS")
        return res.status(409).json({ error: "REEL_CINEMATIC_MOTION_REQUIRED" });
      const reelRequest = { profileId, sourceVariantId, requestId, dryRun, kind } as const;
      const previousJob = await findRequestedReelJob(sql, reelRequest);
      if (previousJob) return res.status(202).json({ jobId: previousJob.id, state: previousJob.state, created: false });
      if (missing.length) return res.status(409).json({ error: "REEL_ENGINE_NOT_CONFIGURED", missing });
      if (wantsCinematic && process.env.REEL_ALLOW_GENERATIVE_VIDEO !== "true")
        return res.status(409).json({ error: "REEL_CINEMATIC_CAPABILITY_UNAVAILABLE" });
      if (designMode) {
        const approvedCap = designMode === "COMPARE" ? DESIGN_ITALIAN_REEL_CAP_USD : DESIGN_REEL_CAP_USD;
        if (req.body?.approvedMaxCostUsd !== approvedCap)
          return res.status(409).json({ error: "REEL_CINEMATIC_BUDGET_NOT_APPROVED" });
        const entitlement = new EntitlementUsageService(databaseUrl);
        const [script, voice] = await Promise.all([
          entitlement.canUseCapability(profileId, "video.reel.budget.script"), entitlement.canUseCapability(profileId, "ai.voice.tts"),
        ]);
        const needsPaidVoice = designMode === "COMPARE" || DEFAULT_DESIGN_NARRATOR !== "SARA";
        if (!script.allowed || (needsPaidVoice && !voice.allowed)) return res.status(409).json({ error: "CAPABILITY_REEL_MONTHLY_LIMIT" });
        const funding = await new ActivityBudgetEngine(databaseUrl).preflight({
          profileId, task: "COPY_FINAL", importance: "STANDARD", projectedOperationCostUsd: approvedCap, costBucket: "OTHER_AI",
        });
        if (!funding.allowed) return res.status(409).json({ error: funding.reason ?? "AI_BUDGET_HARD_STOP" });
      }
      const cinematic = wantsCinematic ? authorizeCinematicQuote(cinematicConfig(process.env), req.body?.duration, req.body?.approvedMaxCostUsd) : undefined;
      if (cinematic) {
        const policy = normalizeDurationPolicy(req.body.duration, "CONTENT")!;
        const entitlement = new EntitlementUsageService(databaseUrl);
        const allowed = await entitlement.canUseCapability(profileId, cinematicCapability(cinematic.provider), cinematicShotCount(policy, cinematic.provider));
        if (!allowed.allowed) return res.status(409).json({ error: "REEL_CINEMATIC_CAPABILITY_UNAVAILABLE" });
        if (cinematic.provider === "WAVESPEED" && !(await entitlement.canUseCapability(profileId, "video.reel.budget.script")).allowed)
          return res.status(409).json({ error: "REEL_CINEMATIC_MONTHLY_LIMIT" });
        const funding = await new ActivityBudgetEngine(databaseUrl).preflight({
          profileId, task: "COPY_FINAL", importance: "STANDARD", projectedOperationCostUsd: cinematic.capUsd, costBucket: cinematic.provider === "WAVESPEED" ? "OTHER_AI" : "HIGGSFIELD",
        });
        if (!funding.allowed) return res.status(409).json({ error: funding.reason ?? "AI_BUDGET_HARD_STOP" });
      }
      if (kind === "REEL_AVATAR") {
        const blocked = await avatarEnqueueBlock(sql, profileId, dryRun);
        if (blocked) return res.status(409).json({ error: blocked });
      }
      const duration = designMode === "COMPARE" ? DESIGN_ITALIAN_DURATION : designMode ? DESIGN_REEL_DURATION : cinematic?.fixedDurationSeconds ? WAVESPEED_VOICE_POLICY : req.body?.duration ?? undefined;
      const queued = await enqueueReelJob(sql, { ...reelRequest, requestedBy: access.ownerId, duration, cinematic, designMode });
      if (queued.created) startReelJob(queued.id);
      return res.status(202).json({ jobId: queued.id, state: queued.state, created: queued.created });
    }

    return res.status(404).json({ error: "RENDER_ROUTE_NOT_FOUND" });
  } catch (reason) {
    const code = reason instanceof Error ? reason.message.split(":")[0] : "UNKNOWN";
    if (code === "SESSION_INVALID") return res.status(401).json({ error: code });
    if (code === "REEL_DURATION_INVALID") return res.status(400).json({ error: code });
    if (code === "LOCAL_REEL_INPUT_INVALID") return res.status(400).json({ error: code });
    if (/^LOCAL_REEL_(INVALID_MEDIA|INVALID_AUDIO|UPLOAD_MISSING|IMPORT_CONFLICT)$/.test(code) || code === "REEL_VOICE_PAUSE_TOO_LONG") {
      return res.status(409).json({ error: code });
    }
    if (/^REEL_CINEMATIC_/.test(code)) return res.status(409).json({ error: code });
    if (/^REEL_(SOURCE_NOT_ELIGIBLE|QUEUE_FULL|ENQUEUE_INPUT_INVALID)$/.test(code)) return res.status(409).json({ error: code });
    console.error("reel-render-route-failed", { path, code });
    return res.status(500).json({ error: "RENDER_ROUTE_FAILED" });
  }
}
