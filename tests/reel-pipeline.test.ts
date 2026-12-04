import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runMediaBinary } from "../api/_lib/reel/media-binaries.js";
import { advanceRenderJob, assertCinematicMotion, isSupportedReelVoice, ReelPipelineError, sceneDurations, type ReelDeps, type RenderJob, type StoredArtifact } from "../api/_lib/reel/reel-pipeline.js";
import { authorizeCinematicQuote, cinematicClipPrompt, cinematicClipSeconds, cinematicConfig, cinematicMaxUsd, readCinematicQuote } from "../api/_lib/reel/reel-cinematic.js";
import { pollWavespeedShot, submitWavespeedShot, WAVESPEED_BRAND_MODEL, wavespeedVisualCapUsd } from "../api/_lib/reel/wavespeed-video.js";
import { REALTIME_NARRATION_MODEL } from "../api/_lib/reel/openai-realtime-voice.js";
import { brandReelTreatment } from "../api/_lib/reel/reel-art-direction.js";
import { designFrameSvg, renderDesignScene } from "../api/_lib/reel/reel-design.js";
import { probeReel } from "../api/_lib/reel/reel-probe.js";

const budgetConfig = cinematicConfig({ REEL_CINEMATIC_PROVIDER: "WAVESPEED", WAVESPEED_API_KEY: "test-key" });
assert.match(cinematicClipPrompt("Mostra il percorso.", undefined, true, undefined, [], "DIAGRAM"), /vector-style motion graphics/);
assert.match(cinematicClipPrompt("Mostra un pulsante.", undefined, true, undefined, [], "INTERFACE"), /illustrated product demo/i);
assert.match(cinematicClipPrompt("Mostra la porta.", undefined, true), /Live-action editorial B-roll/);
assert.equal(isSupportedReelVoice({ model: REALTIME_NARRATION_MODEL, voice: "marin" }), true);
assert.equal(isSupportedReelVoice({ model: REALTIME_NARRATION_MODEL, voice: "marin", blocked: {code: "VOICE", message: "not validated"} }), false);
assert.deepEqual(budgetConfig?.hosts, ["cdn.wavespeed.ai", "static.wavespeed.ai", "d2h7xmz5gqybh9.cloudfront.net"]);
const brandQuote = authorizeCinematicQuote(budgetConfig, { minSeconds: 30, maxSeconds: 30 }, 0.51);
assert.deepEqual(readCinematicQuote(brandQuote), { provider: "WAVESPEED", capUsd: 0.51, rateUsd: 0.02, fixedDurationSeconds: 30, videoModel: WAVESPEED_BRAND_MODEL });
assert.equal(brandReelTreatment("Infografica ad alto contrasto"), "DIAGRAM");
assert.equal(brandReelTreatment("Interfaccia illustrata"), "INTERFACE");
assert.equal(brandReelTreatment("Palette verde scuro"), "CARTOON");
const design = { title: "Apri la cassetta", tiles: [{ label: "Chiave & porta", icon: "BOX" as const }] };
assert.notEqual(designFrameSvg(design, .15), designFrameSvg(design, .85));
assert.match(designFrameSvg(design, .85), /Chiave &amp; porta/);
assert.throws(() => authorizeCinematicQuote(budgetConfig, { minSeconds: 15, maxSeconds: 25 }, 0.62), /REEL_DURATION_INVALID/);
assert.throws(() => authorizeCinematicQuote(budgetConfig, { minSeconds: 15, maxSeconds: 40 }, 0.62), /REEL_DURATION_INVALID/);
assert.equal(cinematicConfig({ REEL_CINEMATIC_PROVIDER: "WAVESPEED" }), null);
assert.equal(wavespeedVisualCapUsd(), 0.41);
assert.equal(wavespeedVisualCapUsd(WAVESPEED_BRAND_MODEL), 0.30);
const sent: string[] = [];
let quoteUsd = 0.17;
const fakeWave: typeof fetch = async (input, init) => {
  const url = String(input);
  sent.push(url);
  if (url.endsWith("/model/price")) {
    const quoted = JSON.parse(String(init?.body));
    assert.equal(quoted.input.size, "720*1280");
    assert.equal(quoted.input.duration, 8);
    return Response.json({ code: 200, data: { model_id: quoted.model_id, currency: "USD", discounted_price: quoteUsd } });
  }
  if (url.endsWith("/result")) return Response.json({ code: 200, data: { status: "completed", outputs: ["https://cdn.wavespeed.ai/example.mp4"] } });
  assert.equal(JSON.parse(String(init?.body)).size, "720*1280");
  return Response.json({ code: 200, data: { id: "fake-shot" } });
};
await assert.rejects(submitWavespeedShot("test-key", 0, "A key turns in a lock.", fakeWave), /REEL_CINEMATIC_QUOTE_CHANGED/);
assert.equal(sent.length, 1, "an over-budget quote never submits generation");
quoteUsd = 0.16;
const wave = await submitWavespeedShot("test-key", 0, "A key turns in a lock.", fakeWave);
assert.deepEqual(wave, { requestId: "fake-shot", costUsd: 0.16 });
assert.equal(await pollWavespeedShot("test-key", wave.requestId, fakeWave), "https://cdn.wavespeed.ai/example.mp4");
const brandedWave = await submitWavespeedShot("test-key", 0, "Cartoon locks.", async (url, init) => {
  const body = JSON.parse(String(init?.body));
  if (String(url).endsWith("/model/price")) {
    assert.equal(body.model_id, WAVESPEED_BRAND_MODEL);
    assert.equal(body.input.duration, undefined);
    return Response.json({ code: 200, data: { model_id: WAVESPEED_BRAND_MODEL, currency: "USD", discounted_price: 0.04 } });
  }
  assert.ok(String(url).endsWith(WAVESPEED_BRAND_MODEL));
  return Response.json({ code: 200, data: { id: "brand-shot" } });
}, WAVESPEED_BRAND_MODEL);
assert.deepEqual(brandedWave, { requestId: "brand-shot", costUsd: 0.04 });
import { unsupportedScriptClaims, validateReelScript, type ReelScript, type ReelSource } from "../api/_lib/reel/reel-script.js";
import { classifyRenderError } from "../api/_lib/reel/render-jobs.js";

