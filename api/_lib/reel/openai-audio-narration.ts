import { narrationWords } from "./openai-tts.js";

export const CORAL_NARRATION_MODEL = "gpt-audio-1.5";
export const CORAL_NARRATION_VOICE = "coral";
export const CORAL_VOICE_RESERVE_USD = 0.075;

export async function synthesizeCoralNarration(input: { apiKey: string; text: string; targetSeconds: number; fetcher?: typeof fetch }) {
  if (input.text.trim().length < 20 || input.text.length > 2000) throw new Error("REEL_TTS_INPUT_INVALID");
  const directions = [
    "Registra una lettura in italiano madrelingua standard, come un messaggio vocale a una persona che hai davanti. Leggi il testo dell'utente parola per parola e restituisci soltanto quella registrazione.",
    "Intonazione colloquiale. Apri le domande con curiosità, appoggia la voce sulle parole che spiegano il gesto e lascia scendere il tono a fine pensiero. Fai sentire le doppie e gli accenti italiani. Lega articolo e nome, verbo e complemento. Usa pause brevi fra pensieri, con respiro discreto. Recita con semplicità, senza tono da spot, stacchi artificiali o musica.",
    `Punta a circa ${input.targetSeconds} secondi, dando la precedenza alla cadenza naturale. Mantieni tutte le parole del testo nell'ordine indicato.`,
  ].join(" ");
  const response = await (input.fetcher ?? fetch)("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { authorization: `Bearer ${input.apiKey}`, "content-type": "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(90_000),
    body: JSON.stringify({ model: CORAL_NARRATION_MODEL, modalities: ["text", "audio"], audio: { voice: CORAL_NARRATION_VOICE, format: "wav" },
      max_completion_tokens: 1100, messages: [{ role: "system", content: directions }, { role: "user", content: input.text }] }),
  });
  if (!response.ok) throw new Error(`OPENAI_CORAL_HTTP_${response.status}`);
  const result = await response.json() as { id?: string; choices?: Array<{ finish_reason?: string; message?: { audio?: { data?: string; transcript?: string } } }>; usage?: {
    prompt_tokens?: number; completion_tokens?: number; completion_tokens_details?: { audio_tokens?: number };
  } };
  const choice = result.choices?.[0];
  const spoken = choice?.message?.audio;
  if (!spoken?.data) throw new Error("REEL_CORAL_AUDIO_MISSING");
  const audio = Buffer.from(spoken.data, "base64");
  if (audio.length < 2000 || audio.length > 5_000_000 || audio.toString("ascii", 0, 4) !== "RIFF" || audio.toString("ascii", 8, 12) !== "WAVE")
    throw new Error("REEL_CORAL_AUDIO_INVALID");
  const inputTokens = result.usage?.prompt_tokens ?? null;
  const outputTokens = result.usage?.completion_tokens ?? null;
  const audioTokens = result.usage?.completion_tokens_details?.audio_tokens;
  const measured = inputTokens !== null && outputTokens !== null && typeof audioTokens === "number";
  const costUsd = measured ? Number(((inputTokens * 2.5 + audioTokens * 64 + Math.max(0, outputTokens - audioTokens) * 10) / 1_000_000).toFixed(6)) : CORAL_VOICE_RESERVE_USD;
  return {
    value: { audio, mimeType: "audio/wav" as const, model: CORAL_NARRATION_MODEL, voice: CORAL_NARRATION_VOICE,
      matchedScript: choice?.finish_reason === "stop" && narrationWords(spoken.transcript ?? "") === narrationWords(input.text) },
    usage: [{ operation: "REEL_TTS", model: CORAL_NARRATION_MODEL, inputTokens, outputTokens, costUsd,
      metadata: { provider_request_id: result.id, cost_basis: measured ? "OPENAI_AUDIO_TOKENS" : "RESERVED_UPPER_ESTIMATE" } }],
  };
}
