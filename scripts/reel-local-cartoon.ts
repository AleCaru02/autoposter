import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { Resvg } from "@resvg/resvg-wasm";
import { prepareDeterministicRenderer } from "../api/_lib/deterministic-text-compositor.js";
import { escapeXml } from "../api/_lib/deterministic-text-layout.js";
import { resolveMediaBinary } from "../api/_lib/reel/media-binaries.js";
import { REEL_FPS } from "../api/_lib/reel/reel-render.js";
import { woffToSfnt } from "../api/_lib/woff-to-sfnt.js";
import type { localMotionShot } from "./reel-local-motion.js";

type Shot = ReturnType<typeof localMotionShot>;
type Colors = { green: string; gold: string };
const require = createRequire(import.meta.url);
const ink = "#203534";
const cream = "#fff3d4";
const light = "#fff9e8";
const terra = "#d67552";
const sand = "#edc592";
const shade = "#b68f72";
const sky = "#b9d1c5";
const shadow = "#75877f";
const skin = "#c98c5d";
const width = 720;
const height = 1280;

const rect = (x: number, y: number, w: number, h: number, fill: string, r = 0, stroke = "none", weight = 3) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${weight}"/>`;
const ellipse = (x: number, y: number, rx: number, ry: number, fill: string, stroke = "none", weight = 3) =>
  `<ellipse cx="${x}" cy="${y}" rx="${rx}" ry="${ry}" fill="${fill}" stroke="${stroke}" stroke-width="${weight}"/>`;
const path = (d: string, fill: string, stroke = ink, weight = 3) =>
  `<path d="${d}" fill="${fill}" stroke="${stroke}" stroke-width="${weight}" stroke-linecap="round" stroke-linejoin="round"/>`;
const words = (value: string, x: number, y: number, size: number, fill = ink, center = false) =>
  `<text x="${x}" y="${y}" fill="${fill}" font-family="Inter" font-size="${size}" font-weight="700" text-anchor="${center ? "middle" : "start"}">${escapeXml(value)}</text>`;
const place = (x: number, y: number, art: string, scale = 1, angle = 0) =>
  `<g transform="translate(${x} ${y}) rotate(${angle}) scale(${scale})">${art}</g>`;
const fade = (opacity: number, art: string) => `<g opacity="${opacity}">${art}</g>`;
const ease = (value: number, from: number, to: number) => {
  const progress = Math.max(0, Math.min(1, (value - from) / (to - from)));
  return progress * progress * (3 - 2 * progress);
};

function tick(x: number, y: number, color: string, amount: number) {
  return `<path d="M${x} ${y}l9 10 17-22" fill="none" stroke="${color}" stroke-width="5.5"
    stroke-linejoin="round" stroke-linecap="round" stroke-dasharray="43" stroke-dashoffset="${43 * (1 - amount)}"/>`;
}

function keyring(color: string) {
  return path("M17 0H93L108 8V14L94 18H86V28H76V18H66V25H56V18H17Z", color, ink, 4)
    + path("M28 6H89", "none", light, 2)
    + ellipse(0, 9, 20, 20, color, ink, 4) + ellipse(0, 9, 10, 10, "#343a33", ink, 2);
}

function arch(colors: Colors, open = 0) {
  const doorway = "M0 316V92C0 35 46 0 94 0s94 35 94 92v224Z";
  const width = 1 - open * .78;
  return path("M-12 322V91C-12 28 41-13 94-13s106 41 106 104v231Z", cream, ink, 4)
    + path(doorway, "#865849", ink, 4)
    + (open > 0 ? path("M187 85l-58 53v140l59 38z", sand, ink, 2) + path("M0 316l76-53h66l46 53", "#e7ae76", ink, 2) : "")
    + `<g transform="scale(${width} 1)">`
    + path(doorway, colors.green, ink, 4)
    + path("M10 92q0-61 84-80 80 17 84 80", "#698e7b", ink, 3)
    + path("M94 14v302M48 30v61m45-77v77m46-62v62M5 93h178", "none", ink, 3)
    + [113, 207].map(y => [20, 108].map(x =>
      rect(x, y, 61, 75, "#698e7b", 4, ink, 2.8) + rect(x + 7, y + 7, 47, 61, colors.green, 2, ink, 1.8),
    ).join("")).join("")
    + ellipse(159, 196, 9, 9, colors.gold, ink) + ellipse(159, 217, 6, 8, colors.gold, ink, 2)
    + "</g>" + rect(-15, 313, 220, 12, sand, 3, ink, 3);
}

