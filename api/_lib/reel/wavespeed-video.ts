const API = "https://api.wavespeed.ai/api/v3";
const SHOT_MODELS = [
  "wavespeed-ai/wan-2.2/t2v-720p-ultra-fast",
  "wavespeed-ai/wan-2.2/t2v-5b-720p",
] as const;
export const WAVESPEED_SHOT_COUNT = 6;
export const WAVESPEED_BRAND_MODEL = SHOT_MODELS[1];

export function wavespeedShot(index: number, videoModel?: typeof WAVESPEED_BRAND_MODEL) {
  return index === 0 && !videoModel
    ? { model: SHOT_MODELS[0], ceilingUsd: 0.16, length: 8 }
    : { model: SHOT_MODELS[1], ceilingUsd: 0.05, length: 5 };
}

export function wavespeedVisualCapUsd(videoModel?: typeof WAVESPEED_BRAND_MODEL) {
  return (videoModel ? 5 * WAVESPEED_SHOT_COUNT : 16 + 5 * (WAVESPEED_SHOT_COUNT - 1)) / 100;
}

type VideoResponse = { code?: number; data?: { id?: string; model_id?: string; currency?: string; discounted_price?: number; status?: string; outputs?: unknown[] } };

async function waveRequest(path: string, key: string, fetcher: typeof fetch, body?: object): Promise<VideoResponse["data"]> {
  const response = await fetcher(`${API}/${path}`, { method: body ? "POST" : "GET",
    headers: { authorization: `Bearer ${key}`, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined, redirect: "error", signal: AbortSignal.timeout(20_000),
  }).catch(() => { throw new Error("REEL_WAVESPEED_TRANSPORT"); });
  if (!response.ok) throw new Error(`REEL_WAVESPEED_HTTP_${response.status}`);
  const payload = await response.json() as VideoResponse;
  if (payload?.code !== 200 || !payload.data) throw new Error("REEL_WAVESPEED_RESPONSE_INVALID");
  return payload.data;
}

export async function submitWavespeedShot(key: string, index: number, prompt: string, fetcher: typeof fetch = fetch, videoModel?: typeof WAVESPEED_BRAND_MODEL) {
  const shot = wavespeedShot(index, videoModel);
  const input = {
    prompt, size: "720*1280",
    ...(index === 0 && !videoModel ? { duration: shot.length, negative_prompt: "static frame, subtitle, text, logo, warped hands" } : {}),
  };
  const quote = await waveRequest("model/price", key, fetcher, { model_id: shot.model, input });
  if (quote?.model_id !== shot.model || quote.currency !== "USD" || typeof quote.discounted_price !== "number"
      || !Number.isFinite(quote.discounted_price) || quote.discounted_price < 0 || quote.discounted_price > shot.ceilingUsd)
    throw new Error("REEL_CINEMATIC_QUOTE_CHANGED");
  // A submission with an uncertain result can already be billed. The caller never resubmits it.
  const data = await waveRequest(shot.model, key, fetcher, input);
  if (!data?.id || !/^[a-z0-9_-]{1,128}$/i.test(data.id)) throw new Error("REEL_WAVESPEED_JOB_INVALID");
  return { requestId: data.id, costUsd: quote.discounted_price };
}

export async function pollWavespeedShot(key: string, id: string, fetcher: typeof fetch = fetch) {
  if (!/^[a-z0-9_-]{1,128}$/i.test(id)) throw new Error("REEL_WAVESPEED_JOB_INVALID");
  const result = await waveRequest(`predictions/${id}/result`, key, fetcher);
  if (["created", "pending", "queued", "processing", "running"].includes(result?.status ?? "")) return null;
  if (result?.status !== "completed" || typeof result.outputs?.[0] !== "string") throw new Error("REEL_WAVESPEED_RENDER_FAILED");
  return result.outputs[0];
}
