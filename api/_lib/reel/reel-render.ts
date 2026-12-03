import { REEL_HEIGHT, REEL_WIDTH } from "./reel-captions.js";
import { runMediaBinary } from "./media-binaries.js";
import type { ReelMotionOverlay } from "./reel-motion.js";
import { MIN_NATURAL_REEL_TEMPO } from "./reel-duration.js";

/**
 * Deterministic assembly of video shots or editorial stills,
 * burned-in caption overlays, narration audio, H.264 High + AAC, 1080x1920, 30 fps, faststart.
 * Uses only filters available in FFmpeg 4.1 (zoompan, fade, concat, overlay, apad, loudnorm, atempo).
 * Audio is normalised for social playback (two-pass loudnorm, -14 LUFS, true peak -1.5 dBTP).
 */
export type ReelSceneInput = ({ imagePath: string } | { videoPath: string }) & { durationSeconds: number };
export type ReelCaptionInput = { pngPath: string; start: number; end: number };
export type ReelRenderInput = {
  scenes: ReelSceneInput[];
  captions: ReelCaptionInput[];
  motion?: ReelMotionOverlay[];
  audioPath: string;
  outputPath: string;
  fps?: number;
  /** Complete loudnorm filter (second pass, from measureLoudness). Omitted = audio left as is. */
  loudnorm?: string;
};

export const REEL_FPS = 30;
export const REEL_MIN_SECONDS = 3;
export const REEL_MAX_SECONDS = 90;

function seconds(value: number) {
  return Number(value.toFixed(3));
}

export function reelTotalSeconds(scenes: ReelSceneInput[]) {
  return seconds(scenes.reduce((sum, scene) => sum + scene.durationSeconds, 0));
}

export function validateReelRenderInput(input: ReelRenderInput) {
  if (!input.scenes.length || input.scenes.length > 12) throw new Error("REEL_SCENES_INVALID");
  if (input.scenes.some((scene) => !Number.isFinite(scene.durationSeconds) || scene.durationSeconds < 0.9 || scene.durationSeconds > ("videoPath" in scene ? 30 : 20))) throw new Error("REEL_SCENE_DURATION_INVALID");
  const total = reelTotalSeconds(input.scenes);
  if (total < REEL_MIN_SECONDS || total > REEL_MAX_SECONDS) throw new Error("REEL_DURATION_INVALID");
  if (input.captions.length > 80) throw new Error("REEL_CAPTIONS_INVALID");
  if (input.captions.some((caption) => !(caption.end > caption.start) || caption.start < 0 || caption.end > total + 0.5)) throw new Error("REEL_CAPTION_TIMING_INVALID");
  if ((input.motion?.length ?? 0) > 3 || input.motion?.some((overlay) => !Number.isInteger(overlay.frames) || overlay.frames < 1
      || overlay.frames > 60 || !Number.isInteger(overlay.x) || !Number.isInteger(overlay.y) || !Number.isFinite(overlay.start)
      || overlay.start < 0 || overlay.start + overlay.frames / (input.fps ?? REEL_FPS) > total + 0.1))
    throw new Error("REEL_MOTION_TIMING_INVALID");
}

