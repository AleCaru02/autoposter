import { spawn } from "node:child_process";
import { once } from "node:events";
import { Resvg } from "@resvg/resvg-wasm";
import { prepareDeterministicRenderer } from "../api/_lib/deterministic-text-compositor.js";
import { resolveMediaBinary } from "../api/_lib/reel/media-binaries.js";
import { REEL_FPS } from "../api/_lib/reel/reel-render.js";

type Graphic = "route" | "photo" | "message" | "key" | "check";
const ivory = "#f4eedc";
const ink = "#161f1e";
const S = (value: number) => value.toFixed(2);
const ease = (value: number) => {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
};

function matchingGraphic(text: string): Graphic | undefined {
  const brief = text.toLowerCase();
  if (/foto|camera|snapshot|inquadr.*portone/.test(brief)) return "photo";
  if (/chiav|serratur|sblocca|lock|key\b/.test(brief)) return "key";
  if (/percors|strada|civico|mappa|street|wayfinding/.test(brief)) return "route";
  if (/checklist|rileggi|controll|verific|spunta/.test(brief)) return "check";
  if (/messagg|telefono|invia|smartphone|notification/.test(brief)) return "message";
}

function box(x: number, y: number, w: number, h: number, color: string, r = 18) {
  return '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="' + r + '" fill="' + color + '"/>';
}

function house(open: number, accent: string) {
  return '<path d="M142 320 283 196 424 320Z" fill="' + accent + '"/>' +
    box(165, 311, 236, 195, ivory, 12) + box(182, 328, 200, 156, "#cfddc5", 8) +
    box(202, 355, 47, 42, ink, 5) + box(322, 355, 41, 42, ink, 5) +
    box(259, 365, 58, 140, "#415f52", 4) + box(264, 369, 51, 135, accent, 4) +
    '<path d="M264 371 H' + S(311 - 32 * open) + ' L' + S(311 - 32 * open) +
    ' 499 H264Z" fill="' + ink + '"/><circle cx="' + S(301 - 30 * open) + '" cy="438" r="3" fill="' + ivory + '"/>';
}

function check(cx: number, cy: number, accent: string, progress: number) {
  const scale = 0.6 + 0.4 * progress;
  return '<g opacity="' + S(progress) + '" transform="translate(' + cx + ' ' + cy + ') scale(' + S(scale) +
    ')"><circle r="26" fill="' + accent + '"/><path d="m-11 0 7 8 15 -17" fill="none" stroke="' +
    ink + '" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/></g>';
}

function phone(accent: string) {
  return box(130, 196, 220, 360, "#0b1514", 31) + box(141, 209, 198, 332, "#dce9d9", 23) +
    box(211, 221, 58, 9, "#485f58", 4) + box(200, 526, 80, 5, "#a3b8a7", 2) +
    '<circle cx="316" cy="228" r="4" fill="' + accent + '"/>';
}

