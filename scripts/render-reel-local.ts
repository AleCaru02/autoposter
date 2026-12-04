import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cinematicClipPrompt } from "../api/_lib/reel/reel-cinematic.js";
import { brandReelTreatment } from "../api/_lib/reel/reel-art-direction.js";
import { REEL_HEIGHT, REEL_WIDTH, renderCaptionPng, splitCaptionCues, timeCaptionCues } from "../api/_lib/reel/reel-captions.js";
import { countWords, normalizeDurationPolicy, planVoiceFit, REEL_MAX_VOICE_PAUSE_SECONDS, scriptTargets } from "../api/_lib/reel/reel-duration.js";
import { renderMotionFrames, validMotionDirection, type ReelMotionOverlay } from "../api/_lib/reel/reel-motion.js";
import { assertCinematicMotion, reelOutputDurationOutOfRange } from "../api/_lib/reel/reel-pipeline.js";
import { longestNarrationPause, loudnessQa, measureLoudness, narrationMixFilter, probeAudioSeconds, probeReel, REEL_NARRATION_FILTER, reelTechnicalQa } from "../api/_lib/reel/reel-probe.js";
import { changeAudioTempo, extractFrame, REEL_FPS, renderReel, type ReelCaptionInput, type ReelSceneInput } from "../api/_lib/reel/reel-render.js";
import { buildReelScriptPrompt, narrationText, validateReelScript, type ReelScript, type ReelSource } from "../api/_lib/reel/reel-script.js";
import { localMotionShot, renderLocalMotion } from "./reel-local-motion.js";
import { renderLocalCartoon } from "./reel-local-cartoon.js";
import { checkLocalVideoRuntime, renderLocalShot } from "./reel-local-video.js";

type SpeechRange = { start: number; end: number; sceneEnd: number };
const voiceProgram = fileURLToPath(new URL("./reel-sara-local.py", import.meta.url));

function localScriptErrors(script: ReelScript, source: ReelSource, duration: { minSeconds: number; maxSeconds: number }) {
  const errors = validateReelScript(script, source, duration);
  const sentences = script.scenes.flatMap(scene => scene.voiceover.toLowerCase().split(/[.!?…]+/))
    .map(sentence => sentence.replace(/[^\p{L}\p{N}\s]/gu, "").trim().replace(/\s+/g, " "))
    .filter(sentence => countWords(sentence) > 3);
  if (new Set(sentences).size < sentences.length) errors.push("Ogni frase del parlato deve comparire una sola volta.");
  return errors;
}

async function planLocally(source: ReelSource, duration: { minSeconds: number; maxSeconds: number }) {
  let feedback: string | undefined;
  const targets = scriptTargets(duration);
  const sceneCount = targets.maxScenes;
  const wordsPerScene = Math.round((targets.minWords + targets.maxWords) / (2 * sceneCount));
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const prompt = buildReelScriptPrompt({
      source, policy: duration, cinematic: true, exactScenes: sceneCount,
      feedback: [
        "Scrivi esattamente " + sceneCount + " scene e circa " + wordsPerScene +
          " parole parlate nel campo voiceover di ciascuna scena. La lunghezza minima si riferisce solo al parlato.",
        "Dai a ogni scena un compito diverso. Scrivi ogni frase una sola volta e usa la CTA solo in chiusura.",
        feedback,
      ].filter(Boolean).join(" "),
    });
    const schema = {
      ...prompt.schema,
      properties: {
        ...prompt.schema.properties,
        scenes: {
          ...prompt.schema.properties.scenes, minItems: sceneCount, maxItems: sceneCount,
          items: {
            ...prompt.schema.properties.scenes.items,
            properties: {
              ...prompt.schema.properties.scenes.items.properties,
              voiceover: { type: "string", minLength: Math.min(115, wordsPerScene * 5), maxLength: 260 },
            },
          },
        },
      },
    };
    const output = await fetch("http://127.0.0.1:11434/api/chat", {
      method: "POST",
      headers: { "content-type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(240_000),
      body: JSON.stringify({
        model: "qwen3:8b",
        stream: false,
        think: false,
        format: schema,
        options: { temperature: 0.25, num_ctx: 6144, num_predict: 2400 },
        messages: [{ role: "system", content: prompt.instructions }, { role: "user", content: JSON.stringify(prompt.content) }],
      }),
    }).catch(() => undefined);
    if (!output?.ok) throw new Error("Avvia Ollama con il modello locale qwen3:8b");
    const result = await output.json() as { message?: { content?: string } };
    try {
      const script = JSON.parse(result.message?.content ?? "") as ReelScript;
      const errors = localScriptErrors(script, source, duration);
      if (!errors.length) return { ...script, visualTreatment: brandReelTreatment(source.direction?.brand.visualStyle) };
      feedback = "La versione precedente ha " + script.scenes.length + " scene e " + countWords(narrationText(script)) +
        " parole parlate. Rimani tra " + targets.minWords + " e " + targets.maxWords + " parole. Correggi: " + errors.join(", ");
    } catch {
      feedback = "Restituisci tutti i campi JSON obbligatori, con scene e sottotitoli completi.";
    }
  }
  throw new Error("Il copione locale non supera la verifica editoriale: " + feedback);
}