// Every generated Reel is a draft: passing technical or editorial QA never grants
// an autonomous publishing permission, even when the original post was approved.
const finalizerSource = readFileSync(new URL("../api/_lib/reel/render-jobs.ts", import.meta.url), "utf8");
const autoReelSource = readFileSync(new URL("../api/_lib/reel/auto-reel.ts", import.meta.url), "utf8");
assert.doesNotMatch(finalizerSource, /then 'AUTO' else 'MANUAL'/);
assert.match(finalizerSource, /'PENDING','REVIEW_REQUIRED','PENDING',\s*'MANUAL'/);
assert.match(autoReelSource, /REEL_QA_PASS_AWAITING_USER_REVIEW/);
assert.doesNotMatch(autoReelSource, /auto_approve_content_variant/);
assert.doesNotMatch(autoReelSource, /insert into public\.publication_jobs/);

const source: ReelSource = {
  profileName: "Il Tuo Property Manager",
  industry: "Property management affitti brevi",
  tone: "professionale e diretto",
  topic: "Gestire un affitto breve a Milano",
  hook: "Affitti brevi a Milano: da dove partire?",
  caption: "Gestire un affitto breve significa prezzi aggiornati, check-in senza attese, pulizie coordinate e burocrazia in regola. Ti seguiamo su Airbnb e Booking con una valutazione gratuita.",
  cta: "Richiedi una valutazione gratuita",
  visualBrief: "Soggiorno luminoso a Milano",
  confirmedFacts: [],
};