function plaque(x: number, y: number) {
  return rect(x, y, 57, 38, ink, 8) + words("24", x + 28.5, y + 27, 24, light, true);
}

function box(x: number, y: number, colors: Colors, open = 0, showKey = true) {
  const flap = 1 - open;
  return rect(x, y, 64, 82, ink, 8) + rect(x + 6, y + 7, 52, 67, "#3d534b", 4)
    + (showKey && open > .02 ? place(x + 27, y + 54, keyring(colors.gold), .35, -90) : "")
    + path(`M${x + 4} ${y + 79}l${open * -13} ${-flap * 76 + open * 36}h61l${open * 10} ${flap * 76 - open * 36}Z`, colors.green)
    + fade(flap, rect(x + 12, y + 17 + open * 44, 40, 16, colors.gold, 4)
      + words("CHIAVI", x + 32, y + 28 + open * 44, 9, ink, true)
      + [0, 1, 2, 3].map(index => rect(x + 14 + index * 10, y + 47 + open * 32, 7, 11, sand, 2)).join(""));
}

function leaves(x: number, y: number, t: number, colors: Colors) {
  const branches = [-23, 3, 25].map((dx, index) =>
    path(`M0 28Q${dx * .7} 3 ${dx} ${-45 + index * 5}`, "none", ink, 3)
    + place(dx, -35 + index * 5, ellipse(0, 0, 9, 16, "#87a784", ink, 2), 1, dx),
  ).join("");
  return place(x, y, place(0, 0, branches, 1, Math.sin(t * 3 + x) * 5)
    + path("M-29 17h58l-9 37h-40z", terra) + rect(-35, 13, 70, 13, colors.gold, 4, ink));
}

function street(colors: Colors, t: number, open = 0) {
  const facadeLines = [166, 346, 524].map(y => path(`M-180 ${y}h1000`, "none", "#cea075", 3)).join("");
  const cobbles = Array.from({ length: 10 }, (_, row) => {
    const y = 589 + row * 39;
    return path(`M-180 ${y}h1000`, "none", "#a9a293", 1.7)
      + Array.from({ length: 9 }, (_, i) => path(`M${73 * i - row % 2 * 37} ${y}l-10 38`, "none", "#a9a293", 1.7)).join("");
  }).join("");
  const windows = [-31, 466].map(x => rect(x, 185, 90, 158, cream, 6, ink)
    + rect(x + 11, 198, 68, 127, "#bca284", 3, ink)
    + rect(x + 16, 203, 29, 116, "#779482", 3, ink, 2)
    + rect(x + 46, 203, 28, 116, "#779482", 3, ink, 2)
    + [216, 233, 250, 267, 284, 301].map(y => path(`M${x + 21} ${y}h19m11 0h19`, "none", ink, 1.4)).join("")
    + rect(x - 6, 324, 103, 14, sand, 3, ink, 2));
  return rect(-180, -150, 1000, 1250, sky)
    + rect(-150, 90, 800, 515, "#f1cb9a")
    + path("M-150 145H650V90H-150Z", terra, ink, 4)
    + path("M-150 566H650V529H-150Z", "#d9ab82", ink, 3)
    + facadeLines + path("M10 148v388M510 148v388", "none", "#d3a580", 3)
    + windows.join("") + path("M108 403h28m-42 14h25m316 79h18m-10 13h25", "none", "#c79c7e", 2)
    + path("M-120 565H640l114 159H-180Z", "#e4d7b8", ink, 3)
    + rect(-180, 724, 1000, 370, "#c8caba")
    + cobbles + path("M-160 721H730m-890 15h890", "none", ink, 2)
    + path("M-40 675l217-115 260 0 168 115z", "#ae8f79", "none")
    + place(183, 244, arch(colors, open)) + plaque(389, 340) + box(386, 403, colors)
    + path("M407 255v-16h25m-39 14h37l-6 34h-24z", ink, ink, 3)
    + path("M401 260h22l-5 20h-13z", cream, "none")
    + leaves(87, 543, t, colors) + leaves(481, 545, t, colors);
}

