import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runMediaBinary } from "../api/_lib/reel/media-binaries.js";
import { advanceRenderJob, ReelPipelineError, type ReelDeps, type RenderJob, type StoredArtifact } from "../api/_lib/reel/reel-pipeline.js";
import { countWords, normalizeDurationPolicy, planVoiceFit, resolveDurationPolicy, scriptTargets } from "../api/_lib/reel/reel-duration.js";
import { narrationText, scriptLengthInstructions, validateReelScript, type ReelScript, type ReelSource } from "../api/_lib/reel/reel-script.js";
import { breakPenalty, splitCaptionCues, wrapCaptionLines } from "../api/_lib/reel/reel-captions.js";
import { loudnessQa, parseLoudnormJson, reelLoudnessRepairGain } from "../api/_lib/reel/reel-probe.js";
import { classifyRenderError, enqueueReelJob, RENDER_FUNCTION_MAX_DURATION_SECONDS, RENDER_LEASE_SECONDS, renderRetryBackoffSeconds } from "../api/_lib/reel/render-jobs.js";
import { dispatchContinuation, MAX_CONTINUATION_HOPS, parseContinuationQuery, planContinuation } from "../api/_lib/reel/render-continuation.js";
import { EventEmitter } from "node:events";
import { synthesizeSaraNarration } from "../api/_lib/reel/sara-tts.js";
import { synthesizeRealtimeNarration } from "../api/_lib/reel/openai-realtime-voice.js";

const scriptExcerpt = "Guarda il dettaglio. È qui che cambia tutto.";
assert.equal(reelLoudnessRepairGain({ integratedLufs: -16.51, truePeakDb: -4.43 }), 2.51);
assert.equal(reelLoudnessRepairGain({ integratedLufs: -16.51, truePeakDb: -2 }), null);
async function realtimeFixture(transcript: string) {
  const socket = Object.assign(new EventEmitter(), { send(payload: string) {
    const event = JSON.parse(payload);
    assert.equal(event.type, "response.create");
    assert.equal(event.response.audio.output.voice, "marin");
    assert.deepEqual(event.response.output_modalities, ["audio"]);
    assert.equal(event.response.input[0].content[0].text, scriptExcerpt);
  }, terminate() {} });
  const spoken = synthesizeRealtimeNarration({ apiKey: "test-key", text: scriptExcerpt, connect: (url, options) => {
    assert.match(url, /model=gpt-realtime-2\.1-mini$/);
    assert.equal(options.followRedirects, false);
    return socket;
  } });
  socket.emit("open");
  socket.emit("message", JSON.stringify({ type: "response.output_audio.delta", delta: Buffer.alloc(48_000).toString("base64") }));
  socket.emit("message", JSON.stringify({ type: "response.done", response: { status: "completed", id: "response-test", output: [{ content: [{ type: "output_audio", transcript }] }],
    usage: { input_tokens: 100, output_tokens: 90, output_token_details: { audio_tokens: 80, text_tokens: 10 } } } }));
  return spoken;
}
const realtime = await realtimeFixture(scriptExcerpt);
assert.equal(Buffer.from(realtime.audio).toString("ascii", 0, 4), "RIFF");
assert.equal(Buffer.from(realtime.audio).readUInt32LE(24), 24_000);
assert.equal(realtime.matchedScript, true);
assert.equal(realtime.usage.costUsd, 0.001684);
assert.equal((await realtimeFixture("Guarda il dettaglio: qui cambia tutto, chiamaci subito.")).matchedScript, false);

// Adapter uses the approved preset, accepts only the expected WAV and keeps the key off the CDN request.
let saraCalls = 0;
const saraWav = Buffer.from(realtime.audio);
const sara = await synthesizeSaraNarration("test-key", scriptExcerpt, async (input, init) => {
  saraCalls += 1;
  if (saraCalls === 1) {
    assert.equal(String(input), "https://fal.run/fal-ai/kokoro/italian");
    assert.equal(new Headers(init?.headers).get("authorization"), "Key test-key");
    assert.deepEqual(JSON.parse(String(init?.body)), { prompt: scriptExcerpt, voice: "if_sara", speed: 1 });
    return Response.json({ audio: { url: "https://fal.media/files/sara.wav" } });
  }
  assert.equal(String(input), "https://fal.media/files/sara.wav");
  assert.equal(new Headers(init?.headers).get("authorization"), null);
  return new Response(new Uint8Array(saraWav));
});
assert.equal(sara.value.voice, "if_sara");
assert.equal(sara.value.mimeType, "audio/wav");
assert.equal(sara.usage[0].costUsd, Number((Array.from(scriptExcerpt).length * 0.00002).toFixed(5)));
await assert.rejects(synthesizeSaraNarration("test-key", scriptExcerpt, async () =>
  Response.json({ audio: { url: "https://fal.media.example/sara.wav" } })), /REEL_SARA_AUDIO_HOST_UNTRUSTED/);