const script: ReelScript = {
  title: "Affitti brevi a Milano",
  hook: "Affitti brevi a Milano: da dove partire?",
  scenes: [
    { voiceover: "Affitti brevi a Milano: da dove partire? Non basta pubblicare un annuncio. Prima, pensa a come vuoi accogliere le persone che arrivano.", visualBrief: "Soggiorno luminoso di un appartamento milanese pronto per gli ospiti, luce naturale" },
    { voiceover: "Servono prezzi aggiornati ogni giorno, check-in senza attese e pulizie coordinate. Sono tre cose da preparare prima di accogliere gli ospiti.", visualBrief: "Tavolo con calendario delle prenotazioni e chiavi, atmosfera ordinata e professionale" },
    { voiceover: "Poi c'è la burocrazia: deve essere sempre in regola, senza sorprese. Metti i documenti in ordine e tienili a portata di mano.", visualBrief: "Scrivania pulita con documenti ordinati e laptop chiuso, luce calda del pomeriggio" },
    { voiceover: "Ti seguiamo su Airbnb e Booking. Richiedi una valutazione gratuita.", visualBrief: "Ingresso accogliente di un appartamento con valigia pronta, invito a entrare" },
  ],
  cta: "Richiedi una valutazione gratuita",
  caption: "Affitti brevi a Milano: prezzi, check-in, pulizie e burocrazia. Ti seguiamo su Airbnb e Booking.",
  hashtags: ["affittibrevi", "milano"],
  coverText: "Affitti brevi a Milano",
};

// --- Deterministic guards ---
assert.deepEqual(validateReelScript(script, source, { minSeconds: 30, maxSeconds: 35 }), [], "lo script fedele alla fonte è valido nel profilo breve");
const repeatedShotScript = {
  ...script,
  scenes: script.scenes.map((scene, index) => index === 1 ? { ...scene, visualBrief: `${script.scenes[0].visualBrief.toUpperCase()}!` } : scene),
};
assert.ok(validateReelScript(repeatedShotScript, source).includes("REEL_SCRIPT_REPEATED_SHOT"), "a shot must advance the sequence");
assert.deepEqual(unsupportedScriptClaims({ ...script, caption: "Abbiamo aumentato i ricavi del 35% per 120 proprietari." }, source).sort(), ["NUMBER_NOT_IN_SOURCE:120", "NUMBER_NOT_IN_SOURCE:35"]);
assert.ok(unsupportedScriptClaims({ ...script, cta: "Leggi le recensioni dei nostri ospiti" }, source).some((issue) => issue.startsWith("SOCIAL_PROOF_NOT_IN_SOURCE")), "recensioni non presenti nella fonte vengono bloccate");
const durations = sceneDurations(script, 12);
assert.ok(Math.abs(durations.reduce((a, b) => a + b, 0) - 12.6) < 0.01 && durations.every((value) => value >= 1));

assert.deepEqual(classifyRenderError("AI_BUDGET_HARD_STOP"), { state: "BLOCKED", retryable: false });
assert.deepEqual(classifyRenderError("CAPABILITY_CAPABILITY_LIMIT_REACHED"), { state: "BLOCKED", retryable: false });
assert.deepEqual(classifyRenderError("REEL_SCRIPT_REJECTED"), { state: "FAILED", retryable: false });
assert.deepEqual(classifyRenderError("OPENAI_TTS_HTTP_503"), { state: "FAILED", retryable: true });
assert.deepEqual(classifyRenderError("OPENAI_REEL_SCRIPT_HTTP_403"), { state: "FAILED", retryable: false }, "permission errors are not retried");

