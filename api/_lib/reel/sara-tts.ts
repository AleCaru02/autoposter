export const SARA_NARRATION_MODEL = "fal-ai/kokoro/italian";
export const SARA_NARRATION_VOICE = "if_sara";
const USD_PER_CHARACTER = 0.02 / 1_000;
const MAX_AUDIO_BYTES = 16_000_000;

export function saraNarrationConfigured(env: Record<string, string | undefined>) {
  return Boolean(env.FAL_KEY?.trim());
}

export async function synthesizeSaraNarration(apiKey: string, text: string, fetcher: typeof fetch = fetch) {
  const characters = Array.from(text.trim()).length;
  if (!apiKey.trim()) throw new Error("REEL_SARA_NOT_CONFIGURED");
  if (characters === 0 || characters > 2_500) throw new Error("REEL_SARA_TEXT_INVALID");
  const response = await fetcher("https://fal.run/" + SARA_NARRATION_MODEL, {
    method: "POST",
    headers: {
      authorization: "Key " + apiKey.trim(),
      "content-type": "application/json",
      "x-fal-store-io": "0",
      "x-fal-request-start-timeout": "20",
      "x-app-fal-disable-fallback": "true",
    },
    body: JSON.stringify({ prompt: text.trim(), voice: SARA_NARRATION_VOICE, speed: 1 }),
    redirect: "error",
    signal: AbortSignal.timeout(45_000),
  });
  if (!response.ok) throw new Error("REEL_SARA_HTTP_" + response.status);
  const payload = (await response.json()) as { audio?: { url?: string } };
  const url = new URL(payload.audio?.url ?? "about:blank");
  if (url.protocol !== "https:" || url.port || url.username || url.password
      || !(url.hostname === "fal.media" || url.hostname.endsWith(".fal.media"))) {
    throw new Error("REEL_SARA_AUDIO_HOST_UNTRUSTED");
  }
  const download = await fetcher(url, { redirect: "error", signal: AbortSignal.timeout(25_000) });
  if (!download.ok || !download.body) throw new Error("REEL_SARA_AUDIO_UNAVAILABLE");
  const chunks: Uint8Array[] = [];
  const reader = download.body.getReader();
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > MAX_AUDIO_BYTES) throw new Error("REEL_SARA_AUDIO_TOO_LARGE");
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  const audio = Buffer.concat(chunks, length);
  if (audio.length < 44 || audio.toString("ascii", 0, 4) !== "RIFF" || audio.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("REEL_SARA_AUDIO_INVALID");
  }
  return {
    value: { audio, model: SARA_NARRATION_MODEL, voice: SARA_NARRATION_VOICE, mimeType: "audio/wav" as const },
    usage: [{
      operation: "REEL_TTS", model: SARA_NARRATION_MODEL, inputTokens: null, outputTokens: null,
      costUsd: Number((characters * USD_PER_CHARACTER).toFixed(5)),
      metadata: { voice: SARA_NARRATION_VOICE, characters, cost_basis: "FAL_LIST_PRICE_PER_CHARACTER", request_id: response.headers.get("x-fal-request-id") },
    }],
  };
}