function person(x: number, y: number, size: number, t: number, colors: Colors, walk: number, reaches = 0, mirror = false) {
  const step = Math.sin(t * Math.PI * 2 * 8) * walk;
  const bob = Math.abs(step) * 5;
  const hem = 116 - bob;
  return place(x, y, ellipse(8, 201, 60 - walk * 5, 10, "#84887b")
    + `<g transform="scale(${mirror ? -1 : 1} 1)">`
    + [step, -step].map((stride, index) => {
      const start = index * 25 - 14;
      const foot = start + stride * 20;
      return path(`M${start} ${hem}q${stride * 17} 31 ${foot - start} 69`, "none", ink, 25)
        + path(`M${start} ${hem}q${stride * 17} 31 ${foot - start} 69`, "none", "#657877", 18)
        + path(`M${foot - 9} ${hem + 64}q19 1 24 11l-4 9h-23z`, light, ink, 3.5);
    }).join("")
    + place(0, -bob, path("M-31 63Q0 41 33 65l13 51q-26 20-84 8z", colors.gold, ink, 4)
      + path("M-20 62q10 31 37 34l14-30Q8 49-20 62Z", "#fae4ab", ink, 3)
      + path("M-3 93v34m-25-23q4 10 13 10", "none", shade, 3)
      + ellipse(0, 32, 30, 32, skin, ink, 4)
      + path("M-31 40q-12-29 7-44Q-9-17 11-9 34-5 32 19 24 23 14 14 6 30-7 26l-4 22h-14z", "#494239", ink, 4)
      + path("M-25 9q20-16 42-8", "none", "#735d4d", 3)
      + path(`M26 70q${22 + reaches * 14} ${10 - reaches * 26} ${11 + reaches * 50} ${45 - reaches * 61}`, "none", ink, 20)
      + path(`M26 70q${22 + reaches * 14} ${10 - reaches * 26} ${11 + reaches * 50} ${45 - reaches * 61}`, "none", colors.gold, 14)
      + ellipse(37 + reaches * 50, 115 - reaches * 61, 9, 9, skin, ink, 3))
    + "</g>", size);
}

function suitcase(x: number, y: number, t: number, colors: Colors) {
  return place(x, y, path("M11 17V0h24v17", "none", ink, 4)
    + rect(0, 15, 47, 64, colors.green, 8, ink, 4)
    + path("M12 32v30m11-30v30m11-30v30", "none", "#9eb1a2", 3)
    + [9, 38].map(cx => place(cx, 79, ellipse(0, 0, 5, 5, ink) + path("M-3 0H3", "none", cream, 1), 1, t * 850)).join(""), 1, -8);
}

function screen(colors: Colors, sent = 0, motion = 0, edit = 0) {
  return rect(-113, -203, 226, 406, ink, 24, ink, 5)
    + rect(-104, -195, 208, 389, cream, 19)
    + rect(-85, -156, 170, 45, colors.green, 7)
    + words("CHECK-IN", 0, -128, 23, light, true) + rect(-26, -182, 52, 5, ink, 2)
    + rect(-85, -102, 170, 127, "#eebd8a", 9, ink, 2)
    + place(-35, -88, arch(colors), .30) + place(37, -67, plaque(0, 0), .56)
    + words("Portone verde · 24", -77, 52, 15)
    + words("Chiave nella cassetta", -77, 73, 14)
    + fade(edit, rect(-80, 85, 160, 25, "#f4d296", 4) + words("Segui il marciapiede", -75, 103, 14))
    + rect(-80, 123, 160, 35, sent > .6 ? "#dbe6ca" : colors.green, 7)
    + words(sent > .6 ? "Inviato" : motion > 0 ? "INVIA" : "Istruzioni di arrivo", 0, 145, 15, sent > .6 ? ink : light, true)
    + (sent > .6 ? tick(47, 140, colors.green, sent) : "")
    + rect(-28, 173, 56, 5, ink, 2);
}