// ---------- 2. Duration policy ----------
assert.deepEqual(resolveDurationPolicy({}), { minSeconds: 30, maxSeconds: 60, source: "DEFAULT" });
assert.deepEqual(resolveDurationPolicy({ profile: { minSeconds: 15, maxSeconds: 30 } }), { minSeconds: 30, maxSeconds: 30, source: "PROFILE" });
assert.deepEqual(resolveDurationPolicy({ content: { minSeconds: 30, maxSeconds: 60 }, profile: { minSeconds: 15, maxSeconds: 30 } }), { minSeconds: 30, maxSeconds: 60, source: "CONTENT" }, "content overrides profile");
assert.equal(normalizeDurationPolicy({ minSeconds: 29, maxSeconds: 40 }, "CONTENT"), null, "below 30 s is refused");
assert.equal(normalizeDurationPolicy({ minSeconds: 30, maxSeconds: 32 }, "CONTENT"), null, "span under 5 s is refused");
assert.equal(normalizeDurationPolicy({ minSeconds: "20", maxSeconds: 40 }, "CONTENT"), null);
const targets = scriptTargets({ minSeconds: 30, maxSeconds: 35 });
assert.deepEqual(targets, { minWords: 78, maxWords: 103, minScenes: 3, maxScenes: 5 });
assert.match(scriptLengthInstructions({ minSeconds: 30, maxSeconds: 35 }), /30-35 secondi.*tra 78 e 103 parole.*da 3 a 5 scene/s);

// The first real Reel (14/11/2026): 104 words, 52.8 s. It must now be caught before any image.
const realNarration = [
  "Prima di scegliere la formula locativa, apri una cartella. Non un portale.",
  "Per confrontare affitto breve, medio termine e 4+4, parti da ciò che sai davvero del tuo appartamento.",
  "Raccogli documenti, caratteristiche e dotazioni. Poi metti in chiaro i costi a carico della proprietà.",
  "Considera anche disponibilità e vincoli personali. E prepara foto aggiornate di ogni ambiente, degli affacci e dei dettagli da sistemare.",
  "L'affitto breve richiede calendario e organizzazione operativa. Il medio termine richiede disponibilità reale. Il 4+4 va valutato per un impegno più stabile.",
  "Gli adempimenti locali, contrattuali e fiscali vanno verificati sul caso specifico. Salva questo Reel prima della tua valutazione.",
];
const source: ReelSource = {
  profileName: "Il Tuo Property Manager", industry: "Property management", tone: null,
  topic: "Checklist per confrontare affitto breve, medio termine e 4+4",
  hook: "Prima di scegliere la formula locativa, apri una cartella. Non un portale.",
  caption: realNarration.join(" "), cta: "Salva questo Reel", visualBrief: null,
};
const brief = "Scrivania in legno chiaro con cartella blu aperta, luce naturale, atmosfera ordinata";
const longScript: ReelScript = { title: "Checklist", hook: source.hook!, scenes: realNarration.map((voiceover, index) => ({ voiceover, visualBrief: `${brief}. Inquadratura di prova della scena ${index + 1}.` })), cta: "Salva questo Reel", caption: "Checklist formule locative.", hashtags: [], coverText: "Checklist formule" };
assert.equal(countWords(narrationText(longScript)), 104);
assert.ok(validateReelScript(longScript, source, { minSeconds: 30, maxSeconds: 35 }).includes("REEL_SCRIPT_TOO_LONG"), "the 53 s script is rejected for 30–35 s");
assert.ok(!validateReelScript(longScript, source).includes("REEL_SCRIPT_TOO_LONG"), "the 53 s script fits the 30–60 s default");
const shortScript: ReelScript = { ...longScript, scenes: longScript.scenes.filter((_, index) => index !== 3) };
assert.deepEqual(validateReelScript(shortScript, source), [], `fitted script is valid (${countWords(narrationText(shortScript))} words)`);
const plannedSource: ReelSource = {
  ...source,
  direction: {
    editorial: { objective: "Educare", pillar: "Confronto", angle: "Checklist", intent: "INFORM", cta: "" },
    brand: { profileType: "PERSONAL_BRAND", palette: ["#184633"], accent: "#184633", fonts: [], visualStyle: null },
  },
};
assert.ok(validateReelScript(shortScript, plannedSource).includes("REEL_SCRIPT_EDITORIAL_CTA"), "a Reel cannot add a CTA the plan omits");
assert.deepEqual(validateReelScript({ ...shortScript, cta: "" }, plannedSource), []);

