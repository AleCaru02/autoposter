import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { CapabilityKey } from "../capabilities.js";
import { cinematicCapability, cinematicClipPrompt, cinematicClipSeconds, cinematicVisualReserveUsd, CINEMATIC_MODEL, WAVESPEED_VOICE_POLICY, type CinematicQuote } from "./reel-cinematic.js";
import { wavespeedShot, wavespeedVisualCapUsd, WAVESPEED_SHOT_COUNT } from "./wavespeed-video.js";
import { runMediaBinary } from "./media-binaries.js";
import { composeDeterministicTypography } from "../deterministic-text-compositor.js";
import { TypographyPreflightError } from "../deterministic-text-layout.js";
import type { TechnicalUsage } from "./capability-meter.js";
import { narrationText, REEL_SCRIPT_LENGTH_ERRORS, validateReelScript, type ReelScript, type ReelSource, type ScriptRequestOptions } from "./reel-script.js";
import { renderCaptionPng, splitCaptionCues, timeCaptionCues } from "./reel-captions.js";
import { changeAudioTempo, extractFrame, renderReel, REEL_FPS, type ReelSceneInput } from "./reel-render.js";
import { REEL_HEIGHT, REEL_WIDTH } from "./reel-captions.js";
import { renderMotionFrames, validMotionDirection, type ReelMotionOverlay } from "./reel-motion.js";
import { loudnessQa, longestNarrationPause, measureLoudness, narrationMixFilter, REEL_NARRATION_FILTER, probeAudioSeconds, probeReel, reelLoudnessRepairGain, reelTechnicalQa, type LoudnessMeasure, type ReelProbe } from "./reel-probe.js";
import { SARA_NARRATION_MODEL, SARA_NARRATION_VOICE } from "./sara-tts.js";
import { ITALIAN_NARRATION_MODEL, ITALIAN_NARRATION_VOICE, ITALIAN_VOICE_RESERVE_USD, REALTIME_NARRATION_MODEL } from "./openai-realtime-voice.js";
import { CORAL_NARRATION_MODEL, CORAL_NARRATION_VOICE, CORAL_VOICE_RESERVE_USD } from "./openai-audio-narration.js";
import { estimateTtsCostUsd, REEL_TTS_MODEL, REEL_TTS_VOICE, TTS_COST_BASIS, TTS_RATES } from "./openai-tts.js";
import { DESIGN_CORAL_TRIAL_CAP_USD, DESIGN_ITALIAN_DURATION, DESIGN_ITALIAN_REEL_CAP_USD, DESIGN_REEL_CAP_USD, DESIGN_REEL_DURATION, DESIGN_VOICE_TRIAL_CAP_USD, renderDesignScene, SARA_CLOUD_MODEL, SARA_CLOUD_VOICE, type DesignNarrator } from "./reel-design.js";
import { VOICE_COMPARISON_RESERVE_USD, type VoiceAssessment } from "./reel-voice-comparison.js";
import { countWords, DEFAULT_REEL_DURATION, planVoiceFit, REEL_DURATION_BOUNDS, REEL_MAX_VOICE_PAUSE_SECONDS, REEL_TAIL_SECONDS, scriptTargets, type ReelDurationPolicy } from "./reel-duration.js";

/**
 * Resumable Reel pipeline. Each step is idempotent and persists its artifacts before the next
 * one starts, so an interrupted function resumes from the saved step instead of paying twice.
 * Cheap steps run first: the narration (script + voice) is measured against the duration policy
 * before any image is paid for. Progress shown = steps_completed / steps_total.
 */
export const REEL_STEPS = ["SCRIPT", "VOICE", "VISUALS", "RENDER", "QA"] as const;
export type ReelStep = (typeof REEL_STEPS)[number] | "AVATAR" | "DONE";

export type StoredArtifact = { url: string; sizeBytes: number; contentType: string };
export type ReelVoiceArtifact = StoredArtifact & {
  seconds: number;
  model: string;
  voice: string;
  /** Narration length as returned by the TTS provider, before any tempo correction. */
  rawSeconds?: number;
  tempo?: number;
  tailSeconds?: number;
  /** Set when the measured voice cannot fit the policy: the job stops before VISUALS. */
  blocked?: { code: string; message: string };
};

export function isSupportedReelVoice(narration: Pick<ReelVoiceArtifact, "model" | "voice" | "blocked"> | undefined, designed = false) {
  if (!narration || narration.blocked) return false;
  return (designed && ((narration.model === REEL_TTS_MODEL && narration.voice === REEL_TTS_VOICE) ||
    (narration.model === ITALIAN_NARRATION_MODEL && narration.voice === ITALIAN_NARRATION_VOICE) ||
    (narration.model === CORAL_NARRATION_MODEL && narration.voice === CORAL_NARRATION_VOICE) ||
    (narration.model === SARA_CLOUD_MODEL && narration.voice === SARA_CLOUD_VOICE))) ||
    (narration.model === SARA_NARRATION_MODEL && narration.voice === SARA_NARRATION_VOICE) ||
    (narration.model === REALTIME_NARRATION_MODEL && narration.voice === "marin");
}
export type ReelArtifacts = {
  script?: ReelScript;
  /** Avatar Reels: talking-head video kept in the PRIVATE identity store (pathname, never a public URL). */
  avatar?: { pathname: string; seconds: number; provider: string; simulated: boolean; renderId?: string };
  /** True when video/cover live in the private identity store (avatar Reels). */
  privateMedia?: boolean;
  scenes?: Array<StoredArtifact & { index: number; kind?: "VIDEO" }>;
  clipRequests?: Array<{ index: number; requestId: string; expiresAt: number; costUsd?: number }>;
  voice?: ReelVoiceArtifact;
  saraSample?: StoredArtifact;
  voiceAssessment?: VoiceAssessment;
  voiceRecovery?: true;
  voiceTimingRetry?: true;
  voiceTimingPreviousSeconds?: number;
  voiceTimingSource?: ReelVoiceArtifact;
  clipThrottleRetryIndex?: number;
  video?: StoredArtifact & { probe: ReelProbe; renderMs: number; loudness?: Pick<LoudnessMeasure, "integratedLufs" | "truePeakDb" | "lra">; narrationLoudness?: Pick<LoudnessMeasure, "integratedLufs" | "truePeakDb">; narrationPauseSeconds?: number };
  cover?: StoredArtifact;
  qa?: { technical: "PASS" | "FAIL"; errors: string[] };
  lengthControl?: { policy: ReelDurationPolicy; scriptWords: number; scriptAttempts: number; scenes: number };
};