export function buildReelFfmpegArgs(input: ReelRenderInput): string[] {
  validateReelRenderInput(input);
  const fps = input.fps ?? REEL_FPS;
  const total = reelTotalSeconds(input.scenes);
  const cinematic = input.scenes.every((scene) => "videoPath" in scene);
  const args = ["-hide_banner", "-loglevel", "error", "-y"];
  for (const scene of input.scenes) args.push("-i", "videoPath" in scene ? scene.videoPath : scene.imagePath);
  const audioIndex = input.scenes.length;
  args.push("-i", input.audioPath);
  const captionBase = audioIndex + 1;
  for (const caption of input.captions) args.push("-i", caption.pngPath);
  const motionBase = captionBase + input.captions.length;
  for (const effect of input.motion ?? []) args.push("-framerate", String(fps), "-start_number", "0", "-i", effect.pngPattern);

  const filters: string[] = [];
  input.scenes.forEach((scene, index) => {
    const frames = Math.max(1, Math.round(scene.durationSeconds * fps));
    const motion = "videoPath" in scene
      ? `scale=${REEL_WIDTH}:${REEL_HEIGHT}:force_original_aspect_ratio=increase,crop=${REEL_WIDTH}:${REEL_HEIGHT},fps=${fps},eq=contrast=1.025:saturation=0.96`
      : stillMotion(index, frames, fps);
    const finalFade = index === input.scenes.length - 1 ? `,fade=t=out:st=${seconds(scene.durationSeconds - 0.2)}:d=0.2` : "";
    filters.push(`[${index}:v]${motion},trim=end_frame=${frames},setpts=PTS-STARTPTS,setsar=1,format=yuv420p${finalFade}[v${index}]`);
  });
  filters.push(`${input.scenes.map((_, index) => `[v${index}]`).join("")}concat=n=${input.scenes.length}:v=1:a=0[base0]`);
  let last = "base0";
  for (const [index, effect] of (input.motion ?? []).entries()) {
    const next = `motion${index}`;
    const end = effect.start + effect.frames / fps;
    filters.push(`[${motionBase + index}:v]format=rgba,setpts=PTS-STARTPTS+${seconds(effect.start)}/TB[effect${index}]`);
    filters.push(`[${last}][effect${index}]overlay=${effect.x}:${effect.y}:eof_action=pass:repeatlast=0:enable='gte(t,${seconds(effect.start)})*lt(t,${seconds(end)})'[${next}]`);
    last = next;
  }
  input.captions.forEach((caption, index) => {
    const next = `cap${index}`;
    filters.push(`[${last}][${captionBase + index}:v]overlay=0:0:enable='between(t,${seconds(caption.start)},${seconds(caption.end)})'[${next}]`);
    last = next;
  });
  filters.push(`[${last}]format=yuv420p[vout]`);
  const voiceLabel = cinematic && input.scenes.length >= 3 ? "voice" : "aout";
  filters.push(`[${audioIndex}:a]${input.loudnorm ? `${input.loudnorm},` : ""}aresample=48000,apad,atrim=0:${total}[${voiceLabel}]`);
  if (voiceLabel === "voice") {
    // A restrained sound bridge starts just before the cut into the central beat.
    // Both streams are padded to the same length so FFmpeg 4.1 keeps a constant mix gain.
    const beat = input.scenes.slice(0, Math.floor(input.scenes.length / 2)).reduce((sum, scene) => sum + scene.durationSeconds, 0);
    const delayMs = Math.round((beat - 0.18) * 1000);
    filters.push(`anoisesrc=r=48000:d=0.38:c=pink:s=27,highpass=f=180,lowpass=f=1100,afade=t=in:d=0.16,afade=t=out:st=0.17:d=0.21,volume=-32dB,adelay=${delayMs},apad,atrim=0:${total}[bridge]`);
    filters.push("[voice][bridge]amix=inputs=2:duration=first:dropout_transition=0,volume=2[aout]");
  }

  args.push(
    "-filter_complex", filters.join(";"),
    "-map", "[vout]", "-map", "[aout]",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-profile:v", "high", "-level", "4.1", "-pix_fmt", "yuv420p", "-r", String(fps),
    "-c:a", "aac", "-b:a", "160k", "-ac", "2", "-ar", "48000",
    "-t", String(total),
    "-movflags", "+faststart",
    input.outputPath,
  );
  return args;
}

function stillMotion(index: number, frames: number, fps: number) {
  const progress = `(0.5-0.5*cos(PI*on/${frames}))`;
  const moves = [
    { zoom: `1.03+0.12*${progress}`, x: "0.5", y: "0.46" },
    { zoom: "1.14", x: `0.18+0.64*${progress}`, y: "0.5" },
    { zoom: `1.17-0.12*${progress}`, x: "0.5", y: "0.55" },
    { zoom: "1.14", x: "0.55", y: `0.2+0.6*${progress}` },
  ];
  const { zoom, x, y } = moves[index % moves.length];
  return `scale=${REEL_WIDTH * 2}:${REEL_HEIGHT * 2}:force_original_aspect_ratio=increase,crop=${REEL_WIDTH * 2}:${REEL_HEIGHT * 2},`
    + `zoompan=z='${zoom}':x='(iw-iw/zoom)*(${x})':y='(ih-ih/zoom)*(${y})':d=${frames}:s=${REEL_WIDTH}x${REEL_HEIGHT}:fps=${fps}`;
}

/** Adjusts the narration tempo without changing pitch. */
export async function changeAudioTempo(inputPath: string, outputPath: string, tempo: number) {
  if (!(tempo >= MIN_NATURAL_REEL_TEMPO && tempo <= 1.25)) throw new Error("REEL_TEMPO_INVALID");
  const result = await runMediaBinary("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-i", inputPath, "-filter:a", `atempo=${tempo.toFixed(4)}`, "-c:a", "libmp3lame", "-b:a", "128k", outputPath], { timeoutMs: 60_000 });
  if (result.code !== 0) throw new Error(`REEL_TEMPO_FAILED: ${result.stderrTail.slice(-200)}`);
}

