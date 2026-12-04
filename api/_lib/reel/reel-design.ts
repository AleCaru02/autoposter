import { Easing, interpolate } from "remotion";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-wasm";
import { prepareDeterministicRenderer } from "../deterministic-text-compositor.js";
import { woffToSfnt } from "../woff-to-sfnt.js";
import { runMediaBinary } from "./media-binaries.js";

export const DESIGN_REEL_CAP_USD = 0.21;
export const DESIGN_ITALIAN_REEL_CAP_USD = 0.29;
export const DESIGN_VOICE_TRIAL_CAP_USD = 0.12;
export const DESIGN_CORAL_TRIAL_CAP_USD = 0.16;
export type DesignNarrator = "SPEECH" | "REALTIME" | "SARA" | "ITALIAN" | "CORAL";
export const DEFAULT_DESIGN_NARRATOR: DesignNarrator = "SARA";
export const SARA_CLOUD_MODEL = "kokoro-82m-v1.0";
export const SARA_CLOUD_VOICE = "if_sara";
export const DESIGN_REEL_DURATION = { minSeconds: 30, maxSeconds: 30, source: "CONTENT" } as const;
export const DESIGN_ITALIAN_DURATION = { minSeconds: 30, maxSeconds: 40, source: "CONTENT" } as const;
export const DESIGN_ICONS = ["KEY", "DOOR", "BOX", "SCREEN", "NUMBER", "CHECK", "SOUND", "PATH", "CHART", "NOTE", "HOME"] as const;
type Icon = typeof DESIGN_ICONS[number];
export type ReelDesign = { title: string; tiles: Array<{ label: string; icon: Icon }> };

export function validReelDesign(design?: ReelDesign) {
  return Boolean(design && typeof design.title === "string" && design.title.trim().length > 2 && design.title.length <= 42
    && Array.isArray(design.tiles) && design.tiles.length >= 1 && design.tiles.length <= 3
    && design.tiles.every((tile) => tile && DESIGN_ICONS.includes(tile.icon) && typeof tile.label === "string" && tile.label.trim().length > 0 && tile.label.length <= 24));
}

const ink = "#19213b";
const require = createRequire(import.meta.url);
let font: Promise<Uint8Array> | undefined;
const escape = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const paths: Record<Icon, string> = {
  KEY: "M-57 0a28 28 0 1 1 56 0 28 28 0 0 1-56 0zm27 0h0m29 0h57v17H42v-9H30v10H17",
  DOOR: "M-35 45V-48h76v93m-76 0 61 14v-95l-61-12m43 52h1m-45 41h84",
  BOX: "M-54-24h108v69H-54zm0 0 28-23h62l18 23M-14 3h28",
  SCREEN: "M-57-40h114v72H-57zm46 72v17m22-17v17m-40 0h58",
  NUMBER: "M-54-37h108v74H-54zm32 12L-33 25m33-50L-11 25M-42-9h54m-58 18H9m20-29h10m-13 39h14",
  CHECK: "M-49 0a49 49 0 1 1 98 0 49 49 0 0 1-98 0zm24 1 18 18 32-35",
  SOUND: "M-58-15h20l28-28v86l-28-28h-20zm67 2q20 13 0 26m17-35q34 22 0 44",
  PATH: "M-55 28h36q13 0 13-13v-32q0-13 13-13h46m-19-15 19 15-19 15",
  CHART: "M-52-43v89H56m-89-17 26-28 23 10 36-42m-23 0h23v21",
  NOTE: "M-44-52h58l30 29v75h-88zm58 0v30h30m-66 16h45m-45 20h45m-45 20h28",
  HOME: "M-57-7 0-52 57-7M-45-14v63h90v-63m-58 63V9h26v40",
};

function titleLines(label: string) {
  const lines = [""];
  for (const word of label.split(/\s+/)) {
    const index = lines.length - 1;
    if (lines[index].length && (lines[index] + " " + word).length > 21) lines.push(word);
    else lines[index] = (lines[index] + " " + word).trim();
  }
  return lines;
}

function motionSymbol(icon: Icon, action: number) {
  const path = (d: string) => `<path d="${d}" fill="none" stroke="#fff" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>`;
  if (icon === "DOOR") return path("M-48 54V-53h93v107h-93")
    + path(`M-48 -53l${93-37*action} ${-25*action}v107L-48 54zm${66-27*action} 58h2`);
  if (icon === "BOX") return path("M-54-17h108v64H-54zm40 26h28")
    + path(`M-54-17l18 ${-13-34*action}h90l-18 ${13+34*action}`);
  if (icon === "SOUND" && action > .55) return path("M-58-15h20l28-28v86l-28-28h-20zm79 1 32 30m0-30-32 30");
  return path(paths[icon]);
}