// Voice fit: keep, speed up slightly, pad, or block.
assert.deepEqual(planVoiceFit(30, { minSeconds: 20, maxSeconds: 40 }), { action: "OK", tailSeconds: 0.6 });
const speed = planVoiceFit(41.5, { minSeconds: 20, maxSeconds: 40 });
assert.equal(speed.action, "SPEED_UP");
assert.ok(speed.action === "SPEED_UP" && speed.tempo <= 1.12 && speed.expectedSeconds + speed.tailSeconds <= 40);
assert.equal(planVoiceFit(52.8, { minSeconds: 20, maxSeconds: 40 }).action, "BLOCK", "the real 52.8 s narration cannot be saved by a speed-up");
const padded = planVoiceFit(19.2, { minSeconds: 20, maxSeconds: 40 });
assert.deepEqual(padded, { action: "OK", tailSeconds: 0.8 });
const filled = planVoiceFit(18.9, { minSeconds: 20, maxSeconds: 40 });
assert.ok(filled.action === "SLOW_DOWN" && filled.expectedSeconds + filled.tailSeconds >= 20 && filled.tailSeconds <= 1);
assert.equal(planVoiceFit(17.8, { minSeconds: 20, maxSeconds: 40 }).action, "BLOCK");
assert.equal(planVoiceFit(12, { minSeconds: 20, maxSeconds: 40 }).action, "BLOCK");
const fixedPolicy = { minSeconds: 25, maxSeconds: 30 };
assert.deepEqual(planVoiceFit(29, fixedPolicy, 30), { action: "OK", tailSeconds: 1 });
assert.equal(planVoiceFit(25.5, fixedPolicy, 30).action, "BLOCK");
const slowed = planVoiceFit(28.1, fixedPolicy, 30);
assert.equal(slowed.action, "SLOW_DOWN", "a small tempo correction fills the narration without a long silent tail");
if ("tempo" in slowed) assert.ok(slowed.tempo >= 0.92 && slowed.tempo < 1);
assert.equal(planVoiceFit(23, fixedPolicy, 30).action, "BLOCK", "don't pad a substantially short reading");

// ---------- 4. Captions ----------
const cues = splitCaptionCues(realNarration.join(" "));
for (const cue of cues) {
  assert.ok(cue.length <= 44 || !cue.includes(" "), `cue too long: ${cue}`);
  const last = cue.split(" ").at(-1)!;
  assert.ok(breakPenalty(last) < 60, `cue ends on a weak word: "${cue}"`);
  const lines = wrapCaptionLines(cue);
  assert.ok(lines.length <= 2);
  if (lines.length === 2) assert.ok(breakPenalty(lines[0].split(" ").at(-1)!) < 60, `line ends on a weak word: "${lines[0]}"`);
}
assert.ok(cues.some((cue) => cue.endsWith("della proprietà.")), "\"della\" stays with \"proprietà\"");
assert.ok(!cues.some((cue) => /\b(della|dei|degli|del|di|a|il|la|e)$/i.test(cue)), "no cue ends with an article, preposition or conjunction");
assert.equal(cues.join(" "), realNarration.join(" "), "captions keep every word, in order");

// ---------- 4. Loudness ----------
const sample = `[Parsed_loudnorm_0 @ 0x1] \n{\n\t"input_i" : "-23.31",\n\t"input_tp" : "-4.62",\n\t"input_lra" : "5.10",\n\t"input_thresh" : "-33.60",\n\t"output_i" : "-14.02",\n\t"output_tp" : "-1.50",\n\t"output_lra" : "4.90",\n\t"output_thresh" : "-24.30",\n\t"normalization_type" : "dynamic",\n\t"target_offset" : "0.02"\n}\n`;
assert.deepEqual(parseLoudnormJson(sample), { integratedLufs: -23.31, truePeakDb: -4.62, lra: 5.1, threshold: -33.6, offset: 0.02 });
assert.deepEqual(loudnessQa({ integratedLufs: -23.3, truePeakDb: -4.6 }), ["REEL_LOUDNESS_OUT_OF_RANGE"], "the first real Reel (-23 dB mean) would now fail QA");
assert.deepEqual(loudnessQa({ integratedLufs: -14.1, truePeakDb: -1.6 }), []);
assert.deepEqual(loudnessQa({ integratedLufs: -14, truePeakDb: -0.2 }), ["REEL_TRUE_PEAK_CLIPPING"]);

