import { openAiErrorDetail } from "./openai-access.js";
/**
 * Generic (non-cloned) Italian narration through OpenAI TTS. Voice cloning of the owner is a
 * separate, consent-gated provider track and is never simulated here.
 */
export const REEL_TTS_MODEL = process.env.OPENAI_TTS_MODEL?.trim() || "gpt-4o-mini-tts-2025-12-15";
export const REEL_TTS_VOICE = process.env.OPENAI_TTS_VOICE?.trim() || "marin";

export function narrationWords(text: string) {
  return text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replace(/['’]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

export function narrationDirection(tone?: string | null) {
  return [
    "Leggi il testo esattamente, in italiano parlato. Immagina di spiegare una cosa utile a una sola persona, vicino al microfono.",
    "Fai una sola lettura continua. Lega articolo, preposizione e parola successiva. Respira al cambio di pensiero. Mantieni le pause tra 0,2 e 0,6 secondi, anche tra scene. Sottolinea solo le parole che portano un'informazione nuova.",
    "Usa accenti tonici italiani e alterna il ritmo: apri con curiosità, fai scorrere i collegamenti e appoggia la voce sulla conclusione del ragionamento. Lascia che l'intonazione resti aperta se il pensiero continua e si posi solo quando si chiude. Mantieni la stessa persona e distanza dal microfono. Evita voce da annuncio, pause a ogni virgola, musica o parole aggiunte.",
    tone ? `Tono editoriale: ${tone.slice(0, 250)}.` : "",
  ].filter(Boolean).join(" ");
}
/**
 * Official gpt-4o-mini-tts rates (developers.openai.com/api/docs/models/gpt-4o-mini-tts, verified
 * 2026-11-15): text input $0.60 / 1M tokens, audio output $12 / 1M tokens. The speech endpoint
 * does not return usage, so audio tokens are estimated from the measured duration
 * (about 1,250 audio tokens per minute = $0.015/min) and text tokens from characters / 4.
 */
export const TTS_RATES = Object.freeze({ textInputPerMillion: 0.6, audioOutputPerMillion: 12, audioTokensPerMinute: 1250, verifiedAt: "2026-11-15" });
export const TTS_ESTIMATED_USD_PER_MINUTE = (TTS_RATES.audioTokensPerMinute * TTS_RATES.audioOutputPerMillion) / 1_000_000;
export const TTS_COST_BASIS = "OFFICIAL_RATES_ESTIMATED_TOKENS_FROM_DURATION";

const PRE_CONNECTION_ERRORS = new Set(["EAI_AGAIN", "ENOTFOUND", "ECONNREFUSED", "UND_ERR_CONNECT_TIMEOUT"]);

function failedBeforeConnection(error: unknown) {
  const cause = error instanceof Error ? error.cause : null;
  return Boolean(cause && typeof cause === "object" && "code" in cause && PRE_CONNECTION_ERRORS.has(String(cause.code)));
}

export function estimateTtsCostUsd(seconds: number, characters = 0) {
  const audio = (Math.max(seconds, 0) / 60) * TTS_ESTIMATED_USD_PER_MINUTE;
  const text = (Math.ceil(Math.max(characters, 0) / 4) * TTS_RATES.textInputPerMillion) / 1_000_000;
  return Number((audio + text).toFixed(6));
}

export function fixedNarrationSpeed(targetSeconds: number, previousSeconds?: number) {
  if (!previousSeconds || !Number.isFinite(previousSeconds)) return 1.06;
  return Math.min(1.35, Math.max(0.85, Number((previousSeconds / targetSeconds).toFixed(2))));
}

export async function synthesizeNarration(input: { apiKey: string; text: string; tone?: string | null; targetSeconds?: number; previousSeconds?: number; fetcher?: typeof fetch }) {
  const text = input.text.split(/\r?\n/).map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n\n");
  if (text.length < 20 || text.length > 4000) throw new Error("REEL_TTS_INPUT_INVALID");
  const timing = input.targetSeconds
    ? ` Completa tutte le parole in circa ${input.targetSeconds} secondi, con cadenza da conversazione e pause brevi, anche quando cambi argomento.`
    : "";
  const request = () => (input.fetcher ?? fetch)("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: { authorization: `Bearer ${input.apiKey}`, "content-type": "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(90_000),
    body: JSON.stringify({
      model: REEL_TTS_MODEL,
      voice: REEL_TTS_VOICE,
      input: text,
      instructions: narrationDirection(input.tone) + timing,
      ...(input.targetSeconds ? { speed: fixedNarrationSpeed(input.targetSeconds, input.previousSeconds) } : {}),
      response_format: "mp3",
    }),
  });
  let response: Response;
  try {
    response = await request();
  } catch (error) {
    if (!failedBeforeConnection(error)) throw new Error("OPENAI_TTS_TRANSPORT_UNCERTAIN");
    // Retry once only when the connection itself failed, before the request could be sent.
    try { response = await request(); }
    catch (retryError) {
      throw new Error(failedBeforeConnection(retryError) ? "OPENAI_TTS_CONNECT_FAILED" : "OPENAI_TTS_TRANSPORT_UNCERTAIN");
    }
  }
  if (!response.ok) throw new Error(`OPENAI_TTS_HTTP_${response.status}: ${await openAiErrorDetail(response)}`);
  const buffer = await response.arrayBuffer().catch(() => { throw new Error("OPENAI_TTS_TRANSPORT_UNCERTAIN"); });
  const audio = new Uint8Array(buffer);
  if (audio.byteLength < 2_000) throw new Error("OPENAI_TTS_EMPTY_AUDIO");
  return { audio, mimeType: "audio/mpeg" as const, model: REEL_TTS_MODEL, voice: REEL_TTS_VOICE, requestId: response.headers.get("x-request-id") };
}