function bursts(x: number, y: number, color: string, amount: number) {
  return place(x, y, fade(1 - amount, [0, 60, 120, 180, 240, 300].map(angle =>
    place(0, 0, path(`M0 ${-14 - amount * 20}v-13`, "none", color, 3), 1, angle),
  ).join("")), .8 + amount);
}

function hand(x: number, y: number, colors: Colors, angle: number, scale = 1) {
  return place(x, y, path("M-10 103v-30q-9-12-9-22l-1-29q1-12 10-11h5V1q0-11 8-11 8 0 8 10v35l7-1q17 0 17 22 0 14-9 24v24z", skin, ink, 3.4)
    + rect(-15, 86, 45, 28, colors.gold, 5, ink, 3)
    + path("M-8 94h31", "none", cream, 2), scale, angle);
}

function grip(x: number, y: number, colors: Colors, scale = 1, angle = 0) {
  return place(x, y, path("M-56 49l16-30q2-22 26-31l10-4q12-1 13 9 2 6-7 12l-13 9 13-4q14-5 17 6 2 8-12 15l-16 7q-6 10-17 16l-8 15z", skin, ink, 3.2)
    + path("M-38 20l22 10m-9-24 13 8", "none", "#9d5a41", 2)
    + path("M-56 41l29 22-10 20-31-23z", colors.gold, ink, 3), scale, angle);
}

function desk(colors: Colors, t: number) {
  return rect(-50, -80, 660, 1120, "#e2b586")
    + path("M-30 170L550 42M-30 370L550 242M-30 570L550 442M-30 770L550 642M-30 970L550 842", "none", "#bc8e70", 3)
    + path("M-25 95l155-75 396 117-348 173z", "#f7d8a8", "none")
    + place(457, 183, ellipse(0, 10, 48, 47, "#ba8e6e") + ellipse(0, 0, 43, 41, cream, ink, 3)
      + ellipse(0, 0, 31, 28, colors.green, ink, 2) + path("M10-10q23 3 19 13", "none", cream, 3), 1, t * 6);
}

