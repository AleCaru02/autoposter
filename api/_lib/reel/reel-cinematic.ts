import { parseHiggsfieldCredentials } from "../higgsfield.js";
import { REEL_VISUAL_DIRECTION, validVisualTreatment, type ReelVisualTreatment } from "./reel-art-direction.js";
import { normalizeDurationPolicy, scriptTargets, type ReelDurationPolicy } from "./reel-duration.js";
import { wavespeedVisualCapUsd, WAVESPEED_BRAND_MODEL, WAVESPEED_SHOT_COUNT } from "./wavespeed-video.js";

export const CINEMATIC_MODEL = "kling-video/v4.0/text-to-video";
export const WAVESPEED_REEL_SECONDS = 30;
export const WAVESPEED_VOICE_POLICY = { minSeconds: WAVESPEED_REEL_SECONDS, maxSeconds: WAVESPEED_REEL_SECONDS, source: "CONTENT" } as const;
const EDITORIAL_RESERVE_USD = 0.21; // One script rewrite and narration.
export type CinematicQuote = { rateUsd: number; capUsd: number; provider?: "WAVESPEED"; fixedDurationSeconds?: typeof WAVESPEED_REEL_SECONDS; videoModel?: typeof WAVESPEED_BRAND_MODEL };

export function cinematicConfig(env: Record<string, string | undefined>, provider?: "KLING" | "WAVESPEED") {
  if (provider === "WAVESPEED" || (!provider && env.REEL_CINEMATIC_PROVIDER === "WAVESPEED")) {
    if (!env.WAVESPEED_API_KEY?.trim()) return null;
    // Keep accepting reservations created with the earlier two-model recipe.
    return { rateUsd: 0.02, maxUsd: wavespeedVisualCapUsd() + EDITORIAL_RESERVE_USD, hosts: ["cdn.wavespeed.ai", "static.wavespeed.ai", "d2h7xmz5gqybh9.cloudfront.net"], provider: "WAVESPEED" as const };
  }
  const rateUsd = Number(env.REEL_KLING_1080P_MAX_USD_PER_SECOND);
  const maxUsd = Number(env.REEL_CINEMATIC_MAX_COST_USD);
  const hosts = (env.REEL_KLING_MEDIA_HOSTS ?? "").split(",").map((host) => host.trim().toLowerCase()).filter(Boolean);
  if (env.HF_VIDEO_ENABLED !== "true" || !parseHiggsfieldCredentials(env.HF_CREDENTIALS) || !hosts.length
      || hosts.some((host) => !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/.test(host))
      || !(rateUsd > 0) || !Number.isFinite(rateUsd) || !(maxUsd > 0) || !Number.isFinite(maxUsd)) return null;
  return { rateUsd, maxUsd, hosts };
}

export function cinematicMaxUsd(policy: ReelDurationPolicy, rateUsd: number, provider?: CinematicQuote["provider"]) {
  const visual = provider === "WAVESPEED" ? wavespeedVisualCapUsd(WAVESPEED_BRAND_MODEL) : cinematicVisualReserveUsd(policy.maxSeconds, scriptTargets(policy).maxScenes, rateUsd);
  return Math.ceil((visual + EDITORIAL_RESERVE_USD - 1e-9) * 100) / 100;
}

export function cinematicVisualReserveUsd(maxSeconds: number, scenes: number, rateUsd: number) {
  // Each shot can round up to the provider's 3-second minimum; keep a second for frame rounding.
  return (maxSeconds + 2 * scenes + 1) * rateUsd;
}

export function readCinematicQuote(value: unknown): CinematicQuote | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { rateUsd, capUsd, provider, fixedDurationSeconds, videoModel } = value as Partial<CinematicQuote>;
  if (typeof rateUsd !== "number" || !Number.isFinite(rateUsd) || rateUsd <= 0
      || typeof capUsd !== "number" || !Number.isFinite(capUsd) || capUsd <= 0) return undefined;
  return { rateUsd, capUsd, ...(provider === "WAVESPEED" ? {
    provider, ...(fixedDurationSeconds === WAVESPEED_REEL_SECONDS ? { fixedDurationSeconds } : {}),
    ...(videoModel === WAVESPEED_BRAND_MODEL ? { videoModel } : {}),
  } : {}) };
}