// ---------- 3. Continuation and retries ----------
const jobId = "fed59750-2d9c-4daa-9375-3d635278e99f";
const prod = planContinuation({ VERCEL_ENV: "production", VERCEL_URL: "post-automatici-canonical-abc.vercel.app", CRON_SECRET: "secret" }, jobId, 1);
assert.ok(prod.dispatch && prod.url === `https://post-automatici-canonical-abc.vercel.app/api/render/tick?jobId=${jobId}&hop=1` && prod.headers.authorization === "Bearer secret");
assert.deepEqual(planContinuation({ VERCEL_ENV: "preview", VERCEL_URL: "x.vercel.app", CRON_SECRET: "s" }, jobId, 1), { dispatch: false, reason: "PREVIEW_PROTECTED_NO_BYPASS" });
const preview = planContinuation({ VERCEL_ENV: "preview", VERCEL_URL: "x.vercel.app", CRON_SECRET: "s", VERCEL_AUTOMATION_BYPASS_SECRET: "b" }, jobId, 2, 61);
assert.ok(preview.dispatch && preview.headers["x-vercel-protection-bypass"] === "b" && preview.url.endsWith("&hop=2&delay=61"));
assert.deepEqual(planContinuation({ VERCEL_URL: "x.vercel.app", CRON_SECRET: "s" }, jobId, MAX_CONTINUATION_HOPS + 1), { dispatch: false, reason: "HOP_LIMIT" });
assert.deepEqual(planContinuation({ VERCEL_URL: "x.vercel.app" }, jobId, 1), { dispatch: false, reason: "CRON_SECRET_MISSING" });
assert.deepEqual(planContinuation({ VERCEL_URL: "evil.com/path?", CRON_SECRET: "s" }, jobId, 1), { dispatch: false, reason: "DEPLOYMENT_URL_MISSING" });
assert.deepEqual(parseContinuationQuery({ jobId, hop: "3", delay: "999" }), { jobId, hop: 3, delaySeconds: 180 });
assert.equal(parseContinuationQuery({ jobId: "x'; drop" }).jobId, null);
let seen: { url: string; auth: string | null } | null = null;
const fakeFetch = (async (url: string, init?: RequestInit) => { seen = { url, auth: new Headers(init?.headers).get("authorization") }; return new Response("{}", { status: 202 }); }) as unknown as typeof fetch;
assert.deepEqual(await dispatchContinuation({ VERCEL_URL: "x.vercel.app", CRON_SECRET: "s" }, jobId, 1, 0, fakeFetch), { dispatched: true, status: 202 });
assert.equal(seen!.auth, "Bearer s");
const rejected = (async () => new Response("", { status: 401 })) as unknown as typeof fetch;
assert.deepEqual(await dispatchContinuation({ VERCEL_URL: "x.vercel.app", CRON_SECRET: "s" }, jobId, 1, 0, rejected), { dispatched: false, reason: "HTTP_401" });
assert.deepEqual([1, 2, 3].map(renderRetryBackoffSeconds), [30, 60, 120]);
assert.deepEqual(classifyRenderError("REEL_VOICE_TOO_LONG"), { state: "FAILED", retryable: false });
assert.deepEqual(classifyRenderError("OPENAI_IMAGE_HTTP_502"), { state: "FAILED", retryable: true });

const route = readFileSync(new URL("../api/render.ts", import.meta.url), "utf8");
assert.match(route, /maxDuration: 800/);
assert.match(route, /return res\.status\(202\)\.json\(\{ ok: true, accepted: jobId, hop \}\)/, "a continuation is accepted immediately and worked in waitUntil");
assert.match(route, /if \(queued\.created\) startReelJob\(queued\.id\)/, "enqueue drives a new job with in-place retries and hand-off");
assert.match(route, /const previousJob = await findRequestedReelJob[\s\S]*?created: false[\s\S]*?const cinematic = wantsCinematic \? authorizeCinematicQuote/, "enqueue recovers a confirmed request before rechecking budget or provider readiness");
assert.match(readFileSync(new URL("../db/migrations/20261115_reel_duration_policy.sql", import.meta.url), "utf8"), /reel_max_seconds - reel_min_seconds >= 5/);