export function designFrameSvg(design: ReelDesign, progress: number, accent?: string | null, treatment?: string) {
  if (!validReelDesign(design)) throw new Error("REEL_DESIGN_INVALID");
  const color = /^#[\da-f]{6}$/i.test(accent ?? "") ? accent : "#756ac0";
  const ease = (start: number, end: number) => interpolate(progress, [start, end], [0, 1],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: Easing.bezier(.22,.7,.27,1) });
  const title = titleLines(design.title);
  const interfaceStyle = treatment === "INTERFACE";
  const background = treatment === "DIAGRAM" ? "#eef2fb" : "#f7f8ff";
  const tileWidth = design.tiles.length === 1 ? 570 : 232;
  const gap = 30;
  const tiles = design.tiles.map(({ icon, label }, i) => {
    const p = ease(.035 + .16 * i, .25 + .16 * i);
    const x = (840 - design.tiles.length * tileWidth - (design.tiles.length - 1) * gap) / 2 + i * (tileWidth + gap);
    const w = Math.min(42, Math.floor((tileWidth - 25) * 1.74 / Math.max(label.length, 1)));
    const ring = ease(.25 + .14 * i, .52 + .14 * i);
    const turn = icon === "KEY" ? 22 * ring : 0;
    return `<g transform="translate(${x} ${190 + (1 - p) * 32})" opacity="${p}">
      <rect width="${tileWidth}" height="344" rx="35" fill="#303c61" stroke="#7383a7" stroke-width="2"/>
      <circle cx="${tileWidth / 2}" cy="140" r="${75 + 18 * ring}" fill="${color}" opacity=".66"/>
      <g transform="translate(${tileWidth / 2} 140) rotate(${turn}) scale(${design.tiles.length === 1 ? 1.38 : 1})">
        ${motionSymbol(icon, ring)}
      </g>
      <text x="${tileWidth / 2}" y="294" text-anchor="middle" fill="#fff" font-size="${w}">${escape(label)}</text>
    </g>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1920">
    <rect width="1080" height="1920" fill="${background}"/>
    <circle cx="1018" cy="90" r="290" fill="${color}" opacity=".1"/>
    <g font-family="Inter" font-weight="700">
      ${title.map((line, i) => `<text x="112" y="${335 + 93*i}" font-size="${Math.min(83,Math.floor(1530 / line.length))}" fill="${ink}">${escape(line)}</text>`).join("")}
      <g transform="translate(112 510)">
        <rect x="7" y="12" width="840" height="680" rx="52" fill="${color}" opacity=".18"/>
        <rect width="840" height="680" rx="52" fill="${ink}"/>
        ${interfaceStyle ? '<path d="M37 98H803" stroke="#46516f" stroke-width="2"/><circle cx="57" cy="52" r="7" fill="#b4a9ff"/><circle cx="83" cy="52" r="7" fill="#8694bc"/>' : ""}
        <rect x="72" y="598" width="696" height="8" rx="4" fill="#415171"/>
        <rect x="72" y="598" width="${Math.max(1,696*progress)}" height="8" rx="4" fill="${color}"/>
        ${tiles}
      </g>
    </g>
  </svg>`;
}

export async function renderDesignScene(input: { design: ReelDesign; seconds: number; dir: string; index: number; accent?: string | null; treatment?: string }) {
  await prepareDeterministicRenderer();
  font ??= woffToSfnt(readFileSync(require.resolve("@fontsource/inter/files/inter-latin-700-normal.woff")));
  const fontBuffers = [await font];
  const frames = Math.round(input.seconds * 30);
  const frameDir = mkdtempSync(join(input.dir, `design-${input.index}-`));
  const file = join(input.dir, `design-${input.index}.mp4`);
  try {
    for (let frame = 0; frame < frames; frame++) {
      const svg = designFrameSvg(input.design, frame / Math.max(1, frames - 1), input.accent, input.treatment);
      const renderer = new Resvg(svg, { font: { fontBuffers, defaultFontFamily: "Inter", loadSystemFonts: false } });
      try {
        const image = renderer.render();
        try { writeFileSync(join(frameDir, `${frame}.png`), image.asPng()); }
        finally { image.free(); }
      } finally { renderer.free(); }
    }
    const render = await runMediaBinary("ffmpeg", ["-y", "-loglevel", "error", "-framerate", "30", "-i", join(frameDir, "%d.png"),
      "-c:v", "libx264", "-threads", "2", "-preset", "ultrafast", "-crf", "19", "-pix_fmt", "yuv420p", file], { timeoutMs: 65_000 });
    if (render.code !== 0) throw new Error("REEL_DESIGN_RENDER_FAILED");
    return file;
  } finally {
    rmSync(frameDir, { recursive: true, force: true });
  }
}