export type RenderJob = {
  id: string;
  profile_id: string;
  source_variant_id: string | null;
  step: ReelStep;
  steps_completed: number;
  steps_total: number;
  attempt_count: number;
  max_attempts: number;
  claim_token: string;
  artifacts: ReelArtifacts;
  cost_usd: number;
  /** Preview-only pipeline check with deterministic stand-ins instead of paid AI providers. */
  dry_run: boolean;
  /** Resolved at enqueue (content > profile > default) and stable across resumes. */
  duration?: ReelDurationPolicy;
  kind?: "REEL_FACELESS" | "REEL_AVATAR";
  cinematic?: CinematicQuote;
  designMode?: "OPENAI" | "COMPARE";
  designNarrator?: DesignNarrator;
  voiceTrial?: boolean;
};

export type ReelContext = { source: ReelSource; contentId: string; provider: "INSTAGRAM" | "FACEBOOK"; brandAccent: string | null };

export type Metered = <T>(input: {
  capability: CapabilityKey;
  idempotencyKey: string;
  estimatedUsd: number;
  costBucket?: "HIGGSFIELD";
  run: () => Promise<{ value: T; usage: TechnicalUsage[] }>;
  encode: (value: T) => Record<string, unknown>;
  decode: (cached: Record<string, unknown>) => T;
}) => Promise<{ value: T; costUsd: number }>;

export type ReelDeps = {
  now(): number;
  loadContext(job: RenderJob): Promise<ReelContext>;
  metered: Metered;
  generateScript(source: ReelSource, options: ScriptRequestOptions): Promise<{ value: ReelScript; usage: TechnicalUsage[] }>;
  /** Generates one 9:16 still (metered internally through ImageGenerationMetering). */
  generateSceneImage(input: { job: RenderJob; context: ReelContext; index: number; visualBrief: string; voiceover: string }): Promise<{ stored: StoredArtifact; costUsd: number }>;
  cinematic?: {
    submit(input: { index: number; prompt: string; seconds: number; quote: CinematicQuote; quotedCostUsd: number }): Promise<{ requestId: string; costUsd: number }>;
    collect(job: RenderJob, index: number, requestId: string): Promise<StoredArtifact | null>;
  };
  synthesize(text: string, tone: string | null, policy: ReelDurationPolicy, recoverVoice?: boolean): Promise<{
    value: { audio: Uint8Array; model: string; voice: string; mimeType?: "audio/wav"; matchedScript?: boolean };
    usage: TechnicalUsage[];
  }>;
  synthesizeDesign?(text: string, tone: string | null, policy: ReelDurationPolicy, previousSeconds?: number, narrator?: DesignNarrator): ReturnType<ReelDeps["synthesize"]>;
  synthesizeSaraSample?(lines: string[]): Promise<Uint8Array>;
  assessVoices?(realtimeMp3: Uint8Array, saraMp3: Uint8Array): Promise<{ value: VoiceAssessment; usage: TechnicalUsage[] }>;
  store(job: RenderJob, name: string, body: Uint8Array, contentType: string): Promise<StoredArtifact>;
  fetchArtifact(url: string): Promise<Uint8Array>;
  saveStep(job: RenderJob, patch: { step: ReelStep; stepsCompleted: number; artifacts: ReelArtifacts; costDeltaUsd: number }): Promise<void>;
  finalize(job: RenderJob, context: ReelContext, artifacts: ReelArtifacts): Promise<{ outputVariantId: string; videoAssetId: string }>;
};

export class ReelPipelineError extends Error {
  constructor(public readonly code: string, public readonly retryable: boolean, message?: string) {
    super(message ?? code);
  }
}

/** Worst-case reserves per paid call (same values the entitlement packages reserve). */
export const REEL_COST_RESERVE_USD = { script: 0.08, image: 0.25, voice: 0.05 } as const;
export const DEFAULT_REEL_JOB_MAX_COST_USD = 2;

/** Hard per-job spending cap: refuse a paid step if the worst case of what is left would exceed it. */
export function assertWithinJobCap(job: RenderJob, projectedRemainingUsd: number, capUsd: number) {
  if (!(capUsd > 0)) throw new ReelPipelineError("REEL_JOB_BUDGET_CAP_INVALID", false);
  if (job.cost_usd + projectedRemainingUsd > capUsd + 1e-9) {
    throw new ReelPipelineError("AI_BUDGET_REEL_JOB_CAP", false, `Spesa prevista ${(job.cost_usd + projectedRemainingUsd).toFixed(2)} $ oltre il tetto di ${capUsd.toFixed(2)} $ per Reel`);
  }
}

export function jobDurationPolicy(job: Pick<RenderJob, "duration" | "cinematic" | "designMode" | "designNarrator">): ReelDurationPolicy {
  if (job.designMode) return job.designNarrator === "ITALIAN" || job.designNarrator === "CORAL" ? DESIGN_ITALIAN_DURATION : DESIGN_REEL_DURATION;
  return job.cinematic?.fixedDurationSeconds ? WAVESPEED_VOICE_POLICY : job.duration ?? { ...DEFAULT_REEL_DURATION };
}

function fixedReelDuration(job: RenderJob) {
  return job.designMode && job.designNarrator !== "ITALIAN" && job.designNarrator !== "CORAL" ? DESIGN_REEL_DURATION.maxSeconds : job.cinematic?.fixedDurationSeconds;
}

export function narrationPauseMessage(seconds: number) {
  return "Pausa senza parlato di " + seconds.toFixed(2) + " s. Il massimo è 1 secondo.";
}

export function reelOutputDurationOutOfRange(durationSeconds: number, policy: Pick<ReelDurationPolicy, "minSeconds" | "maxSeconds">) {
  // FFprobe rounds track durations to milliseconds. AAC can extend the MP4 container by a packet.
  return durationSeconds < Math.max(REEL_DURATION_BOUNDS.min, policy.minSeconds) - 0.001
    || durationSeconds > Math.min(REEL_DURATION_BOUNDS.max, policy.maxSeconds) + 0.001;
}

function nextStep(step: ReelStep): ReelStep {
  const index = REEL_STEPS.indexOf(step as (typeof REEL_STEPS)[number]);
  return index < 0 || index === REEL_STEPS.length - 1 ? "DONE" : REEL_STEPS[index + 1];
}

/** Scene durations follow the share of narration each scene speaks; the tail holds the CTA. */
export function sceneDurations(script: ReelScript, narrationSeconds: number, tailSeconds = REEL_TAIL_SECONDS) {
  const lengths = script.scenes.map((scene) => Math.max(scene.voiceover.trim().length, 1));
  const total = lengths.reduce((sum, value) => sum + value, 0);
  const durations = lengths.map((length) => Math.max(1, (length / total) * narrationSeconds));
  durations[durations.length - 1] += tailSeconds;
  const scale = (narrationSeconds + tailSeconds) / durations.reduce((sum, value) => sum + value, 0);
  return durations.map((value) => Number((value * scale).toFixed(3)));
}