// --- Pipeline with fake providers and the real FFmpeg renderer ---
const dir = mkdtempSync(join(tmpdir(), "reel-pipeline-test-"));
try {
  const initialRss = process.memoryUsage.rss();
  const designVideo = await renderDesignScene({ design, dir, index: 0, seconds: 3 });
  assert.ok(process.memoryUsage.rss() - initialRss < 256 * 1024 * 1024, "90 HD frames release their WASM allocations");
  assert.deepEqual(readdirSync(dir), ["design-0.mp4"], "frame files are removed after the scene is encoded");
  assert.equal((await probeReel(designVideo)).durationSeconds, 3);
  const blobs = new Map<string, Uint8Array>();
  const scenePath = join(dir, "scene.png");
  assert.equal((await runMediaBinary("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=size=1440x2560:rate=1", "-frames:v", "1", scenePath], { timeoutMs: 30_000 })).code, 0);
  const voicePath = join(dir, "voice.mp3");
  assert.equal((await runMediaBinary("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=220:duration=30", "-ac", "1", "-c:a", "libmp3lame", "-b:a", "64k", voicePath], { timeoutMs: 30_000 })).code, 0);
  const scenePng = new Uint8Array(readFileSync(scenePath));
  const voiceMp3 = new Uint8Array(readFileSync(voicePath));

  const calls = { script: 0, scenes: [] as number[], tts: 0, finalize: 0, saves: 0 };
  let clock = 0;
  const store = async (_job: RenderJob, name: string, body: Uint8Array, contentType: string): Promise<StoredArtifact> => {
    const url = `https://test.public.blob.vercel-storage.com/${name}-${blobs.size}`;
    blobs.set(url, body);
    return { url, sizeBytes: body.byteLength, contentType };
  };
  const persisted: { step?: string; steps?: number; cost: number } = { cost: 0 };
  const deps: ReelDeps = {
    now: () => clock,
    loadContext: async () => ({ source, contentId: "00000000-0000-4000-8000-000000000001", provider: "INSTAGRAM", brandAccent: "#1b7e50" }),
    metered: async (input) => { const result = await input.run(); return { value: result.value, costUsd: result.usage.reduce((sum, event) => sum + (event.costUsd ?? 0), 0) }; },
    generateScript: async () => { calls.script += 1; return { value: structuredClone(script), usage: [{ operation: "REEL_SCRIPT", model: "fake", inputTokens: 1000, outputTokens: 500, costUsd: 0.01 }] }; },
    generateSceneImage: async ({ job, index }) => { calls.scenes.push(index); clock += 20_000; return { stored: await store(job, `scene-${index}.png`, scenePng, "image/png"), costUsd: 0.25 }; },
    synthesize: async () => { calls.tts += 1; return { value: { audio: voiceMp3, model: "fake-tts", voice: "alloy" }, usage: [{ operation: "REEL_TTS", model: "fake-tts", inputTokens: null, outputTokens: null, costUsd: null }] }; },
    store,
    fetchArtifact: async (url) => { const body = blobs.get(url); if (!body) throw new Error("missing blob"); return body; },
    saveStep: async (_job, patch) => { calls.saves += 1; persisted.step = patch.step; persisted.steps = patch.stepsCompleted; persisted.cost += patch.costDeltaUsd; },
    finalize: async (job, _context, artifacts) => { calls.finalize += 1; assert.equal(artifacts.qa?.technical, "PASS"); return { outputVariantId: "variant-1", videoAssetId: "asset-1" }; },
  };
  const job: RenderJob = { id: "11111111-1111-4111-8111-111111111111", profile_id: "22222222-2222-4222-8222-222222222222", source_variant_id: "33333333-3333-4333-8333-333333333333", step: "SCRIPT", steps_completed: 0, steps_total: 5, attempt_count: 1, max_attempts: 3, claim_token: "44444444-4444-4444-8444-444444444444", artifacts: {}, cost_usd: 0, dry_run: false, duration: { minSeconds: 30, maxSeconds: 35, source: "CONTENT" } };

  await assert.rejects(advanceRenderJob({ ...job, kind: "REEL_FACELESS" }, deps, { deadlineAt: Infinity }), /REEL_CINEMATIC_MOTION_REQUIRED/);
  assert.deepEqual([calls.script, calls.tts, calls.scenes.length], [0, 0, 0]);

  // First invocation: deadline hits during VISUALS (each scene costs 20s of fake clock).
  const first = await advanceRenderJob(job, deps, { deadlineAt: 150_000 });
  assert.deepEqual(first, { state: "RUNNING", step: "RENDER", reason: "DEADLINE" }, "si ferma prima del render che sforerebbe la deadline");
  assert.equal(calls.script, 1);
  assert.deepEqual(calls.scenes, [0, 1, 2, 3]);
  assert.equal(calls.tts, 1);
  assert.equal(job.steps_completed, 3);

  assert.ok(job.artifacts.voice && calls.scenes.length === 4, "la voce (economica) è generata e misurata prima delle immagini");
  // Simulated crash: scene 3 lost from artifacts → resume regenerates only what is missing.
  job.step = "VISUALS";
  job.steps_completed = 2;
  job.artifacts = { ...job.artifacts, scenes: job.artifacts.scenes!.filter((scene) => scene.index !== 3) };
  const second = await advanceRenderJob(job, deps, { deadlineAt: Number.POSITIVE_INFINITY });
  assert.equal(second.state, "READY_FOR_REVIEW");
  assert.equal(calls.script, 1, "lo script non viene rigenerato alla ripresa");
  assert.deepEqual(calls.scenes, [0, 1, 2, 3, 3], "solo la scena mancante viene rigenerata");
  assert.equal(calls.tts, 1);
  assert.equal(calls.finalize, 1);
  assert.equal(job.steps_completed, 5);
  assert.equal(job.step, "DONE");
  assert.ok(job.artifacts.video && job.artifacts.video.probe.width === 1080 && job.artifacts.video.probe.height === 1920);
  assert.ok(Math.abs(job.artifacts.video.probe.durationSeconds - 30.6) < 0.6, `durata ${job.artifacts.video.probe.durationSeconds}`);
  assert.ok(job.artifacts.voice && job.artifacts.voice.seconds > 29.5);
  assert.ok(job.cost_usd > 1.2 && job.cost_usd < 1.4, `costo tracciato ${job.cost_usd}`);

  // Hard per-job cap: with a 1 $ cap the job stops before any paid call (worst case 1,63 $).
  const capped: RenderJob = { ...job, id: "66666666-6666-4666-8666-666666666666", step: "SCRIPT", steps_completed: 0, artifacts: {}, cost_usd: 0 };
  const scriptCallsBefore = calls.script;
  await assert.rejects(advanceRenderJob(capped, deps, { deadlineAt: Number.POSITIVE_INFINITY, maxCostUsd: 1 }), (error: unknown) => error instanceof ReelPipelineError && error.code === "AI_BUDGET_REEL_JOB_CAP" && !error.retryable);
  assert.equal(calls.script, scriptCallsBefore, "no paid call is made when the cap would be exceeded");
  // Mid-job: script already paid, a cap that cannot cover the remaining stills blocks before VISUALS spends.
  const midway: RenderJob = { ...job, id: "77777777-7777-4777-8777-777777777777", step: "VISUALS", steps_completed: 2, artifacts: { script: structuredClone(script), voice: structuredClone(job.artifacts.voice) }, cost_usd: 1.2 };
  const scenesBefore = calls.scenes.length;
  await assert.rejects(advanceRenderJob(midway, deps, { deadlineAt: Number.POSITIVE_INFINITY, maxCostUsd: 2 }), (error: unknown) => error instanceof ReelPipelineError && error.code === "AI_BUDGET_REEL_JOB_CAP");
  assert.equal(calls.scenes.length, scenesBefore, "no still is generated when the remaining worst case exceeds the cap");

  // A fabricated script is rejected, never rendered.
  const bad: RenderJob = { ...job, id: "55555555-5555-4555-8555-555555555555", step: "SCRIPT", steps_completed: 0, artifacts: {}, cost_usd: 0 };
  const badDeps: ReelDeps = { ...deps, generateScript: async () => ({ value: { ...structuredClone(script), caption: "Più 40% di prenotazioni garantito." }, usage: [] }) };
  await assert.rejects(advanceRenderJob(bad, badDeps, { deadlineAt: Number.POSITIVE_INFINITY }), (error: unknown) => error instanceof ReelPipelineError && error.code === "REEL_SCRIPT_REJECTED" && !error.retryable);

  const rateUsd = 0.2;
  const capUsd = cinematicMaxUsd(job.duration!, rateUsd);
  const config = { rateUsd, maxUsd: capUsd, hosts: ["media.example.com"] };
  assert.throws(() => authorizeCinematicQuote(config, job.duration, capUsd - 0.01), /REEL_CINEMATIC_BUDGET_NOT_APPROVED/);
  assert.deepEqual(authorizeCinematicQuote(config, job.duration, capUsd), { rateUsd, capUsd });
  const clipPath = join(dir, "clip.mp4");
  const frozenPath = join(dir, "frozen.mp4");
  for (const [pattern, target] of [["testsrc2", clipPath], ["color=c=red", frozenPath]]) {
    const filter = pattern === "testsrc2" ? "testsrc2=size=540x960:rate=30" : "color=c=red:size=540x960:rate=30";
    assert.equal((await runMediaBinary("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", filter, "-t", pattern === "testsrc2" ? "13" : "5", "-c:v", "libx264", "-preset", "ultrafast", target], { timeoutMs: 30_000 })).code, 0);
  }
  await assert.rejects(assertCinematicMotion(frozenPath, 4), /REEL_CINEMATIC_MOTION_MISSING/);
  const storyboard = structuredClone(script);
  storyboard.continuity = "Porta in noce, una valigia verde e luce ambrata dall'interno";
  storyboard.direction = {
    editorial: { objective: "Educare", pillar: "Ospitalità", angle: null, intent: null, cta: script.cta },
    brand: { profileType: "PERSONAL_BRAND", palette: ["#184633", "#d9a64c"], accent: "#184633", fonts: [], visualStyle: null },
  };
  storyboard.scenes[0].motion = { kind: "TOUCH", at: 0.35, x: 0.43, y: 0.42, targetX: 0.43, targetY: 0.42 };
  storyboard.visualTreatment = "CARTOON";
  storyboard.scenes[1].motion = { kind: "COMPARE", at: 0.3, x: 0.28, y: 0.38, targetX: 0.67, targetY: 0.38 };
  storyboard.scenes[3].motion = { kind: "CONFIRM", at: 0.4, x: 0.54, y: 0.5, targetX: 0.54, targetY: 0.5 };
  const movingJob: RenderJob = { ...job, id: "88888888-8888-4888-8888-888888888888", cinematic: { rateUsd, capUsd }, step: "VISUALS",
    steps_completed: 2, cost_usd: 0.08, artifacts: { script: storyboard, voice: job.artifacts.voice } };
  let canCollect = false;
  const submitted: number[] = [];
  const clipPrompts: string[] = [];
  const cinematicDeps: ReelDeps = { ...deps, generateSceneImage: async () => { throw new Error("unexpected still"); }, cinematic: {
    async submit({ prompt, seconds, quote, quotedCostUsd }) {
      assert.match(prompt, /vertical 9:16/i);
      assert.match(prompt, /2D motion-design cartoon/);
      assert.match(prompt, /#184633, #d9a64c/);
      assert.match(prompt, /orient the working end toward the contact point/);
      clipPrompts.push(prompt);
      submitted.push(seconds);
      return { requestId: `request-${submitted.length}`, costUsd: quote.videoModel ? 0.04 : quotedCostUsd };
    },
    async collect(renderJob, index) { return canCollect ? store(renderJob, `clip-${index}.mp4`, readFileSync(clipPath), "video/mp4") : null; },
  } };
  assert.deepEqual(await advanceRenderJob(movingJob, cinematicDeps, { deadlineAt: Infinity }), { state: "RUNNING", step: "VISUALS", reason: "WAITING_FOR_CLIPS" });
  assert.deepEqual(submitted, sceneDurations(script, movingJob.artifacts.voice!.seconds, movingJob.artifacts.voice!.tailSeconds).map(cinematicClipSeconds));
  assert.equal(clipPrompts.length, storyboard.scenes.length);
  for (const [index, prompt] of clipPrompts.entries()) {
    assert.ok(prompt.includes(storyboard.continuity!));
    if (index > 0) assert.ok(prompt.includes(storyboard.scenes[index - 1].visualBrief));
  }
  const paidSoFar = movingJob.cost_usd;
  assert.equal(movingJob.artifacts.clipRequests?.length, 4);
  canCollect = true;
  const resumed = structuredClone(movingJob);
  assert.equal((await advanceRenderJob(resumed, cinematicDeps, { deadlineAt: Infinity })).state, "READY_FOR_REVIEW");
  assert.equal(submitted.length, 4, "resuming only polls existing provider jobs");
  assert.equal(resumed.cost_usd, paidSoFar, "polling does not duplicate provider charges");
  assert.equal(resumed.artifacts.scenes?.every((scene) => scene.kind === "VIDEO"), true);
  assert.ok(resumed.artifacts.cover?.sizeBytes);

  const budgetScript = { ...storyboard, scenes: [...storyboard.scenes,
    { voiceover: "Coordina le pulizie senza improvvisare.", visualBrief: "Una mano gira la tessera e apre il portoncino con luce naturale." },
    { voiceover: "Poi puoi chiedere una valutazione gratuita.", visualBrief: "Carrellata verso la porta aperta e una valigia che entra nel corridoio." },
  ] };
  const budgetJob: RenderJob = { ...movingJob, id: "99999999-9999-4999-8999-999999999999", cost_usd: 0.08,
    duration: { minSeconds: 30, maxSeconds: 30, source: "CONTENT" },
    cinematic: brandQuote, artifacts: { script: budgetScript } };
  budgetJob.step = "VOICE";
  budgetJob.kind = "REEL_FACELESS";
  budgetJob.dry_run = false;
  budgetJob.steps_completed = 1;
  const longVoicePath = join(dir, "narration-30.mp3");
  assert.equal((await runMediaBinary("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "sine=frequency=220:duration=28.1", longVoicePath], { timeoutMs: 30_000 })).code, 0);
  const budgetDeps: ReelDeps = { ...cinematicDeps, synthesize: async () => ({ value: { audio: readFileSync(longVoicePath), model: REALTIME_NARRATION_MODEL, voice: "marin" }, usage: [] }) };
  submitted.length = 0;
  for (let shot = 1; shot <= 6; shot += 1) {
    const result = await advanceRenderJob(budgetJob, budgetDeps, { deadlineAt: Infinity });
    assert.equal(submitted.length, shot, "WaveSpeed submits at most one new clip per pass");
    assert.equal(result.state, shot === 6 ? "READY_FOR_REVIEW" : "RUNNING");
  }
  assert.deepEqual(submitted, [5, 5, 5, 5, 5, 5]);
  assert.ok(Math.abs(budgetJob.cost_usd - 0.32) < 1e-8, "the submitted quotes, not configured ceilings, are recorded for all six clips");
  assert.equal(budgetJob.artifacts.scenes?.filter((scene) => scene.kind === "VIDEO").length, 6);
  assert.equal(budgetJob.artifacts.video?.probe.durationSeconds, 30);
  assert.ok(budgetJob.artifacts.voice && budgetJob.artifacts.voice.tempo! < 1);

  console.log(`PASS reel pipeline: 5 step reali, ripresa idempotente, nessun doppio costo, QA tecnico ${job.artifacts.video.probe.durationSeconds}s, script inventati bloccati.`);
  console.log("PASS cinematic Reel: clips with actual motion, frozen video rejected, approved cap, resume without resubmitting, output and cover in review.");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
