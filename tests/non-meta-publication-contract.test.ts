import assert from "node:assert/strict";
import { encryptTokenBundle, processDuePublications } from "../api/_lib/social.js";

const profileId = "11111111-1111-4111-8111-111111111111";
const jobId = "22222222-2222-4222-8222-222222222222";
const variantId = "33333333-3333-4333-8333-333333333333";
const eventId = "44444444-4444-4444-8444-444444444444";
const claim = "55555555-5555-4555-8555-555555555555";
const now = new Date().toISOString();
const env = {
  DATABASE_URL: "postgresql://test:test@db.example.invalid/neondb",
  SOCIAL_TOKEN_KEY: "local-fixture-key-long-enough",
  SOCIAL_PILOT_PROFILE_ID: profileId,
  SOCIAL_PILOT_MAX_DAILY: "1",
  SAFE_MODE: true,
};
const encrypted = await encryptTokenBundle({ accessToken: "test-destination-token", expiresAt: "2099-01-01T00:00:00Z" }, env.SOCIAL_TOKEN_KEY);
const oldFetch = globalThis.fetch;
let channel = "LINKEDIN";
let fingerprint = "approved-content";
let crossedBoundary = false;
let writes = 0;
let state = "";
let lostResponse = false;

function rows(row: Record<string, unknown>) {
  return Response.json({
    fields: Object.entries(row).map(([name, value]) => ({
      name, dataTypeID: value === null ? 25 : typeof value === "boolean" ? 16 : typeof value === "object" ? 3802 : 25,
    })),
    rows: [Object.values(row).map(value => value === null ? null : typeof value === "object" ? JSON.stringify(value) : String(value))],
  });
}

try {
  globalThis.fetch = async (input, init) => {
    const target = new URL(String(input));
    if (target.host === "api.example.invalid") {
      const sql = JSON.parse(String(init?.body)) as { query: string; params: unknown[] };
      if (sql.query.includes("select distinct profile_id")) return rows({ profile_id: profileId });
      if (sql.query.includes("select count(*)::int as n")) return rows({ n: 0 });
      if (sql.query.includes("claim_due_publication_jobs")) return rows({ id: jobId, profile_id: profileId, variant_id: variantId, provider: channel, scheduled_at: now, attempt_count: 1, claim_token: claim });
      if (sql.query.includes("is_demo_persistent_profile")) return rows({ demo: false });
      if (sql.query.includes("from public.profile_entitlements")) return rows({ capability_key: sql.params[1], enabled: true, limit_type: "UNLIMITED", limit_value: null, period_type: "NONE", source: "TEST", starts_at: null, ends_at: null });
      if (sql.query.includes("reserve_capability_usage")) return rows({ allowed: true, duplicate: false, event_id: eventId });
      if (sql.query.includes("attach_publication_usage_event")) return rows({ attached: true });
      if (sql.query.includes("from public.content_variants")) return rows({
        id: variantId, profile_id: profileId, provider: channel, format: "POST", hook: "Titolo fixture", caption: "Test esclusivamente locale.",
        qa_status: "PASS", workflow_status: "APPROVED", approval_status: "APPROVED", eligible: true,
        approved_by: "qa-owner", approved_at: now, qa_fingerprint: "approved-content", approved_fingerprint: fingerprint,
      });
      if (sql.query.includes("from public.social_connections")) return rows({ status: "ACTIVE", provider: channel, provider_account_id: channel === "LINKEDIN" ? "test-person" : "locations/42", token_reference: encrypted, metadata: { accountId: "accounts/99", accountType: "MEMBER" } });
      if (sql.query.includes("mark_publication_request_started")) {
        assert.deepEqual(sql.params, [jobId, claim]);
        crossedBoundary = true;
        return rows({ started: true });
      }
      if (sql.query.includes("complete_publication_job")) {
        assert.ok(crossedBoundary);
        assert.equal(sql.params[2], "fixture-remote-id");
        state = "PUBLISHED";
        return rows({ completed: true });
      }
      if (sql.query.includes("fail_publication_job")) {
        state = String(sql.params[5]) === "true" ? "OUTCOME_UNKNOWN" : String(sql.params[2]);
        return rows({ result: state === "OUTCOME_UNKNOWN" ? state : "FAILED" });
      }
      throw new Error("Unrecognized fixture SQL");
    }
    assert.ok(crossedBoundary, "approval and the durable request marker must precede the provider call");
    assert.equal(init?.method, "POST");
    const payload = JSON.parse(String(init?.body));
    writes++;
    if (channel === "LINKEDIN") {
      assert.equal(target.href, "https://api.linkedin.com/rest/posts");
      assert.equal(payload.author, "urn:li:person:test-person");
      assert.match(payload.commentary, /Test esclusivamente locale/);
      if (lostResponse) throw new Error("Simulated lost provider response");
      return new Response(null, { status: 201, headers: { "x-restli-id": "fixture-remote-id" } });
    }
    assert.equal(target.href, "https://mybusiness.googleapis.com/v4/accounts/99/locations/42/localPosts");
    assert.equal(payload.topicType, "STANDARD");
    assert.match(payload.summary, /Test esclusivamente locale/);
    return Response.json({ name: "fixture-remote-id" });
  };

  assert.equal((await processDuePublications(env)).published, 0);
  assert.equal(writes, 0);
  // Only the isolated fixture simulates an enabled publishing environment.
  const simulated = { ...env, SAFE_MODE: false };
  for (channel of ["LINKEDIN", "GBP"]) {
    crossedBoundary = false;
    state = "";
    const outcome = await processDuePublications(simulated);
    assert.equal(outcome.published, 1, `${channel}: ${state || JSON.stringify(outcome)}`);
    assert.equal(state, "PUBLISHED");
  }
  assert.equal(writes, 2);
  crossedBoundary = false;
  fingerprint = "changed";
  assert.equal((await processDuePublications(simulated)).failed, 1);
  assert.equal(state, "CONTENT_NOT_APPROVED");
  assert.equal(writes, 2);
  fingerprint = "approved-content";
  channel = "LINKEDIN";
  lostResponse = true;
  const ambiguous = await processDuePublications(simulated);
  assert.equal(ambiguous.reviewRequired, 1);
  assert.equal(ambiguous.retryScheduled, 0);
  assert.equal(state, "OUTCOME_UNKNOWN");
  assert.equal(writes, 3);
} finally {
  globalThis.fetch = oldFetch;
}

console.log("LinkedIn and GBP publication contract: PASS (fixtures only, no external writes)");