async function generateVoice(scenes: ReelScript["scenes"], audio: string) {
  const assets = process.env.AUTOPOSTER_KOKORO_DIR ?? join(process.env.LOCALAPPDATA ?? homedir(), "AutoposterLocal", "kokoro");
  await new Promise<void>((complete, fail) => {
    const child = spawn("python", ["-X", "utf8", voiceProgram, assets, audio], {
      stdio: ["pipe", "ignore", "pipe"], windowsHide: true,
    });
    let missingSetup = false;
    child.stderr.on("data", bytes => { missingSetup ||= /ModuleNotFoundError|FileNotFound|NO_SUCHFILE/.test(String(bytes)); });
    child.stdin.on("error", fail);
    child.once("error", fail);
    child.once("close", code => {
      if (code === 0) complete();
      else fail(new Error(missingSetup ? "Configura i modelli e le librerie Kokoro locali" : "Sintesi locale Sara non riuscita"));
    });
    child.stdin.end(JSON.stringify(scenes.map(scene => scene.voiceover)), "utf8");
  });
}

async function main() {
  const [briefPath, folder, ...flags] = process.argv.slice(2);
  const savedScript = flags.find(flag => flag.startsWith("--copione="))?.slice("--copione=".length);
  const previousRender = flags.find(flag => flag.startsWith("--rimonta="))?.slice("--rimonta=".length);
  const audioOnly = flags.includes("--solo-voce");
  const cinematic = flags.includes("--cinematografico");
  const cartoon = flags.includes("--cartone");
  if (!briefPath || !folder || [audioOnly, cinematic, cartoon].filter(Boolean).length > 1 || (savedScript && previousRender)
      || flags.includes("--copione=") || flags.includes("--rimonta=")
      || flags.some(flag => !["--solo-voce", "--cinematografico", "--cartone", "--copione=" + savedScript, "--rimonta=" + previousRender].includes(flag))) {
    throw new Error("Uso: npm run reel:locale -- <brief.json> <cartella> [--solo-voce | --cinematografico | --cartone] [--copione=<file.json> | --rimonta=<cartella>]");
  }
  const brief = JSON.parse(await readFile(briefPath, "utf8")) as { version?: number; source?: ReelSource; duration?: unknown };
  const duration = normalizeDurationPolicy(brief.duration, "CONTENT");
  if (brief.version !== 1 || !brief.source?.topic?.trim() || !brief.source.profileName?.trim() || !duration) {
    throw new Error("Brief Reel locale non valido");
  }
  if (cinematic) await checkLocalVideoRuntime();
  const scriptPath = previousRender ? join(previousRender, "copione.json") : savedScript;
  const script = scriptPath
    ? JSON.parse(await readFile(scriptPath, "utf8")) as ReelScript
    : await planLocally(brief.source, duration);
  const scriptErrors = localScriptErrors(script, brief.source, duration);
  if (scriptErrors.length) throw new Error("Copione respinto: " + scriptErrors.join(", "));
  const narration = script.scenes.map(scene => scene.voiceover).join(" ");
  const checkinExample = /\bcheck[\s‑–-]*in\b/i.test(brief.source.topic) &&
    [/portone/i, /chiav/i, /percors/i].every(term => term.test(narration));
  if (cartoon && !checkinExample) throw new Error("Il cartone locale attuale richiede un copione di check-in con portone, chiave e percorso.");
  const destination = resolve(folder);
  await mkdir(destination, { recursive: true });
  const dir = await mkdtemp(join(destination, "reel-"));
  await writeFile(join(dir, "copione.json"), JSON.stringify(script, null, 2));
  let audio = join(dir, "sara.wav");
  const timingFile = join(dir, "sara.json");
  if (previousRender) {
    await copyFile(join(previousRender, "sara.wav"), audio);
    await copyFile(join(previousRender, "sara.json"), timingFile);
    console.log("Riutilizzo la voce Sara del montaggio precedente");
  } else {
    console.log("Genero la voce Sara sul computer");
    await generateVoice(script.scenes, audio);
  }
  const ranges = JSON.parse(await readFile(timingFile, "utf8")) as SpeechRange[];
  const originalSeconds = await probeAudioSeconds(audio);
  if (ranges.length !== script.scenes.length || ranges.some((range, index) =>
    ![range.start, range.end, range.sceneEnd].every(Number.isFinite)
    || range.start < (ranges[index - 1]?.sceneEnd ?? 0)
    || range.end <= range.start || range.sceneEnd < range.end || range.sceneEnd > originalSeconds + .01)) {
    throw new Error("I tempi della voce non corrispondono al copione");
  }
  const fit = planVoiceFit(originalSeconds, duration);
  if (fit.action === "BLOCK") throw new Error(fit.message);
  if ("tempo" in fit) {
    const adjusted = join(dir, "sara-tempo.mp3");
    await changeAudioTempo(audio, adjusted, fit.tempo);
    audio = adjusted;
  }
  const voiceSeconds = await probeAudioSeconds(audio);
  const total = Math.min(duration.maxSeconds, Math.max(duration.minSeconds, Math.round((voiceSeconds + fit.tailSeconds) * REEL_FPS) / REEL_FPS));
  const mix = narrationMixFilter(await measureLoudness(audio, REEL_NARRATION_FILTER));
  const pause = await longestNarrationPause(audio, total, mix);
  if (pause > REEL_MAX_VOICE_PAUSE_SECONDS) throw new Error("La narrazione contiene una pausa oltre un secondo");
  console.log("Voce Sara verificata sul computer", { seconds: total, costUsd: 0 });

  if (audioOnly) {
    console.log("File voce locale: " + audio);
    return;
  }

  const scale = voiceSeconds / originalSeconds;
  const accent = brief.source.direction?.brand.accent ?? null;
  const palette = brief.source.direction?.brand.palette ?? [];
  const shots: ReelSceneInput[] = [];
  const captions: ReelCaptionInput[] = [];
  const motion: ReelMotionOverlay[] = [];
  const finalFrames = Math.round(total * REEL_FPS);
  const maximumTakes = Math.ceil(finalFrames / (5 * REEL_FPS));
  const cuts = cinematic
    ? Array.from({ length: maximumTakes }, (_, index) => Math.round(finalFrames * (index + 1) / maximumTakes))
    : ranges.map((range, index) => index === ranges.length - 1 ? finalFrames : Math.round(range.sceneEnd * scale * REEL_FPS));
  let lastScene = -1;
  for (const [take, to] of cuts.entries()) {
    const from = cuts[take - 1] ?? 0;
    const seconds = (to - from) / REEL_FPS;
    const midpoint = (from + to) / (2 * REEL_FPS);
    const found = ranges.findIndex(range => range.sceneEnd * scale >= midpoint);
    const sceneIndex = found < 0 ? ranges.length - 1 : found;
    const scene = script.scenes[sceneIndex];
    const output = join(dir, "scena-" + (take + 1) + ".mp4");
    console.log("Genero ripresa sul computer", { take: take + 1, total: cuts.length });
    if (cinematic) {
      const base = cinematicClipPrompt(scene.visualBrief, script.scenes[sceneIndex - 1]?.visualBrief, take === 0, script.continuity, palette, script.visualTreatment);
      const prompt = sceneIndex === lastScene ? base + " Continue the physical action from a different framing, with the same props and lighting." : base;
      const seed = createHash("sha256").update(prompt).digest().readUInt32LE(0);
      await renderLocalShot(prompt, seconds, seed, output);
    } else if (cartoon) {
      await renderLocalCartoon(localMotionShot(scene.voiceover, scene.visualBrief), palette, seconds, output);
    } else {
      await renderLocalMotion(scene.voiceover, scene.visualBrief, palette, seconds, output, checkinExample);
    }
    await assertCinematicMotion(output, seconds);
    shots.push({ videoPath: output, durationSeconds: seconds });
    lastScene = sceneIndex;
  }

  let previousCut = 0;
  for (const [index, scene] of script.scenes.entries()) {
    const speech = ranges[index];
    const end = index === ranges.length - 1 ? total : Math.round(speech.sceneEnd * scale * REEL_FPS) / REEL_FPS;
    const sceneSeconds = end - previousCut;
    const cues = timeCaptionCues(splitCaptionCues(scene.voiceover), (speech.end - speech.start) * scale, 0);
    const upperCaptions = checkinExample && !cinematic && localMotionShot(scene.voiceover, scene.visualBrief) === "key";
    for (const cue of cues) {
      const start = speech.start * scale + cue.start;
      const stop = Math.min(end, speech.start * scale + cue.end);
      if (stop <= start) continue;
      const pngPath = join(dir, "sub-" + captions.length + ".png");
      await writeFile(pngPath, await renderCaptionPng(cue.text, { accentColor: accent ?? undefined, accentWord: scene.accentWord ?? undefined, upper: upperCaptions }));
      captions.push({ pngPath, start, end: stop });
    }
    if (motion.length < 3 && validMotionDirection(scene.motion)) {
      const at = sceneSeconds * scene.motion.at;
      const frames = Math.floor(Math.min(1, end - previousCut - at - 0.12) * REEL_FPS);
      if (frames >= 12) {
        const sample = "motion-" + index + "-";
        const overlay = await renderMotionFrames(scene.motion, accent, REEL_WIDTH, REEL_HEIGHT, frames, (frame, bytes) =>
          writeFileSync(join(dir, sample + frame + ".png"), bytes));
        motion.push({ ...overlay, pngPattern: join(dir, sample + "%d.png"), start: previousCut + at, frames });
      }
    }
    previousCut = end;
  }

  const output = join(dir, "reel.mp4");
  await renderReel({ scenes: shots, captions, motion, audioPath: audio, loudnorm: mix, outputPath: output }, { timeoutMs: 480_000 });
  const probe = await probeReel(output);
  const loudness = await measureLoudness(output);
  const errors = [...reelTechnicalQa(probe, total).errors, ...loudnessQa(loudness)];
  if (reelOutputDurationOutOfRange(probe.videoDurationSeconds ?? probe.durationSeconds, duration)) errors.push("REEL_DURATION_OUT_OF_POLICY");
  if (errors.length) throw new Error("Controllo tecnico del file fallito: " + errors.join(", "));
  await extractFrame(output, 0.8, join(dir, "copertina.png"));
  await writeFile(join(dir, "verifica.json"), JSON.stringify({
    duration: probe.durationSeconds, width: probe.width, height: probe.height,
    loudnessLufs: loudness.integratedLufs, truePeakDb: loudness.truePeakDb, durationPolicy: duration,
    longestDetectedPauseSeconds: pause, narration: "Kokoro if_sara",
    video: cinematic ? "Wan2.1 T2V 1.3B" : cartoon ? "Cartone 2D locale" : "Blender Eevee 3D", apiCostUsd: 0,
    status: "REVIEW_REQUIRED", caption: script.caption, hashtags: script.hashtags,
  }, null, 2));
  console.log("Reel da rivedere: " + output);
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : "Generazione locale non riuscita");
  process.exitCode = 1;
});
