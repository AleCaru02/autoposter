import { parseHiggsfieldCredentials } from "../higgsfield.js";
import { normalizeDurationPolicy, scriptTargets, type ReelDurationPolicy } from "./reel-duration.js";

export const CINEMATIC_MODEL = "kling-video/v4.0/text-to-video";
const EDITORIAL_RESERVE_USD = 0.21; // One script rewrite and narration.
export type CinematicQuote = { rateUsd: number; capUsd: number };

export function cinematicConfig(env: Record<string, string | undefined>) {
  const rateUsd = Number(env.REEL_KLING_1080P_MAX_USD_PER_SECOND);
  const maxUsd = Number(env.REEL_CINEMATIC_MAX_COST_USD);
  const hosts = (env.REEL_KLING_MEDIA_HOSTS ?? "").split(",").map((host) => host.trim().toLowerCase()).filter(Boolean);
  if (env.HF_VIDEO_ENABLED !== "true" || !parseHiggsfieldCredentials(env.HF_CREDENTIALS) || !hosts.length
      || hosts.some((host) => !/^(?:[a-z0-9-]+\.)+[a-z][a-z0-9-]+$/.test(host))
      || !(rateUsd > 0) || !Number.isFinite(rateUsd) || !(maxUsd > 0) || !Number.isFinite(maxUsd)) return null;
  return { rateUsd, maxUsd, hosts };
}

export function cinematicMaxUsd(policy: ReelDurationPolicy, rateUsd: number) {
  return Math.ceil((cinematicVisualReserveUsd(policy.maxSeconds, scriptTargets(policy).maxScenes, rateUsd) + EDITORIAL_RESERVE_USD) * 100) / 100;
}

export function cinematicVisualReserveUsd(maxSeconds: number, scenes: number, rateUsd: number) {
  // Each shot can round up to the provider's 3-second minimum; keep a second for frame rounding.
  return (maxSeconds + 2 * scenes + 1) * rateUsd;
}

export function readCinematicQuote(value: unknown): CinematicQuote | undefined {
  if (!value || typeof value !== "object") return undefined;
  const { rateUsd, capUsd } = value as Partial<CinematicQuote>;
  if (typeof rateUsd !== "number" || !Number.isFinite(rateUsd) || rateUsd <= 0
      || typeof capUsd !== "number" || !Number.isFinite(capUsd) || capUsd <= 0) return undefined;
  return { rateUsd, capUsd };
}

export function authorizeCinematicQuote(config: ReturnType<typeof cinematicConfig>, duration: unknown, approvedCap: unknown) {
  if (!config) throw new Error("REEL_CINEMATIC_NOT_CONFIGURED");
  const policy = normalizeDurationPolicy(duration, "CONTENT");
  if (!policy || policy.maxSeconds > 60) throw new Error("REEL_DURATION_INVALID");
  const capUsd = cinematicMaxUsd(policy, config.rateUsd);
  if (capUsd > config.maxUsd || typeof approvedCap !== "number" || approvedCap < capUsd || approvedCap > config.maxUsd)
    throw new Error("REEL_CINEMATIC_BUDGET_NOT_APPROVED");
  return { rateUsd: config.rateUsd, capUsd };
}

export function cinematicClipSeconds(seconds: number) {
  const rounded = Math.max(3, Math.ceil(seconds + 0.12));
  if (!Number.isFinite(rounded) || rounded > 30) throw new Error("REEL_CINEMATIC_SHOT_TOO_LONG");
  return rounded;
}

export function cinematicClipPrompt(brief: string, previousBrief: string | undefined, first: boolean) {
  return [
    "Live-action editorial B-roll, vertical 9:16. Natural physical motion and believable lighting. Keep the principal action inside the central frame.",
    first ? "Start on a visible action in the first frame; open on a tactile detail or an arresting reveal." : "Start in motion; end on a clear shape or direction that can cut into the next shot.",
    "One continuous shot. Show subject movement, depth and parallax. Use a motivated camera move, realistic motion blur and restrained color. No slideshow, text, watermark, recognisable faces or logos.",
    previousBrief ? `Continuity reference only: ${previousBrief.slice(0, 360)}. Retain the relevant lighting and materials, change the shot scale or viewpoint.` : "",
    `Shot to generate: ${brief.slice(0, 950)}`,
  ].filter(Boolean).join("\n");
}