function sceneAt(shot: Shot, t: number, colors: Colors): string {
  const p = (a: number, b: number) => ease(t, a, b);
  if (shot === "message") {
    const arrive = p(0, .35);
    const received = p(.30, .58);
    return place(-95 + t * 22, 38, street(colors, t), .92)
      + suitcase(32 + arrive * 53, 530 - arrive * 45, t * (1 - arrive * .8), colors)
      + person(97 + arrive * 65, 365 - arrive * 45, 1.08, t, colors, 1 - arrive, received)
      + place(392 - received * 50, 429 - received * 33, screen(colors), .57 + .39 * received, 10 - received * 8)
      + (t > .36 ? bursts(421, 229, colors.gold, p(.36, .72)) : "");
  }
  if (shot === "photo") {
    const flash = p(.44, .48) - p(.48, .55);
    const photo = p(.53, .78);
    const cameraY = 741 - 79 * p(.08, .36) + 60 * photo;
    const press = p(.37, .45) - p(.50, .64);
    return place(-9 - 39 * t, 3 - 35 * t, street(colors, t), 1.02 + .07 * t)
      + path("M101 305v-36h40m312 0h36v36m0 289v34h-36m-312 0h-40v-34", "none", light, 5)
      + place(110 - photo * 38, cameraY, rect(-83, -47, 166, 102, ink, 15, ink, 3)
        + rect(-69, -34, 111, 70, "#d5d9bb", 5, "#657877", 3)
        + place(-49, -30, arch(colors), .194) + place(-11, -9, plaque(0, 0), .25)
        + ellipse(63, 3, 10 - press * 2, 10 - press * 2, colors.gold)
        + hand(67 + 5 * (1 - press), 4, colors, -12, .86), 1.02, -14 + 5 * photo)
      + fade(flash * .87, rect(0, 0, 540, 960, light))
      + place(394, 448 + 276 * (1 - photo) - t * 16,
        rect(-119, -166, 236, 329, light, 12, ink, 4) + rect(-103, -148, 204, 266, sand, 6)
        + place(-59, -127, arch(colors), .69) + place(75, -79, plaque(-12, 0), .60)
        + words("Portone · 24", 0, 144, 20, ink, true), .15 + photo * .70, 12 - photo * 17);
  }
  if (shot === "key") {
    if (t < .45) {
      const opening = p(.12, .26);
      const pickup = p(.28, .45);
      return rect(0, 0, 540, 960, "#eec399")
        + path("M-30 0H141V960H-30z", colors.green)
        + path("M22 0v940m65-940v940", "none", "#789982", 6)
        + path("M140 0h32v960h-32z", cream)
        + place(267, 234, plaque(0, 0), 1.48)
        + place(203, 410, box(0, 0, colors, opening, pickup === 0), 2.18)
        + (pickup > 0
          ? place(262 + pickup * 119, 528 - pickup * 38, keyring(colors.gold), .763, -90 + pickup * 55)
            + grip(266 + pickup * 119, 531 - pickup * 38, colors, .94, 29)
          : hand(333 + (1 - p(.02, .13)) * 220, 523, colors, -62, 1));
    }
    const lineUp = p(.45, .60);
    const push = p(.60, .73);
    const turn = p(.76, .93);
    const keyX = 129 + 86 * lineUp + 92 * push;
    return rect(0, 0, 540, 960, colors.green) + path("M60 0v940m100-940v940m300-940v940", "none", "#719585", 5)
      + rect(338, 427, 122, 200, colors.gold, 26, ink, 5)
      + rect(351, 443, 96, 166, "#675e4c", 21, ink, 4)
      + ellipse(395, 521, 31, 35, colors.gold, ink, 4)
      + place(395, 522, path("M-9-3a9 9 0 1 1 18 0v11H-9z", ink, ink, 3), 1, 58 * turn)
      + place(keyX, 520 + 48 * (1 - lineUp), keyring(colors.gold), 1 - turn * .12, -9 * (1 - lineUp) - 6 * turn)
      + grip(keyX - 10, 534 + 48 * (1 - lineUp), colors, 1.14, 2 - 22 * turn)
      + (t > .85 ? bursts(414, 472, cream, p(.85, 1)) : "");
  }
  if (shot === "route") {
    const progress = p(.02, .86);
    const x = 70 + 226 * progress;
    const y = 692 - 192 * progress;
    const dash = `<path d="M76 807L111 758 242 736 280 690 283 562" fill="none" stroke="${colors.gold}" stroke-width="12"
      stroke-linecap="round" stroke-linejoin="round" stroke-dasharray="324" stroke-dashoffset="${324 * (1 - progress)}"/>`;
    return place(10 - 18 * progress, 66 - 14 * progress, street(colors, t, p(.72, .99)), 1.01)
      + dash + suitcase(x - 58, y + 98 - progress * 18, t, colors)
      + person(x, y, 1.03 - progress * .45, t, colors, 1 - p(.77, .98), p(.71, .91) * .8);
  }
  if (shot === "send") {
    const edit = p(.19, .40);
    const tap = p(.49, .63);
    const sent = p(.62, .83);
    return desk(colors, t)
      + place(255 + 13 * tap, 440 - 21 * t, screen(colors, sent, 1, edit), 1.15, -12 + 5 * t)
      + hand(392 - 73 * tap + 99 * sent, 582 - tap * 37 + sent * 52, colors, 22 + sent * 15, 1.35)
      + (t > .61 ? bursts(325, 557, colors.green, p(.65, .93)) : "");
  }
  const save = p(.70, .91);
  const penX = -134 + 145 * save;
  const penY = 122 + 75 * p(.26, .31) + 75 * p(.45, .50) + 88 * save;
  const checks = ["Foto del portone · 24", "Chiave nella cassetta", "Percorso verificato"].map((item, index) => {
    const y = 133 + index * 75;
    return rect(-144, y - 28, 34, 34, cream, 7, ink, 2.6)
      + words(item, -91, y - 5, 19) + tick(-141, y - 10, colors.green, p(.12 + index * .19, .26 + index * .19));
  }).join("");
  return desk(colors, t)
    + place(265, 204 - 14 * save, rect(-178, -10, 356, 506, colors.green, 19, ink, 4)
      + rect(-166, 0, 332, 478, light, 13, ink, 2)
      + rect(-58, -24, 116, 35, colors.gold, 7, ink, 3)
      + words("CHECKLIST CHECK-IN", 0, 66, 27, ink, true)
      + path("M-144 83H142", "none", shade, 2) + checks
      + rect(-140, 347, 280, 46, colors.green, 10, ink, 3) + words("Salva per il prossimo check-in", 0, 376, 17, light, true)
      + place(143, 17 - save * 16, path("M0 0h32v67L16 57 0 67Z", colors.gold, ink, 3), 1, -3)
      + fade(1 - save, place(penX - 23 * (1 - p(.04, .16)), penY,
        path("M0 0l-3 15-13 9L-70 66l-10-12 56-46 12-6z", colors.gold, ink, 2.7)
        + path("M0 0l-3 15-13 9-6-10 10-12z", cream, ink, 2)
        + grip(-28, 27, colors, .78, 4), 1, -2)),
    1.02 + .03 * save, -6 + 4 * save);
}