// ---------- 2. Pipeline: correct or block before paid images ----------
const dir = mkdtempSync(join(tmpdir(), "reel-length-test-"));
try {
  const tone = async (seconds: number) => {
    const path = join(dir, `tone-${seconds}.mp3`);
    assert.equal((await runMediaBinary("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=220:duration=${seconds}`, "-ac", "1", "-c:a", "libmp3lame", "-b:a", "64k", path], { timeoutMs: 30_000 })).code, 0);
    return new Uint8Array(readFileSync(path));
  };
  const blobs = new Map<string, Uint8Array>();
  const makeDeps = (scripts: ReelScript[], voiceSeconds: number, calls: { script: number; tts: number; images: number; saved: number; cost: number }): ReelDeps => ({
    now: () => 0,
    loadContext: async () => ({ source, contentId: "00000000-0000-4000-8000-000000000001", provider: "INSTAGRAM", brandAccent: null }),
    metered: async (input) => { const result = await input.run(); return { value: result.value, costUsd: result.usage.reduce((sum, event) => sum + (event.costUsd ?? 0), 0) }; },
    generateScript: async (_source, options) => {
      const value = structuredClone(scripts[Math.min(calls.script, scripts.length - 1)]);
      if (calls.script > 0) {
        const words = countWords(narrationText(scripts[0]));
        assert.match(options.feedback ?? "", new RegExp(`${words} parole.*78-103 parole`, "s"), "the corrective request states the measured and the allowed length");
        if (validateReelScript(scripts[0], source).includes("REEL_SCRIPT_REPEATED_SHOT")) {
          assert.match(options.feedback ?? "", /Correggi le inquadrature ripetute/);
        }
      }
      calls.script += 1;
      return { value, usage: [{ operation: "REEL_SCRIPT", model: "fake", inputTokens: 1, outputTokens: 1, costUsd: 0.011 }] };
    },
    generateSceneImage: async () => { calls.images += 1; throw new Error("images must not be generated in this test"); },
    synthesize: async () => { calls.tts += 1; return { value: { audio: await tone(voiceSeconds), model: "fake-tts", voice: "alloy" }, usage: [{ operation: "REEL_TTS", model: "fake-tts", inputTokens: null, outputTokens: null, costUsd: 0.013 }] }; },
    store: async (_job, name, body, contentType): Promise<StoredArtifact> => { const url = `https://t/${name}-${blobs.size}`; blobs.set(url, body); return { url, sizeBytes: body.byteLength, contentType }; },
    fetchArtifact: async (url) => blobs.get(url)!,
    saveStep: async (_job, patch) => { calls.saved += 1; calls.cost += patch.costDeltaUsd; },
    finalize: async () => { throw new Error("not reached"); },
  });
  const newJob = (id: string): RenderJob => ({ id, profile_id: "22222222-2222-4222-8222-222222222222", source_variant_id: null, step: "SCRIPT", steps_completed: 0, steps_total: 5, attempt_count: 1, max_attempts: 3, claim_token: "44444444-4444-4444-8444-444444444444", artifacts: {}, cost_usd: 0, dry_run: false, duration: { minSeconds: 30, maxSeconds: 35, source: "CONTENT" } });
  const stopBeforeVisuals = { deadlineAt: 1_000_000, reserveMs: { VISUALS: 10_000_000 } };

  {
    const calls = { script: 0, tts: 0, images: 0, saved: 0, cost: 0 };
    const job: RenderJob = { ...newJob("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeed"), step: "VOICE", steps_completed: 1,
      designMode: "OPENAI", designNarrator: "SARA", artifacts: { script: shortScript } };
    const deps = makeDeps([], 29.4, calls);
    deps.metered = async () => assert.fail("Sara must not reserve a paid provider attempt");
    deps.synthesizeDesign = async (text, _tone, _policy, _previous, narrator) => {
      assert.equal(narrator, "SARA");
      assert.equal(text, narrationText(shortScript));
      return { value: { audio: await tone(29.4), model: "kokoro-82m-v1.0", voice: "if_sara" }, usage: [] };
    };
    await advanceRenderJob(job, deps, stopBeforeVisuals);
    assert.equal(job.step, "VISUALS");
    assert.equal(job.artifacts.voice?.voice, "if_sara");
    assert.equal(calls.cost, 0);
  }

  {
    const calls = { script: 0, tts: 0, images: 0, saved: 0, cost: 0 };
    const saved = join(dir, "realtime-with-pauses.wav");
    const sourceSignal = "aevalsrc=if(lt(mod(t\\,4)\\,0.65)\\,0\\,0.13*sin(2*PI*230*t)):s=24000:d=34";
    assert.equal((await runMediaBinary("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", sourceSignal, saved], { timeoutMs: 30_000 })).code, 0);
    const audio = readFileSync(saved);
    const url = "https://t/previously-paid-voice";
    blobs.set(url, audio);
    const job: RenderJob = { ...newJob("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeef"), step: "VOICE", steps_completed: 1, designMode: "COMPARE", voiceTrial: true,
      artifacts: { script: shortScript, voiceTimingSource: { url, sizeBytes: audio.length, contentType: "audio/wav", seconds: 34, rawSeconds: 34, model: "gpt-realtime-2.1-mini", voice: "marin", tempo: 1 } } };
    const deps = makeDeps([], 30, calls);
    deps.metered = async () => assert.fail("saving an already generated voice must not buy another generation");
    await advanceRenderJob(job, deps, stopBeforeVisuals);
    assert.equal(job.step, "VISUALS");
    assert.ok(job.artifacts.voice && job.artifacts.voice.seconds >= 29 && job.artifacts.voice.seconds < 30);
    assert.equal(calls.cost, 0);
  }

  // Repeated shots are corrected before buying narrations or clips.
  {
    const calls = { script: 0, tts: 0, images: 0, saved: 0, cost: 0 };
    const job = newJob("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee");
    const repeated = { ...shortScript, scenes: shortScript.scenes.map((scene) => ({ ...scene, visualBrief: brief })) };
    await advanceRenderJob(job, makeDeps([repeated, shortScript], 30, calls), stopBeforeVisuals);
    assert.deepEqual([calls.script, calls.tts, calls.images], [2, 1, 0], "one storyboard rewrite runs before the voice or visuals");
    assert.equal(job.artifacts.lengthControl?.scriptAttempts, 2);
  }
  // Too long → one corrective rewrite → fitted script → voice measured and fitted → stops before images.
  {
    const calls = { script: 0, tts: 0, images: 0, saved: 0, cost: 0 };
    const job = newJob("aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
    const result = await advanceRenderJob(job, makeDeps([longScript, shortScript], 30, calls), stopBeforeVisuals);
    assert.deepEqual(result, { state: "RUNNING", step: "VISUALS", reason: "DEADLINE" });
    assert.equal(calls.script, 2, "exactly one corrective rewrite");
    assert.equal(job.artifacts.lengthControl?.scriptAttempts, 2);
    assert.equal(job.artifacts.voice?.tempo, 1);
    assert.equal(calls.images, 0);
    assert.ok(Math.abs(job.cost_usd - (0.022 + 0.013)) < 1e-9, `both script calls and the voice are counted: ${job.cost_usd}`);
  }
  // Still too long after the rewrite → rejected, cost recorded, no voice, no images.
  {
    const calls = { script: 0, tts: 0, images: 0, saved: 0, cost: 0 };
    const job = newJob("bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb");
    await assert.rejects(advanceRenderJob(job, makeDeps([longScript], 30, calls), stopBeforeVisuals), (error: unknown) => error instanceof ReelPipelineError && error.code === "REEL_SCRIPT_REJECTED" && /REEL_SCRIPT_TOO_LONG/.test(error.message));
    assert.deepEqual([calls.script, calls.tts, calls.images], [2, 0, 0]);
    assert.ok(Math.abs(calls.cost - 0.022) < 1e-9, "the spent script cost is saved before stopping");
  }
  // Narration slightly too long → sped up (≤ 12 %) and kept under 40 s.
  {
    const calls = { script: 0, tts: 0, images: 0, saved: 0, cost: 0 };
    const job = newJob("cccccccc-cccc-4ccc-8ccc-cccccccccccc");
    await advanceRenderJob(job, makeDeps([shortScript], 36.5, calls), stopBeforeVisuals);
    const voice = job.artifacts.voice!;
    assert.ok(voice.tempo! > 1 && voice.tempo! <= 1.12, `tempo ${voice.tempo}`);
    assert.ok(voice.seconds + voice.tailSeconds! <= 35.05, `fitted ${voice.seconds}s + ${voice.tailSeconds}s`);
    assert.ok(Math.abs(voice.rawSeconds! - 36.5) < 0.2);
    assert.equal(calls.images, 0);
  }
  // Measure the actual narration before paying the video provider.
  {
    const calls = { script: 0, tts: 0, images: 0, saved: 0, cost: 0 };
    const job = newJob("eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee");
    const path = join(dir, "long-pause.mp3");
    assert.equal((await runMediaBinary("ffmpeg", ["-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
      "sine=frequency=220:duration=32", "-af", "volume=0:enable='between(t,8,9.5)'", path], { timeoutMs: 30_000 })).code, 0);
    const deps = makeDeps([shortScript], 32, calls);
    deps.synthesize = async () => ({
      value: { audio: readFileSync(path), model: "fixture", voice: "fixture" },
      usage: [{ operation: "REEL_TTS", model: "fixture", inputTokens: null, outputTokens: null, costUsd: 0.013 }],
    });
    await assert.rejects(advanceRenderJob(job, deps, stopBeforeVisuals),
      (error: unknown) => error instanceof ReelPipelineError && error.code === "REEL_VOICE_PAUSE_TOO_LONG" && !error.retryable);
    assert.equal(calls.images, 0);
    assert.equal(job.artifacts.voice?.blocked?.code, "REEL_VOICE_PAUSE_TOO_LONG");
  }
  // Narration far too long → blocked before images, TTS cost recorded.
  {
    const calls = { script: 0, tts: 0, images: 0, saved: 0, cost: 0 };
    const job = newJob("dddddddd-dddd-4ddd-8ddd-dddddddddddd");
    await assert.rejects(advanceRenderJob(job, makeDeps([shortScript], 52.8, calls), { deadlineAt: Number.POSITIVE_INFINITY }), (error: unknown) => error instanceof ReelPipelineError && error.code === "REEL_VOICE_TOO_LONG" && !error.retryable);
    assert.equal(calls.images, 0, "no image is paid for a narration that cannot fit");
    assert.ok(Math.abs(job.cost_usd - 0.024) < 1e-9, `script + voice cost recorded: ${job.cost_usd}`);
    assert.equal(job.artifacts.voice?.blocked?.code, "REEL_VOICE_TOO_LONG", "the decision is stored, a resume does not pay the TTS again");
    await assert.rejects(advanceRenderJob(job, makeDeps([shortScript], 52.8, calls), { deadlineAt: Number.POSITIVE_INFINITY }), (error: unknown) => error instanceof ReelPipelineError && error.code === "REEL_VOICE_TOO_LONG");
    assert.equal(calls.tts, 1, "resume reuses the stored decision");
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

// ---------- Captions: ALL-CAPS headings end a cue ----------
{
  const headingCues = splitCaptionCues("Verifica sempre i documenti. DOCUMENTI DELL’IMMOBILE Titolo di proprietà, planimetria e regolamento condominiale. IMU e TARI restano a carico tuo.");
  assert.ok(headingCues.some((cue) => cue === "DOCUMENTI DELL’IMMOBILE"), `heading isolated: ${JSON.stringify(headingCues)}`);
  assert.ok(!headingCues.some((cue) => /IMMOBILE Titolo/.test(cue)), "heading never merged with the next sentence");
  assert.ok(headingCues.some((cue) => cue.startsWith("IMU e TARI")), "a single acronym does not split a sentence");
}

// ---------- Neon cold start: render route uses the shared guard ----------
{
  const { authorizedUser } = await import("../api/render.js");
  const { createColdStartFetch } = await import("../api/_lib/cold-start-fetch.js");
  const answers = (bodies: unknown[]) => { let calls = 0; const fetcher = (async () => new Response(JSON.stringify(bodies[Math.min(calls++, bodies.length - 1)]), { status: 200 })) as unknown as typeof fetch; return { fetcher, calls: () => calls }; };
  const profileId = "08d029d7-40dd-4885-b0fb-1114206923b5";
  const cold = answers([[], [{ id: profileId, owner_auth_user_id: "owner" }]]);
  assert.deepEqual(await authorizedUser("t", profileId, createColdStartFetch(cold.fetcher, { sleep: async () => undefined }) as typeof fetch), { ownerId: "owner" }, "first empty answer after resume is retried");
  assert.equal(cold.calls(), 2);
  const missing = answers([[], []]);
  assert.equal(await authorizedUser("t", profileId, createColdStartFetch(missing.fetcher, { sleep: async () => undefined }) as typeof fetch), null, "a profile really not accessible stays not found");
  assert.equal(missing.calls(), 2, "exactly one retry");
  const denied = (async () => new Response("{}", { status: 401 })) as unknown as typeof fetch;
  await assert.rejects(authorizedUser("t", profileId, denied), /SESSION_INVALID/);
}

// ---------- TTS cost from official rates ----------
{
  const { estimateTtsCostUsd, TTS_ESTIMATED_USD_PER_MINUTE } = await import("../api/_lib/reel/openai-tts.js");
  assert.ok(Math.abs(TTS_ESTIMATED_USD_PER_MINUTE - 0.015) < 1e-12, "1,250 audio tokens/min x $12/M = $0.015/min");
  assert.ok(Math.abs(estimateTtsCostUsd(52.8, 600) - 0.01329) < 1e-6, `first real Reel narration: ${estimateTtsCostUsd(52.8, 600)}`);
  assert.equal(estimateTtsCostUsd(0, 0), 0);
}

// ---------- No double execution ----------
{
  const routeSource = readFileSync(new URL("../api/render.ts", import.meta.url), "utf8");
  const vercelConfig = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));
  const routeMax = Number(/maxDuration:\s*(\d+)/.exec(routeSource)?.[1]);
  const configMax = Number(Object.values(vercelConfig.functions ?? {}).map((item) => (item as { maxDuration?: number }).maxDuration).find((value) => value === routeMax));
  assert.equal(routeMax, RENDER_FUNCTION_MAX_DURATION_SECONDS, "lease constant tracks the route maxDuration");
  assert.equal(configMax, RENDER_FUNCTION_MAX_DURATION_SECONDS, "vercel.json maxDuration matches");
  assert.ok(RENDER_LEASE_SECONDS > routeMax && RENDER_LEASE_SECONDS <= 900, "a lease outlives the invocation that holds it (claim functions accept up to 900 s)");
  const jobsSource = readFileSync(new URL("../api/_lib/reel/render-jobs.ts", import.meta.url), "utf8");
  const finalize = jobsSource.slice(jobsSource.indexOf("export async function finalizeRenderJob"), jobsSource.indexOf("export async function listRenderJobs"));
  assert.match(finalize, /state='RUNNING' for update/, "finalize locks the job row first");
  assert.equal((finalize.match(/where exists \(select 1 from public\.render_jobs where id=\$\{job\.id\}::uuid and claim_token=\$\{job\.claim_token\}::uuid and state='RUNNING'\)/g) ?? []).length, 3, "every output insert requires the live claim");
  assert.match(finalize, /RENDER_LEASE_LOST/, "a runner without the claim gets an error, not a second output");
  const migration = readFileSync(new URL("../db/migrations/20261116_render_jobs_single_active.sql", import.meta.url), "utf8");
  assert.match(migration, /CREATE UNIQUE INDEX IF NOT EXISTS render_jobs_one_active_per_source/);
  assert.match(migration, /WHERE state IN \('QUEUED','RUNNING'\)/);

  // enqueue: an active job for the same source is returned, never duplicated (also after a 23505 race).
  const sourceRow = [{ id: "s", min_seconds: null, max_seconds: null }];
  const ids = { profileId: "11111111-1111-4111-8111-111111111111", sourceVariantId: "22222222-2222-4222-8222-222222222222", requestedBy: null };
  let inserts = 0;
  const fakeSql = (active: Array<Record<string, unknown>>, raceWinner: Array<Record<string, unknown>> | null, confirmed: Array<Record<string, unknown>> = []) => {
    let activeCalls = 0;
    return ((strings: TemplateStringsArray) => {
      const text = strings.join("?");
      if (text.includes("and idempotency_key=")) return Promise.resolve(confirmed);
      if (text.includes("from public.content_variants variant")) return Promise.resolve(sourceRow);
      if (text.includes("count(*)::int")) return Promise.resolve([{ count: 0 }]);
      if (text.includes("false as created")) { activeCalls += 1; return Promise.resolve(activeCalls === 1 ? active : raceWinner ?? []); }
      if (text.includes("insert into public.render_jobs")) {
        inserts += 1;
        if (raceWinner) return Promise.reject(Object.assign(new Error("duplicate key"), { code: "23505" }));
        return Promise.resolve([{ id: "new", state: "QUEUED", created: true }]);
      }
      throw new Error(`unexpected query: ${text.slice(0, 60)}`);
    }) as unknown as Parameters<typeof enqueueReelJob>[0];
  };
  const completed = await enqueueReelJob(fakeSql([], null, [{ id: "completed", state: "READY_FOR_REVIEW", created: false }]), {
    ...ids, requestId: "66666666-6666-4666-8666-666666666666",
  });
  assert.deepEqual(completed, { id: "completed", state: "READY_FOR_REVIEW", created: false }, "retry recovers the completed job before the queue limit");
  assert.equal(inserts, 0);
  const reused = await enqueueReelJob(fakeSql([{ id: "running", state: "RUNNING", created: false }], null), { ...ids, requestId: "33333333-3333-4333-8333-333333333333" });
  assert.deepEqual(reused, { id: "running", state: "RUNNING", created: false }, "second click returns the active job");
  assert.equal(inserts, 0, "no insert while a job for the source is active");
  const raced = await enqueueReelJob(fakeSql([], [{ id: "winner", state: "QUEUED", created: false }]), { ...ids, requestId: "44444444-4444-4444-8444-444444444444" });
  assert.deepEqual(raced, { id: "winner", state: "QUEUED", created: false }, "lost race returns the winner, created=false (no second drive)");
  const fresh = await enqueueReelJob(fakeSql([], null), { ...ids, requestId: "55555555-5555-4555-8555-555555555555" });
  assert.equal(fresh.created, true);
}

console.log(`PASS reel length/audio/captions/continuation: script 104→${countWords(narrationText(shortScript))} parole con 1 riscrittura, voce accelerata ≤12% o bloccata prima delle immagini, ${cues.length} sottotitoli senza parole deboli a fine riga, loudness -14 LUFS/TP ≤ -1, ripresa cloud con hop limitati.`);