export function authorizeCinematicQuote(config: ReturnType<typeof cinematicConfig>, duration: unknown, approvedCap: unknown): CinematicQuote {
  if (!config) throw new Error("REEL_CINEMATIC_NOT_CONFIGURED");
  const policy = normalizeDurationPolicy(duration, "CONTENT");
  const provider = "provider" in config ? config.provider : undefined;
  if (!policy || (provider === "WAVESPEED" ? policy.minSeconds !== WAVESPEED_REEL_SECONDS || policy.maxSeconds !== WAVESPEED_REEL_SECONDS : policy.maxSeconds > 60)) throw new Error("REEL_DURATION_INVALID");
  const capUsd = cinematicMaxUsd(policy, config.rateUsd, provider);
  if (capUsd > config.maxUsd + 1e-9 || typeof approvedCap !== "number" || approvedCap < capUsd || approvedCap > config.maxUsd + 1e-9)
    throw new Error("REEL_CINEMATIC_BUDGET_NOT_APPROVED");
  return { rateUsd: config.rateUsd, capUsd, ...(provider ? { provider, fixedDurationSeconds: WAVESPEED_REEL_SECONDS, videoModel: WAVESPEED_BRAND_MODEL } : {}) };
}

export function cinematicShotCount(policy: ReelDurationPolicy, provider?: CinematicQuote["provider"]) {
  return provider === "WAVESPEED" ? WAVESPEED_SHOT_COUNT : scriptTargets(policy).maxScenes;
}

export function cinematicCapability(provider?: CinematicQuote["provider"]) {
  return provider === "WAVESPEED" ? "video.reel.clip.generate" : "visual.higgsfield.api";
}

export function cinematicClipSeconds(seconds: number) {
  const rounded = Math.max(3, Math.ceil(seconds + 0.12));
  if (!Number.isFinite(rounded) || rounded > 30) throw new Error("REEL_CINEMATIC_SHOT_TOO_LONG");
  return rounded;
}

export function cinematicClipPrompt(brief: string, previousBrief: string | undefined, first: boolean, continuity?: string, palette: readonly string[] = [], treatment?: ReelVisualTreatment) {
  const sharedLook = continuity?.trim().slice(0, 320);
  return [
    "Vertical 9:16. Keep the principal action inside the central frame.",
    validVisualTreatment(treatment) ? REEL_VISUAL_DIRECTION[treatment].video : "Live-action editorial B-roll. Natural physical motion and believable lighting.",
    sharedLook ? `Shared visual continuity across all shots: ${sharedLook}` : "",
    palette.length ? `Use these brand colors as suitable scenic accents or wardrobe details: ${palette.join(", ")}. Keep materials and lighting believable.` : "",
    first ? "Start the visible action in the opening beat. Make the subject and the question or contrast immediately clear." : "Start in motion; end on a clear shape or direction that can cut into the next shot.",
    "Show the action and its consequence on distinct beats, with enough time to see the result. Animate the element itself changing position or state. Keep the interaction point unobstructed and reserve the lower third for the editor. No slideshow, on-screen text, watermark, recognisable faces or logos.",
    !treatment || treatment === "CARTOON" ? "Keep any hands, garments and props consistent. When a tool appears, show the complete object; hold the handle and orient the working end toward the contact point. Keep silhouettes clean before, during and after contact." : "",
    previousBrief ? `Previous shot for matching only: ${previousBrief.slice(0, 360)}. Continue from its final physical state. Match recurring objects, lighting and materials from a new viewpoint.` : "",
    `Shot to generate: ${brief.slice(0, 950)}`,
  ].filter(Boolean).join("\n");
}
