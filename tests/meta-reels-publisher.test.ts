import assert from "node:assert/strict";
import { classifyProviderFailure, validatedReelVideoUrl, publishInstagramReel, publishFacebookReel } from "../api/_lib/social.js";

const valid = {
  video_asset_id: "01234567-89ab-cdef-0123-456789abcdef",
  video_storage_url: "https://abc123.public.blob.vercel-storage.com/reels/example.mp4",
  video_mime_type: "video/mp4",
  video_quality_status: "PASS",
  video_identity_status: "NOT_REQUIRED",
  video_width: 1080,
  video_height: 1920,
};
assert.equal(validatedReelVideoUrl(valid), valid.video_storage_url);
assert.throws(() => validatedReelVideoUrl({ ...valid, video_quality_status: "PENDING" }), /REEL_MEDIA_NOT_VERIFIED/);
assert.throws(() => validatedReelVideoUrl({ ...valid, video_identity_status: "PENDING" }), /REEL_MEDIA_NOT_VERIFIED/);
assert.throws(() => validatedReelVideoUrl({ ...valid, video_width: 720 }), /REEL_MEDIA_NOT_VERIFIED/);
assert.throws(() => validatedReelVideoUrl({ ...valid, video_storage_url: "http://abc123.public.blob.vercel-storage.com/reels/video.mp4" }), /REEL_MEDIA_URL_UNTRUSTED/);
assert.throws(() => validatedReelVideoUrl({ ...valid, video_storage_url: "https://evil.example/reels/video.mp4" }), /REEL_MEDIA_URL_UNTRUSTED/);
assert.throws(() => validatedReelVideoUrl({ ...valid, video_storage_url: "https://abc123.public.blob.vercel-storage.com/reels/video.png" }), /REEL_MEDIA_URL_UNTRUSTED/);
const pending = classifyProviderFailure("INSTAGRAM", "REEL_PUBLISH", 400, true, { providerCode: 9007, providerSubcode: 2207027 });
assert.equal(pending.code, "INSTAGRAM_MEDIA_NOT_READY");
assert.equal(pending.retryable, true);
assert.equal(pending.outcomeUnknown, false);
const uncertain = classifyProviderFailure("INSTAGRAM", "REEL_PUBLISH", 400, true, { providerCode: 4, providerSubcode: 2207051 });
assert.equal(uncertain.code, "PROVIDER_OUTCOME_UNKNOWN");
assert.equal(uncertain.retryable, false);
assert.equal(uncertain.outcomeUnknown, true);
const timeout = classifyProviderFailure("FACEBOOK", "REEL_FINISH", null, true);
assert.equal(timeout.outcomeUnknown, true);

const variant = {
  ...valid,
  format: "REEL", hook: "Consigli immobiliari", caption: "Tre consigli pratici per proprietari a Milano",
  cta: "Segui per approfondire", hashtags: ["#milano"], provider: "INSTAGRAM",
};
const connection = { provider_account_id: "123456" };
const bundle = { accessToken: "fake-test-token" };
const originalFetch = globalThis.fetch;
let requests = 0;
let boundaryCalls = 0;
try {
  globalThis.fetch = async () => {
    requests++;
    throw new Error("Unexpected external request");
  };
  const beforeVisibleWrite = async () => { boundaryCalls++; };
  for (const SAFE_MODE of [true, false, undefined]) {
    const env = { SAFE_MODE, META_GRAPH_VERSION: "v26.0", META_WRITE_ENABLED: true };
    await assert.rejects(
      publishInstagramReel(variant as never, connection as never, bundle, env, beforeVisibleWrite),
      { message: "pending_simulated" },
    );
    await assert.rejects(
      publishFacebookReel({ ...variant, provider: "FACEBOOK" } as never, connection as never, bundle, env, beforeVisibleWrite),
      { message: "pending_simulated" },
    );
  }
  assert.equal(requests, 0, "Meta media creation and upload must never reach the provider");
  assert.equal(boundaryCalls, 0, "blocked jobs must not mark a provider request as started");
} finally {
  globalThis.fetch = originalFetch;
}

console.log("Meta Reels safety and failure classification: PASS");