function graphic(kind: Graphic, t: number, accent: string) {
  const first = ease((t - 0.08) / 0.53);
  const feedback = ease((t - 0.63) / 0.19);
  switch (kind) {
    case "route": {
      const x = 81 + first * 178;
      const y = 543 - first * 38 - Math.sin(Math.PI * first) * 47;
      return house(feedback, accent) +
        '<path d="M81 543 Q181 450 259 505" fill="none" stroke="' + accent + '" stroke-width="5" stroke-dasharray="4 10" stroke-linecap="round"/>' +
        '<g transform="translate(' + S(x) + ' ' + S(y) + ')"><ellipse cy="9" rx="18" ry="5" fill="#141e1c" opacity=".55"/>' +
        '<path d="M0 5C-3-7-19-20-19-32a19 19 0 0138 0C19-20 3-7 0 5Z" fill="' + accent +
        '"/><circle cy="-33" r="6" fill="' + ink + '"/></g>' + check(390, 526, accent, feedback);
    }
    case "key": {
      const slide = 36 + first * 106;
      const tilt = -13 + first * 13 + feedback * 14;
      return box(267, 252, 121, 218, "#bed1bd", 25) + box(274, 258, 107, 199, "#2c4c43", 20) +
        '<circle cx="327" cy="351" r="27" fill="#17312c"/><circle cx="327" cy="351" r="24" fill="none" stroke="' +
        accent + '" stroke-width="' + S(1 + 4 * feedback) + '" opacity="' + S(0.35 + feedback * 0.65) + '"/>' +
        '<path d="M323 349h8v15h-8Z" fill="#111b18"/><circle cx="327" cy="347" r="7" fill="#111b18"/>' +
        '<g transform="translate(' + S(slide) + ' 348) rotate(' + S(tilt) + ' 183 0)">' +
        '<path d="M56-10h113l15 10-15 10h-13v10h-13V10h-15v8h-13v-8H56Z" fill="' + accent + '"/>' +
        '<circle cx="39" r="28" fill="none" stroke="' + accent + '" stroke-width="14"/>' +
        '<path d="M70-4h97" stroke="#fff6d8" stroke-opacity=".62" stroke-width="2"/></g>' +
        check(327, 427, accent, feedback);
    }
    case "photo":
      return phone(accent) +
        '<svg x="157" y="243" width="166" height="239" viewBox="130 177 310 371">' +
        box(127, 185, 308, 360, "#789187", 12) + house(0, accent) +
        '<rect x="145" y="215" width="271" height="294" rx="12" fill="none" stroke="' + ivory + '" stroke-width="3" stroke-dasharray="28 12"/>' +
        '<rect x="131" y="181" width="302" height="360" fill="white" opacity="' + S(Math.max(0, 0.58 - Math.abs(t - 0.59) * 7)) + '"/></svg>' +
        '<circle cx="240" cy="502" r="' + S(12 - 2 * Math.sin(first * Math.PI)) + '" fill="' + ink + '"/>' +
        check(359, 455, accent, feedback);
    case "message":
      return phone(accent) +
        box(166, 266, 128, 40, "#9cb7a6", 12) + box(197, 338, 106, 34, "#68a689", 12) +
        '<g transform="translate(' + S(282 - 98 * first) + ' ' + S(465 - 67 * first) + ') rotate(' + S(10 - 10 * first) + ')">' +
        box(0, 0, 94, 65, accent, 10) + '<path d="m7 11 40 28 40-28M8 53l22-22m56 22L65 31" fill="none" stroke="' +
        ink + '" stroke-width="3" stroke-linecap="round"/></g>' + check(352, 471, accent, feedback);
    case "check":
      return box(119, 213, 242, 325, "#b8cdbb", 25) + box(130, 224, 220, 301, ivory, 18) +
        box(183, 199, 114, 39, accent, 12) +
        [0, 1, 2].map(index => {
          const y = 296 + index * 75;
          return box(222, y - 10, 98 - index * 12, 8, "#829489", 4) +
            box(222, y + 9, 64 - index * 7, 6, "#a0b1a3", 3) +
            '<circle cx="180" cy="' + y + '" r="25" fill="#d5ddc8"/>' +
            check(180, y, accent, ease((t - 0.13 - index * 0.2) / 0.2));
        }).join("");
  }
}

export async function renderLocalMotion(narration: string, visualBrief: string, palette: string[], seconds: number, output: string) {
  await prepareDeterministicRenderer();
  const colors = palette.filter(color => /^#[a-f0-9]{6}$/i.test(color));
  const base = colors[0] ?? "#184633";
  const accent = colors[1] ?? "#d9a64c";
  const kind = matchingGraphic(narration) ?? matchingGraphic(visualBrief) ?? "check";
  const frames = Math.round(seconds * REEL_FPS);
  const encoder = spawn(resolveMediaBinary("ffmpeg"), [
    "-hide_banner", "-loglevel", "error", "-f", "image2pipe", "-vcodec", "png", "-framerate", String(REEL_FPS),
    "-i", "pipe:0", "-an", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast", "-y", output,
  ], { stdio: ["pipe", "ignore", "pipe"], windowsHide: true });
  let diagnostics = "";
  encoder.stderr.on("data", bytes => { diagnostics = (diagnostics + String(bytes)).slice(-500); });
  encoder.stdin.on("error", () => undefined);
  const exited = once(encoder, "close");
  void exited.catch(() => undefined);
  try {
    for (let frame = 0; frame < frames; frame += 1) {
      const t = (frame + 1) / frames;
      const rise = 15 * (1 - ease(t / 0.25));
      const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="832" viewBox="0 0 480 832"><defs>' +
        '<linearGradient id="bg" x2="1" y2="1"><stop stop-color="' + base + '"/><stop offset="1" stop-color="#0b1816"/></linearGradient>' +
        '<radialGradient id="glow"><stop stop-color="' + accent + '" stop-opacity=".34"/><stop offset="1" stop-color="' + accent +
        '" stop-opacity="0"/></radialGradient></defs><rect width="480" height="832" fill="url(#bg)"/>' +
        '<circle cx="' + S(225 + Math.sin(t * Math.PI) * 30) + '" cy="360" r="271" fill="url(#glow)"/>' +
        '<rect x="29" y="54" width="422" height="726" rx="29" fill="none" stroke="#e5e9d4" stroke-opacity=".22"/>' +
        '<path d="M63 655h354M63 668h274" stroke="#f6f0dc" opacity=".18"/>' +
        '<g transform="translate(0 ' + S(rise) + ')">' + graphic(kind, t, accent) + '</g></svg>';
      if (!encoder.stdin.write(new Resvg(svg).render().asPng())) await once(encoder.stdin, "drain");
    }
    encoder.stdin.end();
    const [code] = await exited;
    if (code !== 0) throw new Error("Codifica grafica locale fallita: " + diagnostics);
  } finally {
    encoder.stdin.destroy();
    if (encoder.exitCode === null) encoder.kill();
  }
}