function visualCostReserve(job: RenderJob, scenes: number, policy: ReelDurationPolicy) {
  if (job.designMode) return 0;
  if (job.cinematic?.provider === "WAVESPEED") return wavespeedVisualCapUsd(job.cinematic.videoModel);
  return job.cinematic
    ? cinematicVisualReserveUsd(policy.maxSeconds, scenes, job.cinematic.rateUsd)
    : scenes * REEL_COST_RESERVE_USD.image;
}

/** Persists money already spent before a deterministic stop, so job cost always matches usage. */
async function stopAfterSpend(job: RenderJob, deps: ReelDeps, artifacts: ReelArtifacts, spentUsd: number, error: ReelPipelineError): Promise<never> {
  if (spentUsd > 0) {
    await deps.saveStep(job, { step: job.step, stepsCompleted: job.steps_completed, artifacts, costDeltaUsd: spentUsd });
    job.cost_usd += spentUsd;
    job.artifacts = artifacts;
  }
  throw error;
}

/** Script step, shared by faceless and avatar Reels (same limits, rewrite and metering). */
export async function runScript(job: RenderJob, deps: ReelDeps, context: ReelContext, capUsd: number) {
  if (job.artifacts.script) return { artifacts: job.artifacts, cost: 0 }; // resume: already paid and persisted
  const policy = jobDurationPolicy(job);
  const targets = scriptTargets(policy);
  const exactScenes = job.designMode ? 5 : job.cinematic?.provider === "WAVESPEED" ? WAVESPEED_SHOT_COUNT : undefined;
  const italianDirection = job.designNarrator === "ITALIAN";
  const worstRest = visualCostReserve(job, targets.maxScenes, policy) + (italianDirection ? ITALIAN_VOICE_RESERVE_USD + VOICE_COMPARISON_RESERVE_USD : REEL_COST_RESERVE_USD.voice);
  // Worst case includes one corrective rewrite of the script.
  assertWithinJobCap(job, 2 * REEL_COST_RESERVE_USD.script + worstRest, capUsd);
  const request = (idempotencyKey: string, feedback: string | null) => deps.metered({
    capability: exactScenes && !feedback ? "video.reel.budget.script" : "ai.reel.script",
    idempotencyKey,
    estimatedUsd: REEL_COST_RESERVE_USD.script,
    run: () => deps.generateScript(context.source, { policy, feedback, cinematic: Boolean(job.cinematic), designed: Boolean(job.designMode), exactScenes, italianDirection, fixedDurationSeconds: fixedReelDuration(job) }),
    encode: (script) => ({ script }),
    decode: (cached) => cached.script as ReelScript,
  });
  const first = await request(`reel-script:v1:${job.id}`, null);
  let cost = first.costUsd;
  let script = first.value;
  let attempts = 1;
  let errors = validateReelScript(script, context.source, policy, exactScenes, Boolean(job.designMode));
  const canCorrect = errors.length > 0 && errors.every((code) =>
    (REEL_SCRIPT_LENGTH_ERRORS as readonly string[]).includes(code)
    || ["REEL_SCRIPT_MOTION_MISSING", "REEL_SCRIPT_EDITORIAL_CTA", "REEL_SCRIPT_REPEATED_SHOT", "REEL_SCRIPT_VISUAL_BRIEF_WEAK", "REEL_GRAPHIC_BRIEF_INVALID"].includes(code));
  if (canCorrect) {
    // One corrective rewrite (~0,01 $) is far cheaper than paying images for a Reel that is too long.
    assertWithinJobCap({ ...job, cost_usd: job.cost_usd + cost }, REEL_COST_RESERVE_USD.script + worstRest, capUsd);
    const words = countWords(narrationText(script));
    const sceneCount = exactScenes ? `${exactScenes} scene` : `${targets.minScenes}-${targets.maxScenes} scene`;
    const fixMotion = errors.includes("REEL_SCRIPT_MOTION_MISSING") ? " In almeno due scene indica una reazione grafica valida con le posizioni del gesto e l'istante in cui avviene." : "";
    const fixVisuals = errors.some((code) => code === "REEL_SCRIPT_REPEATED_SHOT" || code === "REEL_SCRIPT_VISUAL_BRIEF_WEAK")
      ? " Correggi le inquadrature ripetute o generiche. Fai avanzare un gesto, mostra una prova da vicino o cambia lo stato di un oggetto. Mantieni la stessa ambientazione e palette." : "";
    const wordRange = italianDirection ? "70-75" : `${targets.minWords}-${targets.maxWords}`;
    const feedback = `La versione precedente aveva ${words} parole e ${script.scenes.length} scene. Riscrivila con ${wordRange} parole totali di voiceover e ${sceneCount}, mantenendo hook, messaggio e call to action.${fixMotion}${fixVisuals}`;
    const second = await request(`reel-script:v1:${job.id}:fix1`, feedback);
    cost += second.costUsd;
    script = second.value;
    attempts = 2;
    errors = validateReelScript(script, context.source, policy, exactScenes, Boolean(job.designMode));
  }
  if (errors.length) return stopAfterSpend(job, deps, job.artifacts, cost, new ReelPipelineError("REEL_SCRIPT_REJECTED", false, errors.join(",")));
  const lengthControl = { policy, scriptWords: countWords(narrationText(script)), scriptAttempts: attempts, scenes: script.scenes.length };
  return { artifacts: { ...job.artifacts, script: { ...script, direction: context.source.direction }, lengthControl }, cost };
}

async function compactRealtimePauses(source: string, output: string, onlyLongPauses = false) {
  const pauses = onlyLongPauses ? "stop_duration=0.75:stop_threshold=-46dB:stop_silence=0.34" : "stop_duration=0.30:stop_threshold=-46dB:stop_silence=0.22";
  const ffmpeg = await runMediaBinary("ffmpeg", ["-y", "-loglevel", "error", "-i", source, "-af",
    `silenceremove=start_periods=1:start_duration=0.015:start_threshold=-48dB:start_silence=0.10:stop_periods=-1:${pauses}`, output], { timeoutMs: 35_000 });
  if (ffmpeg.code !== 0) throw new ReelPipelineError("REEL_VOICE_TRIAL_FIT_FAILED", false);
}