export async function renderReel(input: ReelRenderInput, options: { timeoutMs?: number } = {}) {
  const args = buildReelFfmpegArgs(input);
  const result = await runMediaBinary("ffmpeg", args, { timeoutMs: options.timeoutMs ?? 240_000 });
  if (result.code !== 0) throw new Error(`REEL_RENDER_FAILED: ${result.stderrTail.split("\n").filter(Boolean).slice(-3).join(" | ").slice(0, 400)}`);
  return { durationMs: result.durationMs, totalSeconds: reelTotalSeconds(input.scenes) };
}

/** Extracts a still (cover / visual QA frame) at a timestamp. */
export async function extractFrame(videoPath: string, atSeconds: number, outputPath: string) {
  const result = await runMediaBinary("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-ss", String(seconds(atSeconds)), "-i", videoPath, "-frames:v", "1", outputPath], { timeoutMs: 30_000 });
  if (result.code !== 0) throw new Error("REEL_FRAME_EXTRACT_FAILED");
}

/**
 * Avatar Reel assembly: the provider's talking-head video (any aspect) is scaled and
 * centre-cropped to 1080x1920, caption overlays are burned in, the audio is normalised with
 * the same two-pass loudnorm, and the result is cut to `durationSeconds`.
 */
export type AvatarReelRenderInput = { videoPath: string; durationSeconds: number; captions: ReelCaptionInput[]; outputPath: string; fps?: number; loudnorm?: string };

export function buildAvatarReelFfmpegArgs(input: AvatarReelRenderInput): string[] {
  const total = seconds(input.durationSeconds);
  if (!(total >= REEL_MIN_SECONDS && total <= REEL_MAX_SECONDS)) throw new Error("REEL_DURATION_INVALID");
  if (input.captions.length > 80 || input.captions.some((caption) => !(caption.end > caption.start) || caption.start < 0 || caption.end > total + 0.5)) throw new Error("REEL_CAPTION_TIMING_INVALID");
  const fps = input.fps ?? REEL_FPS;
  const args = ["-hide_banner", "-loglevel", "error", "-y", "-i", input.videoPath];
  for (const caption of input.captions) args.push("-i", caption.pngPath);
  const filters = [`[0:v]scale=${REEL_WIDTH}:${REEL_HEIGHT}:force_original_aspect_ratio=increase,crop=${REEL_WIDTH}:${REEL_HEIGHT},setsar=1,fps=${fps},tpad=stop_mode=clone:stop_duration=1,format=yuv420p[base0]`];
  let last = "base0";
  input.captions.forEach((caption, index) => {
    const next = `cap${index}`;
    filters.push(`[${last}][${index + 1}:v]overlay=0:0:enable='between(t,${seconds(caption.start)},${seconds(caption.end)})'[${next}]`);
    last = next;
  });
  filters.push(`[${last}]format=yuv420p[vout]`);
  filters.push(`[0:a]${input.loudnorm ? `${input.loudnorm},` : ""}aresample=48000,apad,atrim=0:${total}[aout]`);
  args.push(
    "-filter_complex", filters.join(";"),
    "-map", "[vout]", "-map", "[aout]",
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "21", "-profile:v", "high", "-level", "4.1", "-pix_fmt", "yuv420p", "-r", String(fps),
    "-c:a", "aac", "-b:a", "160k", "-ac", "2", "-ar", "48000",
    "-t", String(total),
    "-movflags", "+faststart",
    input.outputPath,
  );
  return args;
}

export async function renderAvatarReel(input: AvatarReelRenderInput, options: { timeoutMs?: number } = {}) {
  const result = await runMediaBinary("ffmpeg", buildAvatarReelFfmpegArgs(input), { timeoutMs: options.timeoutMs ?? 240_000 });
  if (result.code !== 0) throw new Error(`REEL_RENDER_FAILED: ${result.stderrTail.split("\n").filter(Boolean).slice(-3).join(" | ").slice(0, 400)}`);
  return { durationMs: result.durationMs, totalSeconds: seconds(input.durationSeconds) };
}

/** Copies the first `durationSeconds` of a (possibly remote, signed) video, re-encoded to a safe MP4. */
export async function trimVideo(source: string, durationSeconds: number, outputPath: string) {
  const result = await runMediaBinary("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-t", String(seconds(durationSeconds)), "-i", source,
    "-vf", "scale='min(1080,iw)':-2", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart", outputPath], { timeoutMs: 240_000 });
  if (result.code !== 0) throw new Error(`AVATAR_TRIM_FAILED: ${result.stderrTail.slice(-300)}`);
}
