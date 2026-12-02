import assert from "node:assert/strict";
import { synthesizeNarration } from "../api/_lib/reel/openai-tts.js";

const script = "Test isolato della voce italiana, senza chiamate al provider.";
const fetchFailure = (code: string) => new TypeError("fetch failed", { cause: Object.assign(new Error("network fixture"), { code }) });
function fixture(attempts: Array<Error | Response>) {
  let calls = 0;
  const fetcher: typeof fetch = async (input, init) => {
    assert.equal(String(input), "https://api.openai.com/v1/audio/speech");
    assert.equal(init?.method, "POST");
    const result = attempts[calls++];
    assert.ok(result, "unexpected retry");
    if (result instanceof Error) throw result;
    return result;
  };
  return { fetcher, calls: () => calls };
}

const preConnect = fixture([fetchFailure("EAI_AGAIN"), new Response(new Uint8Array(2400), { headers: { "x-request-id": "tts-fixture" } })]);
const audio = await synthesizeNarration({ apiKey: "test-key", text: script, fetcher: preConnect.fetcher });
assert.equal(audio.audio.byteLength, 2400);
assert.equal(preConnect.calls(), 2);

const disconnected = fixture([fetchFailure("ECONNREFUSED"), fetchFailure("ENOTFOUND")]);
await assert.rejects(() => synthesizeNarration({ apiKey: "test-key", text: script, fetcher: disconnected.fetcher }), /OPENAI_TTS_CONNECT_FAILED/);
assert.equal(disconnected.calls(), 2);

const uncertain = fixture([fetchFailure("ECONNRESET")]);
await assert.rejects(() => synthesizeNarration({ apiKey: "test-key", text: script, fetcher: uncertain.fetcher }), /OPENAI_TTS_TRANSPORT_UNCERTAIN/);
assert.equal(uncertain.calls(), 1, "a possibly delivered request must never be repeated");

const limited = fixture([Response.json({ error: { code: "rate_limit_exceeded" } }, { status: 429 })]);
await assert.rejects(() => synthesizeNarration({ apiKey: "test-key", text: script, fetcher: limited.fetcher }), /OPENAI_TTS_HTTP_429/);
assert.equal(limited.calls(), 1);

console.log("Reel voice transport: PASS (one safe connection retry, no ambiguous retry)");
