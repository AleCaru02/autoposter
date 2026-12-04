import { Resvg } from "@resvg/resvg-wasm";
import { prepareDeterministicRenderer } from "../deterministic-text-compositor.js";

export const REEL_MOTION_KINDS = ["TOUCH", "LINK", "COMPARE", "CONFIRM"] as const;
export type ReelMotionDirection = {
  kind: (typeof REEL_MOTION_KINDS)[number];
  at: number;
  x: number;
  y: number;
  targetX: number;
  targetY: number;
};
export type ReelMotionOverlay = { pngPattern: string; start: number; frames: number; x: number; y: number };

export function validMotionDirection(value: unknown): value is ReelMotionDirection {
  if (!value || typeof value !== "object") return false;
  const { kind, at, x, y, targetX, targetY } = value as ReelMotionDirection;
  const inRange = (coordinate: number, min: number, max: number) => Number.isFinite(coordinate) && coordinate >= min && coordinate <= max;
  return REEL_MOTION_KINDS.includes(kind) && inRange(at, 0.15, 0.75)
    && [x, targetX].every((coordinate) => inRange(coordinate, 0.2, 0.8))
    && [y, targetY].every((coordinate) => inRange(coordinate, 0.2, 0.57))
    && (kind !== "LINK" || Math.hypot(x - targetX, y - targetY) >= 0.12)
    && (kind !== "COMPARE" || (Math.abs(x - targetX) >= 0.24 && Math.abs(y - targetY) <= 0.07));
}

export function createMotionArtwork(direction: ReelMotionDirection, frameWidth: number, frameHeight: number, accent?: string | null) {
  if (!validMotionDirection(direction)) throw new Error("REEL_MOTION_DIRECTION_INVALID");
  const { kind } = direction;
  const color = /^#[\da-f]{6}$/i.test(accent ?? "") ? accent : "#8cebc8";
  const start = { x: direction.x * frameWidth, y: direction.y * frameHeight };
  const end = kind === "LINK" || kind === "COMPARE"
    ? { x: direction.targetX * frameWidth, y: direction.targetY * frameHeight }
    : start;
  const unit = frameWidth / 1080;
  const padding = Math.ceil(82 * unit);
  const x = Math.floor(Math.min(start.x, end.x)) - padding;
  const y = Math.floor(Math.min(start.y, end.y)) - padding;
  const width = Math.ceil(Math.max(start.x, end.x)) - x + padding;
  const height = Math.ceil(Math.max(start.y, end.y)) - y + padding;
  const sx = (start.x - x) / unit;
  const sy = (start.y - y) / unit;
  const ex = (end.x - x) / unit;
  const ey = (end.y - y) / unit;

  function svg(progress: number) {
    const phase = Math.max(0, Math.min(1, progress));
    const move = 1 - (1 - Math.min(phase * 2.2, 1)) ** 3;
    const opacity = Math.min(phase * 16, 1, (1 - phase) * 5);
    const ring = `M${sx} ${sy - 35}a35 35 0 1 1 0 70a35 35 0 1 1 0 -70`;
    const mark = `M${sx - 15} ${sy + 1}l10 11 22 -24`;
    const bendX = sx + (ex - sx) * 0.62;
    const link = `M${sx} ${sy}L${bendX} ${sy}L${ex} ${ey}`;
    const path = (d: string, length: number, draw: number) => `<path d="${d}" stroke-dasharray="${length * draw} ${length}"/>`;
    const dot = (cx: number, cy: number, r: number) => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="currentColor"/>`;
    let shape: string;
    if (kind === "TOUCH") {
      shape = dot(sx, sy, 5 + 6 * (1 - move)) +
        `<circle cx="${sx}" cy="${sy}" r="${16 + 54 * move}" opacity="${1 - move * 0.63}"/>` +
        `<circle cx="${sx}" cy="${sy}" r="${12 + 35 * move}" opacity="0.72"/>`;
    } else if (kind === "LINK") {
      const length = Math.abs(bendX - sx) + Math.hypot(ex - bendX, ey - sy);
      shape = dot(sx, sy, 8) + path(link, length, move) + (move > 0.94 ? dot(ex, ey, 7) : "");
    } else if (kind === "COMPARE") {
      const size = 34 + 14 * move;
      const bracket = (cx: number, cy: number) => `M${cx - size} ${cy - 12}v${-size + 12}h24
        M${cx + size - 24} ${cy - size}h24v24
        M${cx + size} ${cy + size - 24}v24h-24
        M${cx - size + 24} ${cy + size}h-24v-24`;
      const center = (sx + ex) / 2;
      const top = (sy + ey) / 2 - 46;
      shape = path(bracket(sx, sy), 48, move)
        + path(bracket(ex, ey), 48, Math.max(0, (move - 0.18) / 0.82))
        + path(`M${center} ${top}v92`, 92, move);
    } else {
      shape = path(ring, 2 * Math.PI * 35, move) + path(mark, 48, Math.max(0, (move - 0.24) / 0.76));
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width / unit} ${height / unit}">
      <g fill="none" stroke-linecap="round" stroke-linejoin="round" opacity="${opacity}">
        <g color="#0b1821" stroke="#0b1821" stroke-width="12" opacity="0.7">${shape}</g>
        <g color="${color}" stroke="${color}" stroke-width="5">${shape}</g>
        <g color="#ffffff" stroke="#ffffff" stroke-width="1.5" opacity="0.78">${shape}</g>
      </g></svg>`;
  }
  return { x, y, width, height, svg };
}

export async function renderMotionFrames(direction: ReelMotionDirection, accent: string | null, frameWidth: number, frameHeight: number, frames: number, save: (index: number, bytes: Uint8Array) => void) {
  await prepareDeterministicRenderer();
  const artwork = createMotionArtwork(direction, frameWidth, frameHeight, accent);
  for (let frame = 0; frame < frames; frame += 1) {
    save(frame, new Resvg(artwork.svg((frame + 1) / frames)).render().asPng());
  }
  return { x: artwork.x, y: artwork.y };
}
