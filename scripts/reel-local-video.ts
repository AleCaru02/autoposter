import { writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

const COMFY = "http://127.0.0.1:8188";
const FPS = 16;

export async function renderLocalShot(prompt: string, seconds: number, seed: number, output: string) {
  const frames = Math.ceil(seconds * FPS / 4) * 4 + 1;
  const graph = {
    "1": { class_type: "UNETLoader", inputs: { unet_name: "wan2.1_t2v_1.3B_bf16.safetensors", weight_dtype: "default" } },
    "2": { class_type: "ModelSamplingSD3", inputs: { model: ["1", 0], shift: 8 } },
    "3": { class_type: "CLIPLoader", inputs: { clip_name: "umt5_xxl_fp8_e4m3fn_scaled.safetensors", type: "wan", device: "cpu" } },
    "4": { class_type: "VAELoader", inputs: { vae_name: "wan_2.1_vae.safetensors" } },
    "5": { class_type: "CLIPTextEncode", inputs: { text: prompt, clip: ["3", 0] } },
    "6": { class_type: "CLIPTextEncode", inputs: { text: "slideshow, still image, duplicate limbs, deformed hands, duplicate objects, text, logo, watermark, flicker, distorted motion", clip: ["3", 0] } },
    "7": { class_type: "EmptyHunyuanLatentVideo", inputs: { width: 480, height: 832, length: frames, batch_size: 1 } },
    "8": { class_type: "KSampler", inputs: { model: ["2", 0], seed, steps: 20, cfg: 6, sampler_name: "uni_pc", scheduler: "simple", positive: ["5", 0], negative: ["6", 0], latent_image: ["7", 0], denoise: 1 } },
    "9": { class_type: "VAEDecodeTiled", inputs: { samples: ["8", 0], vae: ["4", 0], tile_size: 256, overlap: 64, temporal_size: 16, temporal_overlap: 4 } },
    "10": { class_type: "CreateVideo", inputs: { images: ["9", 0], fps: FPS } },
    "11": { class_type: "SaveVideo", inputs: { video: ["10", 0], filename_prefix: "autoposter/shot", format: "mp4", codec: "h264" } },
  };

  const request = await fetch(COMFY + "/prompt", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ prompt: graph }),
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  const queued = await request.json() as { prompt_id?: string; node_errors?: Record<string, unknown> };
  if (!request.ok || !queued.prompt_id) {
    throw new Error("ComfyUI ha rifiutato il video locale. Controlla i nodi: " + Object.keys(queued.node_errors ?? {}).join(", "));
  }

  type Output = { filename: string; subfolder: string; type: string };
  type Job = { status?: { status_str?: string; completed?: boolean }; outputs?: Record<string, Record<string, Output[]>> };
  const id = queued.prompt_id;
  const deadline = Date.now() + 30 * 60_000;
  while (Date.now() < deadline) {
    await sleep(3500);
    const poll = await fetch(COMFY + "/history/" + encodeURIComponent(id), {
      redirect: "error", signal: AbortSignal.timeout(20_000),
    });
    if (!poll.ok) throw new Error("ComfyUI non restituisce lo stato della scena");
    const history = await poll.json() as Record<string, Job>;
    const job = history[id];
    if (job?.status?.status_str === "error") throw new Error("Generazione video locale fallita. Controlla il log di ComfyUI.");
    if (!job?.status?.completed) continue;

    const file = Object.values(job.outputs?.["11"] ?? {}).flat().find(item => item.filename?.endsWith(".mp4") && item.type === "output");
    if (!file) throw new Error("La scena generata non contiene un MP4");
    const query = new URLSearchParams({ filename: file.filename, subfolder: file.subfolder, type: file.type });
    const asset = await fetch(COMFY + "/view?" + query, {
      redirect: "error", signal: AbortSignal.timeout(60_000),
    });
    if (!asset.ok) throw new Error("Impossibile leggere il video dal computer");
    await writeFile(output, new Uint8Array(await asset.arrayBuffer()));
    return;
  }
  throw new Error("La generazione ha superato 30 minuti per una scena");
}

export async function checkLocalVideoRuntime() {
  const response = await fetch(COMFY + "/system_stats", { redirect: "error", signal: AbortSignal.timeout(3500) })
    .catch(() => undefined);
  if (!response?.ok) throw new Error("Avvia ComfyUI sul computer prima di generare le riprese");
}
