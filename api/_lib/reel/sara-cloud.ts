import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
// The Emscripten package ships a JS entry and a separate language-data file.
// @ts-expect-error Upstream package has no TypeScript declaration.
import createEspeak from "@echogarden/espeak-ng-emscripten";
import { env, InferenceSession, Tensor } from "onnxruntime-web/wasm";

const root = "https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX/resolve/1939ad2a8e416c0acfeecc08a694d14ef25f2231/";
const rate = 24_000;
let engine: Promise<Awaited<ReturnType<typeof load>>> | undefined;

async function weights(path: string, size: number, sha?: string) {
  const expected = (bytes: Uint8Array) => bytes.length === size
    && (!sha || createHash("sha256").update(bytes).digest("hex") === sha);
  if (!process.env.VERCEL && process.env.REEL_KOKORO_TEST_ASSETS) {
    const bytes = await readFile(join(process.env.REEL_KOKORO_TEST_ASSETS, basename(path)));
    if (!expected(bytes)) throw new Error("REEL_SARA_CLOUD_ASSETS");
    return bytes;
  }
  const response = await fetch(root + path, { signal: AbortSignal.timeout(165_000) });
  if (!response.ok || !response.body) throw new Error("REEL_SARA_CLOUD_ASSETS");
  const bytes = new Uint8Array(size);
  const reader = response.body.getReader();
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > size) throw new Error("REEL_SARA_CLOUD_ASSETS");
      bytes.set(value, offset);
      offset += value.length;
    }
  } finally { await reader.cancel().catch(() => undefined); }
  if (offset !== size || !expected(bytes))
    throw new Error("REEL_SARA_CLOUD_ASSETS");
  return bytes;
}

async function load() {
  env.wasm.numThreads = 1;
  const [model, voice, tokenizer] = await Promise.all([
    weights("onnx/model_quantized.onnx", 92_361_116, "fbae9257e1e05ffc727e951ef9b9c98418e6d79f1c9b6b13bd59f5c9028a1478"),
    weights("voices/if_sara.bin", 522_240, "409b69248798fcdc2542330c76953d230710f19b057e59cb82fdc3c4cf71265c"),
    weights("tokenizer.json", 3497, "77a02c8e164413299b4b4c403b14f8e0e1c1b727db4d46a09d6327b861060a34"),
  ]);
  const module = await createEspeak() as { eSpeakNGWorker: new () => {
    set_voice(name: string, locale: string): void;
    synthesize_ipa(text: string): { code: number; ipa: string };
  } };
  const phonemes = new module.eSpeakNGWorker();
  phonemes.set_voice("it", "it");
  return {
    session: await InferenceSession.create(model, { executionProviders: ["wasm"] }),
    embedding: new Float32Array(voice.buffer),
    vocab: (JSON.parse(new TextDecoder().decode(tokenizer)) as { model: { vocab: Record<string, number> } }).model.vocab,
    phonemes,
  };
}

/** Kokoro runs in this function's CPU. Only public, digest-checked assets leave for the CDN. */
export async function synthesizeSaraInWorker(lines: string[], pace = 1) {
  engine ??= load().catch((error: unknown) => { engine = undefined; throw error; });
  const { session, embedding, vocab, phonemes } = await engine;
  const chunks: Float32Array[] = [];
  for (const line of lines) {
    const phonetic = phonemes.synthesize_ipa(line);
    if (phonetic.code !== 0 || !phonetic.ipa) throw new Error("REEL_SARA_CLOUD_TEXT");
    const phones = phonetic.ipa.trim().replace(/\s+/gu, " ").replaceAll("ɪ", "i").replaceAll("ʊ", "u").replaceAll("puˈɔi", "pwˈɔj");
    const tokens = [...phones].map((letter) => vocab[letter]).filter((id) => Number.isInteger(id));
    if (!tokens.length || tokens.length >= 510) throw new Error("REEL_SARA_CLOUD_TEXT");
    const input = BigInt64Array.from([0, ...tokens, 0].map(BigInt));
    const style = embedding.slice(tokens.length * 256, (tokens.length + 1) * 256);
    const result = await session.run({
      input_ids: new Tensor("int64", input, [1, input.length]),
      style: new Tensor("float32", style, [1, 256]),
      speed: new Tensor("float32", new Float32Array([pace]), [1]),
    });
    const audio = Object.values(result)[0]?.data;
    if (!(audio instanceof Float32Array) || audio.length < 400 || audio.length > rate * 30)
      throw new Error("REEL_SARA_CLOUD_AUDIO");
    let start = 0;
    let end = audio.length;
    while (start < end && Math.abs(audio[start]) < .008) start++;
    while (end > start && Math.abs(audio[end - 1]) < .008) end--;
    if (end === start) throw new Error("REEL_SARA_CLOUD_AUDIO");
    chunks.push(audio.slice(Math.max(start - 400, 0), Math.min(end + 900, audio.length)), new Float32Array(4800));
  }
  const length = chunks.reduce((sum, chunk) => sum + chunk.length * 2, 0);
  const wav = Buffer.alloc(44 + length);
  wav.write("RIFF"); wav.writeUInt32LE(length + 36, 4); wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write("data", 36); wav.writeUInt32LE(length, 40);
  let offset = 44;
  for (const chunk of chunks) for (const sample of chunk) {
    wav.writeInt16LE(Math.round(Math.min(1, Math.max(-1, sample)) * 32767), offset);
    offset += 2;
  }
  return wav;
}
