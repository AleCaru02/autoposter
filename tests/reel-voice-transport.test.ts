import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { fixedNarrationSpeed, synthesizeNarration } from "../api/_lib/reel/openai-tts.js";
import { ITALIAN_NARRATION_MODEL, REALTIME_NARRATION_MODEL, reelUsesRealtimeVoice, synthesizeRealtimeNarration } from "../api/_lib/reel/openai-realtime-voice.js";
import { assessItalianNarration } from "../api/_lib/reel/reel-voice-comparison.js";
import { CORAL_NARRATION_MODEL, synthesizeCoralNarration } from "../api/_lib/reel/openai-audio-narration.js";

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

assert.equal(fixedNarrationSpeed(29), 1.06);
assert.equal(fixedNarrationSpeed(29, 24), 0.85);
assert.equal(fixedNarrationSpeed(29, 85), 1.35);
await synthesizeNarration({ apiKey: "test-key", text: script, targetSeconds: 29, previousSeconds: 35, fetcher: async (_url, init) => {
  const body = JSON.parse(String(init?.body));
  assert.equal(body.input, script, "timing recovery keeps the same narration");
  assert.equal(body.speed, 1.21);
  assert.match(body.instructions, /circa 29 secondi/);
  return new Response(new Uint8Array(2400));
} });

const disconnected = fixture([fetchFailure("ECONNREFUSED"), fetchFailure("ENOTFOUND")]);
await assert.rejects(() => synthesizeNarration({ apiKey: "test-key", text: script, fetcher: disconnected.fetcher }), /OPENAI_TTS_CONNECT_FAILED/);
assert.equal(disconnected.calls(), 2);

const uncertain = fixture([fetchFailure("ECONNRESET")]);
await assert.rejects(() => synthesizeNarration({ apiKey: "test-key", text: script, fetcher: uncertain.fetcher }), /OPENAI_TTS_TRANSPORT_UNCERTAIN/);
assert.equal(uncertain.calls(), 1, "a possibly delivered request must never be repeated");

const limited = fixture([Response.json({ error: { code: "rate_limit_exceeded" } }, { status: 429 })]);
await assert.rejects(() => synthesizeNarration({ apiKey: "test-key", text: script, fetcher: limited.fetcher }), /OPENAI_TTS_HTTP_429/);
assert.equal(limited.calls(), 1);

const comparison = await assessItalianNarration("test-key", Uint8Array.of(1), Uint8Array.of(2), async (_url, init) => {
  const body = JSON.parse(String(init?.body));
  const tracks = body.messages[1].content.filter((part: { type: string }) => part.type === "input_audio");
  assert.equal(tracks.length, 2);
  assert.deepEqual(tracks.map((part: { input_audio: { data: string } }) => part.input_audio.data).sort(), ["AQ==", "Ag=="]);
  assert.doesNotMatch(JSON.stringify(body.messages), /Sara|Realtime/i, "the judge does not receive model labels");
  const winner = tracks[0].input_audio.data === "AQ==" ? "A" : "B";
  return Response.json({ choices: [{ message: { content: JSON.stringify({ winner, note: "Cadenza più scorrevole." }) } }],
    usage: { prompt_tokens: 720, completion_tokens: 40, prompt_tokens_details: { audio_tokens: 600 } } });
});
assert.equal(comparison.value.winner, "REALTIME");
assert.equal(comparison.value.costUsd, 0.0199);

assert.equal(reelUsesRealtimeVoice(undefined), true);
assert.equal(reelUsesRealtimeVoice("speech"), false);
async function realtimeFixture(transcript: string, italianDirection = false) {
  const socket = Object.assign(new EventEmitter(), {
    terminate() {},
    send(payload: string) {
      const request = JSON.parse(payload);
      assert.equal(request.response.input[0].content[0].text, script);
      assert.deepEqual(request.response.output_modalities, ["audio"]);
      assert.match(request.response.instructions, /in circa 28 secondi/);
      if (italianDirection) {
        assert.equal(request.response.audio.output.voice, "cedar");
        assert.match(request.response.instructions, /italiano madrelingua/);
        assert.equal(request.response.max_output_tokens, 1080);
      }
      queueMicrotask(() => {
        socket.emit("message", JSON.stringify({ type: "response.output_audio.delta", delta: Buffer.alloc(48_000).toString("base64") }));
        socket.emit("message", JSON.stringify({ type: "response.done", response: {
          status: "completed", output: [{ content: [{ type: "output_audio", transcript }] }],
          usage: { input_tokens: 110, output_tokens: 95, output_token_details: { audio_tokens: 90, text_tokens: 5 } },
        } }));
      });
    },
  });
  const result = synthesizeRealtimeNarration({ apiKey: "test-key", text: script, targetSeconds: 28, italianDirection, connect: (url) => {
    assert.equal(new URL(url).searchParams.get("model"), italianDirection ? ITALIAN_NARRATION_MODEL : REALTIME_NARRATION_MODEL);
    return socket;
  } });
  socket.emit("open");
  return result;
}
assert.equal((await realtimeFixture(script)).matchedScript, true);
assert.equal((await realtimeFixture("Testo diverso dal copione.")).matchedScript, false);
const italian = await realtimeFixture(script, true);
assert.equal(italian.matchedScript, true);
assert.equal(italian.usage.costUsd, 0.00632);

const coralWav = Buffer.alloc(2400);
coralWav.write("RIFF", 0);
coralWav.write("WAVE", 8);
const coral = await synthesizeCoralNarration({ apiKey: "test-key", text: script, targetSeconds: 31, fetcher: async (_url, init) => {
  const body = JSON.parse(String(init?.body));
  assert.equal(body.model, CORAL_NARRATION_MODEL);
  assert.equal(body.audio.voice, "coral");
  assert.equal(body.messages[1].content, script);
  return Response.json({ choices: [{ finish_reason: "stop", message: { audio: { data: coralWav.toString("base64"), transcript: script } } }],
    usage: { prompt_tokens: 200, completion_tokens: 690, completion_tokens_details: { audio_tokens: 680 } } });
} });
assert.equal(coral.value.matchedScript, true);
assert.equal(coral.usage[0].costUsd, 0.04412);

console.log("Reel voice transport: PASS (one safe connection retry, no ambiguous retry)");
