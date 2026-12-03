import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { REEL_FPS } from "../api/_lib/reel/reel-render.js";

type Shot = "route" | "photo" | "message" | "key" | "send" | "check";

function matchingShot(text: string): Shot | undefined {
  const brief = text.toLowerCase();
  if (/foto|fotograf|snapshot|inquadr.*portone/.test(brief)) return "photo";
  if (/chiav|serratur|sblocca|lock|key\b/.test(brief)) return "key";
  if (/percors|strada|civico|mappa|street|wayfinding/.test(brief)) return "route";
  if (/checklist|rileggi|controll|verific|spunta/.test(brief)) return "check";
  if (/aggiorn|inserisc|invial|corregg/.test(brief)) return "send";
  if (/messagg|telefono|invia|smartphone|notification/.test(brief)) return "message";
}

export function localMotionShot(narration: string, visualBrief: string): Shot {
  return matchingShot(narration) ?? matchingShot(visualBrief) ?? "check";
}

function blenderExecutable() {
  if (process.env.AUTOPOSTER_BLENDER) return process.env.AUTOPOSTER_BLENDER;
  if (process.platform === "win32") {
    const root = join(process.env.ProgramFiles || "C:/Program Files", "Blender Foundation");
    if (existsSync(root)) {
      const versions = readdirSync(root).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
      const installed = versions.map(folder => join(root, folder, "blender.exe")).find(path => existsSync(path));
      if (installed) return installed;
    }
  }
  return "blender";
}

const renderer = fileURLToPath(new URL("./reel-local-motion-3d.py", import.meta.url));

export async function renderLocalMotion(
  narration: string, visualBrief: string, palette: string[], seconds: number, output: string, checkinExample = false,
) {
  const colors = palette.filter(color => /^#[a-f0-9]{6}$/i.test(color));
  const shot = localMotionShot(narration, visualBrief);
  const executable = blenderExecutable();
  const args = [
    "-b", "-t", "6", "--factory-startup", "--python-exit-code", "1", "--python", renderer, "--",
    "--shot", shot, "--frames", String(Math.round(seconds * REEL_FPS)),
    "--palette", colors[0] ?? "#184633", colors[1] ?? "#d9a64c", "--output", output,
    ...(checkinExample ? ["--checkin-example"] : []),
  ];

  await new Promise<void>((complete, fail) => {
    const process = spawn(executable, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let diagnostics = "";
    const collect = (bytes: Buffer) => { diagnostics = (diagnostics + bytes.toString()).slice(-1800); };
    process.stdout.on("data", collect);
    process.stderr.on("data", collect);
    process.once("error", () => fail(new Error("Installa Blender 4.5 sul PC oppure imposta AUTOPOSTER_BLENDER.")));
    process.once("close", code => {
      if (code === 0 && existsSync(output)) complete();
      else fail(new Error("Render 3D locale non riuscito: " + diagnostics.trim()));
    });
  });
}