async function fitSavedRealtimeVoice(job: RenderJob, deps: ReelDeps, source: ReelVoiceArtifact) {
  const dir = mkdtempSync(join(tmpdir(), "reel-realtime-fit-"));
  try {
    const raw = join(dir, source.contentType === "audio/wav" ? "voice.wav" : "voice.mp3");
    const compact = join(dir, "compact.wav");
    const output = join(dir, "voice-fit.mp3");
    writeFileSync(raw, await deps.fetchArtifact(source.url));
    await compactRealtimePauses(raw, compact);
    const fit = planVoiceFit(await probeAudioSeconds(compact), jobDurationPolicy(job), 30);
    if (fit.action === "BLOCK") throw new ReelPipelineError(fit.code, false, fit.message);
    const tempo = "tempo" in fit ? fit.tempo : 1;
    await changeAudioTempo(compact, output, tempo);
    const seconds = await probeAudioSeconds(output);
    const mix = narrationMixFilter(await measureLoudness(output, REEL_NARRATION_FILTER));
    const pause = await longestNarrationPause(output, 30, mix);
    if (pause > REEL_MAX_VOICE_PAUSE_SECONDS) throw new ReelPipelineError("REEL_VOICE_PAUSE_TOO_LONG", false, narrationPauseMessage(pause));
    const stored = await deps.store(job, "voice-fit.mp3", readFileSync(output), "audio/mpeg");
    const voice: ReelVoiceArtifact = { ...stored, seconds, rawSeconds: source.rawSeconds, model: source.model, voice: source.voice, tempo, tailSeconds: Math.max(0, 30 - seconds) };
    return { artifacts: { ...job.artifacts, voice }, cost: 0 };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export async function runVoice(job: RenderJob, deps: ReelDeps, context: ReelContext, capUsd: number) {
  const script = job.artifacts.script;
  if (!script) throw new ReelPipelineError("REEL_SCRIPT_MISSING", false);
  const policy = jobDurationPolicy(job);
  const existing = job.artifacts.voice;
  if (existing?.blocked) throw new ReelPipelineError(existing.blocked.code, false, existing.blocked.message);
  if (existing) return { artifacts: job.artifacts, cost: 0 }; // resume: already paid and persisted
  if (job.voiceTrial && job.artifacts.voiceTimingSource) return fitSavedRealtimeVoice(job, deps, job.artifacts.voiceTimingSource);
  const narrator = job.designNarrator ?? (job.voiceTrial ? "REALTIME" : undefined);
  const voiceReserve = narrator === "CORAL" ? CORAL_VOICE_RESERVE_USD : narrator === "SARA" ? 0 : narrator === "ITALIAN" ? ITALIAN_VOICE_RESERVE_USD : REEL_COST_RESERVE_USD.voice;
  assertWithinJobCap(job, voiceReserve + (job.kind === "REEL_AVATAR" ? 0 : visualCostReserve(job, script.scenes.length, policy)), capUsd);
  const text = narrationText(script);
  const prepareVoice = async () => {
    const spoken = job.designMode
      ? await deps.synthesizeDesign?.(text, context.source.tone, policy, job.artifacts.voiceTimingPreviousSeconds, narrator)
      : await deps.synthesize(text, context.source.tone, policy, job.artifacts.voiceTimingRetry || job.artifacts.voiceRecovery);
    if (!spoken) throw new ReelPipelineError("REEL_DESIGN_VOICE_NOT_CONFIGURED", false);
    const dir = mkdtempSync(join(tmpdir(), "reel-voice-"));
    try {
      const rawPath = join(dir, spoken.value.mimeType === "audio/wav" ? "voice-raw.wav" : "voice-raw.mp3");
      writeFileSync(rawPath, spoken.value.audio);
      const rawSeconds = await probeAudioSeconds(rawPath);
      const fixedDuration = fixedReelDuration(job);
      let fit = planVoiceFit(rawSeconds, policy, fixedDuration);
      let measuredPath = rawPath;
      let audio = spoken.value.audio;
      let mimeType: string = spoken.value.mimeType ?? "audio/mpeg";
      let seconds = rawSeconds;
      const tooLong = fit.action === "BLOCK" && fit.code === "REEL_VOICE_TOO_LONG";
      const longCoralPause = narrator === "CORAL" && spoken.value.matchedScript !== false && !tooLong
        && await longestNarrationPause(rawPath, rawSeconds, REEL_NARRATION_FILTER).catch(() => 0) > REEL_MAX_VOICE_PAUSE_SECONDS;
      if (spoken.value.matchedScript !== false && (((narrator === "REALTIME" || narrator === "ITALIAN" || narrator === "CORAL") && tooLong) || longCoralPause)) {
        const compact = join(dir, "compact.wav");
        const compactSeconds = await compactRealtimePauses(rawPath, compact, longCoralPause).then(() => probeAudioSeconds(compact)).catch(() => null);
        const compactFit = compactSeconds === null ? fit : planVoiceFit(compactSeconds, policy, fixedDuration);
        if (compactSeconds !== null && compactFit.action !== "BLOCK") {
          measuredPath = compact;
          seconds = compactSeconds;
          fit = compactFit;
          audio = readFileSync(compact);
          mimeType = "audio/wav";
        }
      }
      if ("tempo" in fit) {
        const fittedPath = join(dir, "voice.mp3");
        await changeAudioTempo(measuredPath, fittedPath, fit.tempo);
        measuredPath = fittedPath;
        audio = new Uint8Array(readFileSync(fittedPath));
        mimeType = "audio/mpeg";
        seconds = await probeAudioSeconds(fittedPath);
      }
      const tailSeconds = fit.action === "BLOCK" ? REEL_TAIL_SECONDS : fixedDuration ? Math.max(0, fixedDuration - seconds) : fit.tailSeconds;
      let pauseSeconds = 0;
      if (fit.action !== "BLOCK" && spoken.value.matchedScript !== false) {
        const loudness = await measureLoudness(measuredPath, REEL_NARRATION_FILTER);
        pauseSeconds = await longestNarrationPause(measuredPath, fixedDuration ?? seconds + tailSeconds, narrationMixFilter(loudness));
      }
      const stored = await deps.store(job, mimeType === "audio/wav" ? "voice.wav" : "voice.mp3", audio, mimeType);
      const usage = spoken.usage.map((event) => ({ ...event, costUsd: event.costUsd ?? estimateTtsCostUsd(rawSeconds, text.length), metadata: { ...(event.metadata ?? {}), seconds: rawSeconds, ...(event.costUsd == null ? { cost_basis: TTS_COST_BASIS, rates_verified_at: TTS_RATES.verifiedAt } : {}) } }));
      const value: ReelVoiceArtifact = {
        ...stored, seconds, rawSeconds, model: spoken.value.model, voice: spoken.value.voice,
        tempo: "tempo" in fit ? fit.tempo : 1,
        tailSeconds,
        ...(spoken.value.matchedScript === false
          ? { blocked: { code: "REEL_VOICE_SCRIPT_MISMATCH", message: "La narrazione non corrisponde al copione." } }
          : fit.action === "BLOCK" ? { blocked: { code: fit.code, message: fit.message } }
            : pauseSeconds > REEL_MAX_VOICE_PAUSE_SECONDS ? { blocked: { code: "REEL_VOICE_PAUSE_TOO_LONG", message: narrationPauseMessage(pauseSeconds) } } : {}),
      };
      return { value, usage };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const result = narrator === "SARA" ? { value: (await prepareVoice()).value, costUsd: 0 } : await deps.metered<ReelVoiceArtifact>({
    capability: "ai.voice.tts",
    idempotencyKey: `reel-tts:v1:${job.id}${job.artifacts.voiceTimingRetry ? ":timing" : job.artifacts.voiceRecovery ? ":recovery" : ""}`,
    estimatedUsd: voiceReserve,
    run: prepareVoice,
    encode: (voice) => ({ voice }),
    decode: (cached) => cached.voice as ReelVoiceArtifact,
  });
  const artifacts = { ...job.artifacts, voice: result.value };
  if (result.value.blocked) {
    // The TTS call is paid; images are not. Stop here with the cost recorded.
    return stopAfterSpend(job, deps, artifacts, result.costUsd, new ReelPipelineError(result.value.blocked.code, false, result.value.blocked.message));
  }
  return { artifacts, cost: result.costUsd };
}

async function runVisuals(job: RenderJob, deps: ReelDeps, context: ReelContext, capUsd: number) {
  const script = job.artifacts.script;
  if (!script) throw new ReelPipelineError("REEL_SCRIPT_MISSING", false);
  if (!job.artifacts.voice || job.artifacts.voice.blocked) throw new ReelPipelineError("REEL_VOICE_MISSING", false);
  const scenes = [...(job.artifacts.scenes ?? [])];
  const missingScenes = script.scenes.filter((_, index) => !scenes.some((stored) => stored.index === index)).length;
  assertWithinJobCap(job, missingScenes * REEL_COST_RESERVE_USD.image, capUsd);
  for (const [index, scene] of script.scenes.entries()) {
    if (scenes.some((stored) => stored.index === index)) continue; // resume: never regenerate a stored still
    const image = await deps.generateSceneImage({ job, context, index, visualBrief: scene.visualBrief, voiceover: scene.voiceover });
    scenes.push({ ...image.stored, index });
    // Persist after every still so a timeout mid-step keeps what was already paid for.
    await deps.saveStep(job, { step: "VISUALS", stepsCompleted: job.steps_completed, artifacts: { ...job.artifacts, scenes }, costDeltaUsd: image.costUsd });
    job.artifacts = { ...job.artifacts, scenes };
    job.cost_usd += image.costUsd;
  }
  return { artifacts: { ...job.artifacts, scenes: scenes.sort((a, b) => a.index - b.index) }, cost: 0 };
}

async function saveSaraComparison(job: RenderJob, deps: ReelDeps) {
  const script = job.artifacts.script;
  if (!script) throw new ReelPipelineError("REEL_SCRIPT_MISSING", false);
  if (!deps.synthesizeSaraSample) throw new ReelPipelineError("REEL_SARA_CLOUD_NOT_CONFIGURED", false);
  const dir = mkdtempSync(join(tmpdir(), "reel-sara-"));
  try {
    const raw = join(dir, "sara.wav");
    const output = join(dir, "sara.mp3");
    writeFileSync(raw, await deps.synthesizeSaraSample(script.scenes.map((scene) => scene.voiceover)));
    const loudness = narrationMixFilter(await measureLoudness(raw, REEL_NARRATION_FILTER));
    const result = await runMediaBinary("ffmpeg", ["-y", "-loglevel", "error", "-i", raw, "-af", loudness,
      "-ar", "48000", "-b:a", "128k", output], { timeoutMs: 25_000 });
    if (result.code !== 0) throw new ReelPipelineError("REEL_SARA_CLOUD_AUDIO", false);
    return await deps.store(job, "sara-comparison.mp3", readFileSync(output), "audio/mpeg");
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

async function prepareReelDesign(job: RenderJob, deps: ReelDeps, capUsd: number) {
  if (job.designMode !== "COMPARE") return { artifacts: job.artifacts, cost: 0 };
  const saraSample = job.artifacts.saraSample ?? await saveSaraComparison(job, deps);
  const artifacts = { ...job.artifacts, saraSample };
  if (((job.voiceTrial && job.designNarrator !== "CORAL") || job.designNarrator === "ITALIAN") && job.artifacts.voice && deps.assessVoices) {
    const voice = job.artifacts.voice;
    const assess = deps.assessVoices;
    const dir = mkdtempSync(join(tmpdir(), "reel-voice-compare-"));
    try {
      assertWithinJobCap(job, VOICE_COMPARISON_RESERVE_USD, capUsd);
      const [realtime, sara] = await Promise.all([deps.fetchArtifact(voice.url), deps.fetchArtifact(saraSample.url)]);
      const raw = join(dir, voice.contentType === "audio/wav" ? "voice.wav" : "voice.mp3");
      const normalized = join(dir, "normalized.mp3");
      writeFileSync(raw, realtime);
      const filter = narrationMixFilter(await measureLoudness(raw, REEL_NARRATION_FILTER));
      const converted = await runMediaBinary("ffmpeg", ["-y", "-loglevel", "error", "-i", raw, "-af", filter, "-ar", "48000", "-b:a", "128k", normalized], { timeoutMs: 25_000 });
      if (converted.code !== 0) throw new Error("REEL_VOICE_COMPARISON_AUDIO_FAILED");
      const verdict = await deps.metered({
        capability: "ai.content.generate_text", estimatedUsd: VOICE_COMPARISON_RESERVE_USD,
        idempotencyKey: `reel-voice-assessment:v1:${job.id}`,
        run: () => assess(readFileSync(normalized), sara), encode: (voiceAssessment) => ({ voiceAssessment }),
        decode: (cached) => cached.voiceAssessment as VoiceAssessment,
      });
      return { artifacts: { ...artifacts, voiceAssessment: verdict.value }, cost: verdict.costUsd };
    } catch (reason) {
      console.warn("reel-voice-assessment-unavailable", { code: reason instanceof Error ? reason.message.split(":")[0] : "UNKNOWN" });
      const voiceAssessment: VoiceAssessment = { winner: "INCONCLUSIVE", note: "Il confronto automatico non è disponibile. Puoi ascoltare entrambe le tracce.", costUsd: null };
      return { artifacts: { ...artifacts, voiceAssessment }, cost: 0 };
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
  return { artifacts, cost: 0 };
}

async function runCinematicVisuals(job: RenderJob, deps: ReelDeps, context: ReelContext, capUsd: number, deadlineAt: number) {
  const provider = deps.cinematic;
  const quote = job.cinematic;
  const { script, voice } = job.artifacts;
  if (!provider || !quote) throw new ReelPipelineError("REEL_CINEMATIC_NOT_CONFIGURED", false);
  if (!script || !voice || voice.blocked) throw new ReelPipelineError("REEL_RENDER_INPUTS_MISSING", false);
  const wavespeed = quote.provider === "WAVESPEED";
  if (wavespeed && script.scenes.length !== WAVESPEED_SHOT_COUNT) throw new ReelPipelineError("REEL_SCRIPT_SCENES_INVALID", false);
  const seconds = wavespeed ? script.scenes.map((_, index) => wavespeedShot(index, quote.videoModel).length)
    : sceneDurations(script, voice.seconds, voice.tailSeconds).map(cinematicClipSeconds);
  const requests = [...(job.artifacts.clipRequests ?? [])];
  const scenes = [...(job.artifacts.scenes ?? [])];
  const quoteFor = (index: number) => wavespeed ? wavespeedShot(index, quote.videoModel).ceilingUsd : Number((seconds[index] * quote.rateUsd).toFixed(6));
  const missing = script.scenes.map((_, index) => index).filter((index) => !requests.some((request) => request.index === index));
  const canSubmitWaveSpeed = wavespeed && requests.every((request) => scenes.some((scene) => scene.index === request.index));
  const nextSubmissions = wavespeed ? (canSubmitWaveSpeed ? missing.slice(0, 1) : []) : missing;
  assertWithinJobCap(job, missing.reduce((sum, index) => sum + quoteFor(index), 0), capUsd);
  async function save(costDeltaUsd = 0) {
    const artifacts = { ...job.artifacts, scenes, clipRequests: requests };
    await deps.saveStep(job, { step: "VISUALS", stepsCompleted: job.steps_completed, artifacts, costDeltaUsd });
    job.artifacts = artifacts;
    job.cost_usd += costDeltaUsd;
  }
  for (const index of nextSubmissions) {
    if (deps.now() + 55_000 > deadlineAt) return null;
    const quotedCostUsd = quoteFor(index);
    const result = await deps.metered<(typeof requests)[number]>({
      capability: cinematicCapability(quote.provider),
      costBucket: wavespeed ? undefined : "HIGGSFIELD",
      idempotencyKey: `reel-${wavespeed ? "wavespeed" : "kling"}:v1:${job.id}:${index}${job.artifacts.clipThrottleRetryIndex === index ? ":throttle" : ""}`,
      estimatedUsd: quotedCostUsd,
      run: async () => {
        const palette = (script.direction ?? context.source.direction)?.brand.palette;
        const prompt = cinematicClipPrompt(script.scenes[index].visualBrief, script.scenes[index - 1]?.visualBrief, index === 0, script.continuity, palette, script.visualTreatment);
        const { requestId, costUsd } = await provider.submit({ index, prompt, seconds: seconds[index], quote, quotedCostUsd });
        const value = { index, requestId, costUsd, expiresAt: deps.now() + 40 * 60_000 };
        return { value, usage: [{ operation: wavespeed ? "REEL_WAVESPEED_CLIP" : "REEL_KLING_CLIP", model: wavespeed ? wavespeedShot(index, quote.videoModel).model : CINEMATIC_MODEL, inputTokens: null, outputTokens: null, costUsd,
          metadata: { cost_basis: wavespeed ? "WAVESPEED_VERIFIED_QUOTE" : "CONFIGURED_UPPER_ESTIMATE", clip_seconds: seconds[index], provider_request_id: requestId } }] };
      },
      encode: (request) => request,
      decode: (cached) => cached as (typeof requests)[number],
    });
    requests.push(result.value);
    // Recover the recorded charge if the worker stopped after committing the meter entry.
    await save(result.value.costUsd ?? quotedCostUsd);
  }
  for (const request of requests) {
    if (scenes.some((scene) => scene.index === request.index)) continue;
    if (deps.now() >= request.expiresAt) throw new ReelPipelineError("REEL_CINEMATIC_PROVIDER_TIMEOUT", false);
    if (deps.now() + 60_000 > deadlineAt) return null;
    const stored = await provider.collect(job, request.index, request.requestId);
    if (!stored) continue;
    scenes.push({ ...stored, index: request.index, kind: "VIDEO" });
    await save();
  }
  if (scenes.length !== script.scenes.length) return null;
  return { artifacts: { ...job.artifacts, scenes: scenes.sort((a, b) => a.index - b.index) }, cost: 0 };
}

export async function assertCinematicMotion(path: string, seconds: number) {
  const result = await runMediaBinary("ffmpeg", ["-hide_banner", "-v", "error", "-t", String(seconds), "-i", path, "-an",
    "-vf", "fps=2,scale=96:170,signalstats,metadata=print:key=lavfi.signalstats.YDIF:file=-", "-f", "null", "-"], { timeoutMs: 25_000 });
  const changed = [...result.stdout.matchAll(/lavfi\.signalstats\.YDIF=([\d.]+)/g)].filter((match) => Number(match[1]) > 0.6).length;
  if (result.code !== 0 || changed < 2) throw new ReelPipelineError("REEL_CINEMATIC_MOTION_MISSING", false);
}

async function runRender(job: RenderJob, deps: ReelDeps, context: ReelContext) {
  const { script, scenes, voice } = job.artifacts;
  if (!script || !voice || (!job.designMode && scenes?.length !== script.scenes.length)) throw new ReelPipelineError("REEL_RENDER_INPUTS_MISSING", false);
  const accent = script.direction?.brand.accent ?? context.brandAccent;
  const dir = mkdtempSync(join(tmpdir(), "reel-render-"));
  try {
    const tail = voice.tailSeconds ?? REEL_TAIL_SECONDS;
    const total = fixedReelDuration(job) ?? voice.seconds + tail;
    const durations = job.cinematic?.provider === "WAVESPEED"
      ? script.scenes.map((_, index) => job.cinematic?.videoModel ? total / WAVESPEED_SHOT_COUNT : total * (index === 0 ? 0.2 : 0.16))
      : sceneDurations(script, voice.seconds, tail);
    if (job.designMode) {
      let cut = 0;
      let frames = 0;
      for (const [index, duration] of durations.entries()) {
        cut += duration;
        const next = Math.round((index === durations.length - 1 ? total : cut) * REEL_FPS);
        durations[index] = (next - frames) / REEL_FPS;
        frames = next;
      }
    }
    const audioPath = join(dir, voice.contentType === "audio/wav" ? "voice.wav" : "voice.mp3");
    writeFileSync(audioPath, await deps.fetchArtifact(voice.url));
    const narrationLoudness = await measureLoudness(audioPath, REEL_NARRATION_FILTER);
    const loudnorm = narrationMixFilter(narrationLoudness);
    const pauseSeconds = await longestNarrationPause(audioPath, total, loudnorm);
    if (pauseSeconds > REEL_MAX_VOICE_PAUSE_SECONDS) {
      throw new ReelPipelineError("REEL_VOICE_PAUSE_TOO_LONG", false, narrationPauseMessage(pauseSeconds));
    }
    const renderScenes: ReelSceneInput[] = [];
    if (job.designMode) {
      for (const [index, scene] of script.scenes.entries()) {
        if (!scene.design) throw new ReelPipelineError("REEL_GRAPHIC_BRIEF_INVALID", false);
        const durationSeconds = durations[index];
        const videoPath = await renderDesignScene({ design: scene.design, seconds: durationSeconds, dir, index, accent, treatment: script.visualTreatment });
        renderScenes.push({ videoPath, durationSeconds });
      }
    }
    for (const scene of scenes ?? []) {
      const path = join(dir, `scene-${scene.index}.${scene.kind === "VIDEO" ? "mp4" : "png"}`);
      writeFileSync(path, await deps.fetchArtifact(scene.url));
      const durationSeconds = durations[scene.index];
      if (scene.kind === "VIDEO") {
        const input = await probeReel(path);
        const clipDuration = input.videoDurationSeconds ?? input.durationSeconds;
        if (!input.videoCodec || input.height < 720 || Math.abs(input.width / input.height - 9 / 16) > 0.04 || clipDuration < durationSeconds - 0.06)
          throw new ReelPipelineError("REEL_CINEMATIC_CLIP_INVALID", false);
        await assertCinematicMotion(path, durationSeconds);
        renderScenes.push({ videoPath: path, durationSeconds });
      } else {
        if (job.cinematic) throw new ReelPipelineError("REEL_CINEMATIC_CLIP_INVALID", false);
        renderScenes.push({ imagePath: path, durationSeconds });
      }
    }
    let sceneStart = 0;
    const cues = script.scenes.flatMap((scene, index) => {
      const start = sceneStart;
      const speechSeconds = Math.min(durations[index], voice.seconds - start);
      sceneStart += durations[index];
      if (speechSeconds <= 0) return [];
      return timeCaptionCues(splitCaptionCues(scene.voiceover), speechSeconds).map((cue) => ({
        ...cue, start: start + cue.start, end: start + cue.end, accentWord: scene.accentWord ?? undefined,
      }));
    });
    const captions = [];
    for (const [index, cue] of cues.entries()) {
      const pngPath = join(dir, `caption-${index}.png`);
      writeFileSync(pngPath, await renderCaptionPng(cue.text, { accentColor: accent ?? undefined, accentWord: cue.accentWord }));
      captions.push({ pngPath, start: cue.start, end: cue.end });
    }
    const motion: ReelMotionOverlay[] = [];
    if (job.cinematic) {
      let cut = 0;
      for (const [index, scene] of script.scenes.entries()) {
        const duration = durations[index];
        const start = cut;
        cut += duration;
        if (motion.length === 3 || !validMotionDirection(scene.motion)) continue;
        const at = duration * scene.motion.at;
        const frames = Math.floor(Math.min(1.05, duration - at - 0.12) * REEL_FPS);
        if (frames < 12) continue;
        const effect = await renderMotionFrames(scene.motion, accent, REEL_WIDTH, REEL_HEIGHT, frames, (frame, png) => {
          writeFileSync(join(dir, `motion-${index}-${frame}.png`), png);
        });
        motion.push({ ...effect, pngPattern: join(dir, `motion-${index}-%d.png`), start: start + at, frames });
      }
    }
    const outputPath = join(dir, "reel.mp4");
    const rendered = await renderReel({ scenes: renderScenes, captions, motion, audioPath, outputPath, loudnorm });
    const probe = await probeReel(outputPath);
    const finalLoudness = await measureLoudness(outputPath);
    const first = renderScenes[0];
    const coverPath = "videoPath" in first ? join(dir, "cover.png") : first.imagePath;
    if ("videoPath" in first) await extractFrame(first.videoPath, job.designMode ? first.durationSeconds * .72 : 0.6, coverPath);
    let coverBytes = readFileSync(coverPath);
    if (!job.designMode && script.coverText.trim()) {
      try {
        const coverGraphic = await composeDeterministicTypography({ backgroundPngBase64: coverBytes.toString("base64"), width: 1080, height: 1920,
          brand: context.source.profileName, headline: script.coverText, style: { layout: "BOTTOM_GRADIENT", accentColor: accent ?? undefined } });
        coverBytes = Buffer.from(coverGraphic.base64, "base64");
      } catch (error) {
        if (!(error instanceof TypographyPreflightError)) throw error;
        // A cover with unusable typography should never mask or block an otherwise valid cut.
      }
    }
    const video = await deps.store(job, "reel.mp4", readFileSync(outputPath), "video/mp4");
    const cover = await deps.store(job, "cover.png", coverBytes, "image/png");
    return {
      artifacts: {
        ...job.artifacts,
        video: {
          ...video, probe, renderMs: rendered.durationMs, narrationPauseSeconds: pauseSeconds,
          loudness: { integratedLufs: finalLoudness.integratedLufs, truePeakDb: finalLoudness.truePeakDb, lra: finalLoudness.lra },
          narrationLoudness: { integratedLufs: narrationLoudness.integratedLufs, truePeakDb: narrationLoudness.truePeakDb },
        },
        cover,
      },
      cost: 0,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Final gate: technical spec, duration policy and audio loudness/clipping. */
export function reelQaErrors(artifacts: ReelArtifacts, policy: ReelDurationPolicy, fixedDurationSeconds?: number) {
  const video = artifacts.video;
  if (!video) return ["REEL_VIDEO_MISSING"];
  const expected = fixedDurationSeconds ?? (artifacts.voice ? artifacts.voice.seconds + (artifacts.voice.tailSeconds ?? REEL_TAIL_SECONDS) : undefined);
  const errors = [...reelTechnicalQa(video.probe, expected).errors];
  if (reelOutputDurationOutOfRange(video.probe.videoDurationSeconds ?? video.probe.durationSeconds, policy)) errors.push("REEL_DURATION_OUT_OF_POLICY");
  if (fixedDurationSeconds) {
    const videoDuration = video.probe.videoDurationSeconds ?? video.probe.durationSeconds;
    if ([videoDuration, video.probe.durationSeconds].some((duration) => Math.abs(duration - fixedDurationSeconds) > 0.5 / REEL_FPS))
      errors.push("REEL_DURATION_NOT_FIXED");
  }
  if (video.narrationPauseSeconds === undefined) errors.push("REEL_VOICE_PAUSE_NOT_MEASURED");
  else if (video.narrationPauseSeconds > REEL_MAX_VOICE_PAUSE_SECONDS) errors.push("REEL_VOICE_PAUSE_TOO_LONG");
  if (video.loudness) errors.push(...loudnessQa(video.loudness));
  else errors.push("REEL_LOUDNESS_NOT_MEASURED");
  return [...new Set(errors)];
}

async function repairReelLoudness(job: RenderJob, deps: ReelDeps, video: NonNullable<ReelArtifacts["video"]>, gain: number) {
  const dir = mkdtempSync(join(tmpdir(), "reel-audio-level-"));
  try {
    const source = join(dir, "rendered.mp4");
    const output = join(dir, "normalized.mp4");
    writeFileSync(source, await deps.fetchArtifact(video.url));
    const result = await runMediaBinary("ffmpeg", ["-y", "-loglevel", "error", "-i", source, "-map", "0:v:0", "-map", "0:a:0",
      "-c:v", "copy", "-af", `volume=${gain}dB`, "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-movflags", "+faststart", output], { timeoutMs: 65_000 });
    if (result.code !== 0) throw new ReelPipelineError("REEL_AUDIO_LEVEL_REPAIR_FAILED", false);
    const [probe, loudness] = await Promise.all([probeReel(output), measureLoudness(output)]);
    const corrected = { ...job.artifacts, video: { ...video, probe, loudness } };
    if (reelQaErrors(corrected, jobDurationPolicy(job), fixedReelDuration(job)).length) return null;
    const stored = await deps.store(job, "reel-audio-level.mp4", readFileSync(output), "video/mp4");
    return { ...corrected, video: { ...corrected.video, ...stored } };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

async function runQa(job: RenderJob, deps: ReelDeps) {
  let artifacts = job.artifacts;
  const video = artifacts.video;
  if (!video) throw new ReelPipelineError("REEL_VIDEO_MISSING", false);
  let errors = reelQaErrors(artifacts, jobDurationPolicy(job), fixedReelDuration(job));
  if (errors.length === 1 && errors[0] === "REEL_LOUDNESS_OUT_OF_RANGE" && video.loudness) {
    const gain = reelLoudnessRepairGain(video.loudness);
    const corrected = gain === null ? null : await repairReelLoudness(job, deps, video, gain);
    if (corrected) {
      artifacts = corrected;
      errors = [];
    }
  }
  if (errors.length) throw new ReelPipelineError("REEL_TECHNICAL_QA_FAILED", false, errors.join(","));
  return { artifacts: { ...artifacts, qa: { technical: "PASS" as const, errors } }, cost: 0 };
}

export type AdvanceResult =
  | { state: "READY_FOR_REVIEW"; outputVariantId: string; videoAssetId: string }
  | { state: "RUNNING"; step: ReelStep; reason: "DEADLINE" | "WAITING_FOR_CLIPS" };

/** Runs steps until done or until the deadline would be exceeded by the next heavy step. */
export async function advanceRenderJob(job: RenderJob, deps: ReelDeps, options: { deadlineAt: number; reserveMs?: Partial<Record<ReelStep, number>>; maxCostUsd?: number }): Promise<AdvanceResult> {
  const capUsd = job.designNarrator === "CORAL" ? DESIGN_CORAL_TRIAL_CAP_USD : job.voiceTrial ? DESIGN_VOICE_TRIAL_CAP_USD : job.designNarrator === "ITALIAN" ? DESIGN_ITALIAN_REEL_CAP_USD : job.designMode ? DESIGN_REEL_CAP_USD : job.cinematic?.capUsd ?? options.maxCostUsd ?? DEFAULT_REEL_JOB_MAX_COST_USD;
  const reserve: Record<ReelStep, number> = { SCRIPT: 60_000, VOICE: 45_000, VISUALS: job.designMode === "COMPARE" ? 220_000 : 90_000,
    AVATAR: 0, RENDER: job.designMode ? 275_000 : 150_000, QA: 10_000, DONE: 0, ...(options.reserveMs ?? {}) };
  if (job.kind === "REEL_FACELESS" && !job.dry_run && !job.cinematic && !job.designMode)
    throw new ReelPipelineError("REEL_CINEMATIC_MOTION_REQUIRED", false);
  if (job.step === "AVATAR") throw new ReelPipelineError("FACELESS_JOB_STEP_INVALID", false);
  if (job.cinematic && !deps.cinematic && ["SCRIPT", "VOICE", "VISUALS"].includes(job.step))
    throw new ReelPipelineError("REEL_CINEMATIC_NOT_CONFIGURED", false);
  if (job.kind === "REEL_FACELESS" && !job.dry_run && job.artifacts.voice && !job.artifacts.voice.blocked && !isSupportedReelVoice(job.artifacts.voice, Boolean(job.designMode)))
    throw new ReelPipelineError("REEL_SARA_REQUIRED", false);
  const context = await deps.loadContext(job);
  while (job.step !== "DONE") {
    const loudness = job.step === "QA" ? job.artifacts.video?.loudness : undefined;
    const budget = loudness && loudnessQa(loudness).includes("REEL_LOUDNESS_OUT_OF_RANGE") ? Math.max(reserve[job.step], 90_000) : reserve[job.step];
    if (deps.now() + budget > options.deadlineAt) return { state: "RUNNING", step: job.step, reason: "DEADLINE" };
    const step = job.step;
    const outcome = step === "SCRIPT" ? await runScript(job, deps, context, capUsd)
      : step === "VOICE" ? await runVoice(job, deps, context, capUsd)
      : step === "VISUALS" ? job.designMode ? await prepareReelDesign(job, deps, capUsd) : job.cinematic
        ? await runCinematicVisuals(job, deps, context, capUsd, options.deadlineAt)
        : await runVisuals(job, deps, context, capUsd)
      : step === "RENDER" ? await runRender(job, deps, context)
      : await runQa(job, deps);
    if (!outcome) return { state: "RUNNING", step, reason: "WAITING_FOR_CLIPS" };
    const following = nextStep(step);
    const stepsCompleted = Math.min(job.steps_completed + 1, job.steps_total);
    await deps.saveStep(job, { step: following, stepsCompleted, artifacts: outcome.artifacts, costDeltaUsd: outcome.cost });
    job.step = following;
    job.steps_completed = stepsCompleted;
    job.artifacts = outcome.artifacts;
    job.cost_usd += outcome.cost;
  }
  const output = await deps.finalize(job, context, job.artifacts);
  return { state: "READY_FOR_REVIEW", ...output };
}