const dots = Array.from({ length: 230 }, (_, index) =>
  ellipse((index * 127 + index * index * 53) % 540, (index * 277 + index * index * 11) % 960,
    1 + index % 3 * .28, 1, index % 3 ? ink : light),
).join("");

function cartoonSvg(shot: Shot, progress: number, colors: Colors) {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 540 960">
    ${sceneAt(shot, progress, colors)}${fade(.10, dots)}</svg>`;
}

let font: Promise<Uint8Array> | undefined;
async function fontBytes() {
  await prepareDeterministicRenderer();
  return font ??= readFile(require.resolve("@fontsource/inter/files/inter-latin-700-normal.woff")).then(woffToSfnt);
}

function renderFrame(shot: Shot, progress: number, colors: Colors, font: Uint8Array) {
  const svg = new Resvg(cartoonSvg(shot, progress, colors), {
    font: { fontBuffers: [font], defaultFontFamily: "Inter", loadSystemFonts: false },
  });
  try {
    const frame = svg.render();
    try {
      return Buffer.from(frame.pixels);
    } finally {
      frame.free();
    }
  } finally {
    svg.free();
  }
}

export async function renderLocalCartoon(shot: Shot, palette: string[], seconds: number, output: string) {
  const colors = palette.filter(color => /^#[a-f0-9]{6}$/i.test(color));
  const paint = { green: colors[0] ?? "#2b584c", gold: colors[1] ?? "#e5aa54" };
  const typeface = await fontBytes();
  const count = Math.round(seconds * REEL_FPS);
  function* frames() {
    for (let frame = 0; frame < count; frame++) {
      yield renderFrame(shot, frame / Math.max(1, count - 1), paint, typeface);
    }
  }
  const encoder = spawn(resolveMediaBinary("ffmpeg"), [
    "-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "rgba",
    "-video_size", `${width}x${height}`, "-framerate", String(REEL_FPS), "-i", "-",
    "-an", "-c:v", "libx264", "-threads", "4", "-preset", "fast", "-crf", "17", "-pix_fmt", "yuv420p", output,
  ], { stdio: ["pipe", "ignore", "pipe"], windowsHide: true });
  let diagnostics = "";
  encoder.stderr.on("data", data => { diagnostics = (diagnostics + data.toString()).slice(-1800); });
  try {
    const [, [code]] = await Promise.all([pipeline(Readable.from(frames()), encoder.stdin), once(encoder, "close")]);
    if (code !== 0) throw new Error("FFmpeg ha interrotto il render.");
  } catch (error) {
    encoder.kill();
    throw new Error(`Render del cartone interrotto nello shot ${shot}. ${diagnostics.trim()}`, { cause: error });
  }
}
