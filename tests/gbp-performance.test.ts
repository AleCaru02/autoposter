import assert from "node:assert/strict";
import { gbpPerformanceRange, gbpPerformanceUrl, summarizeGbpPerformance } from "../api/_lib/gbp-performance.js";
import { encryptTokenBundle, handleSocialApi } from "../api/_lib/social.js";

const range = gbpPerformanceRange(new Date("2026-03-03T23:59:59Z"));
assert.deepEqual(range, { startDate: "2026-01-31", endDate: "2026-03-01" });
const url = gbpPerformanceUrl("locations/42", range);
assert.equal(url.pathname, "/v1/locations/42:fetchMultiDailyMetricsTimeSeries");
assert.equal(url.searchParams.get("dailyRange.startDate.day"), "31");
assert.equal(url.searchParams.get("dailyRange.endDate.month"), "3");
assert.equal(url.searchParams.getAll("dailyMetrics").length, 7);
assert.throws(() => gbpPerformanceUrl("https://example.invalid", range), /GBP_LOCATION_MISSING/);

const count = (year: number, month: number, day: number, value?: string) => ({ date: { year, month, day }, value });
const series = {
  multiDailyMetricTimeSeries: [{ dailyMetricTimeSeries: [
    { dailyMetric: "WEBSITE_CLICKS", timeSeries: { datedValues: [
      count(2026, 1, 31, "4"), count(2026, 2, 1), count(2026, 2, 1),
      count(2026, 2, 31, "99"), count(2026, 3, 2, "50"),
    ] } },
    { dailyMetric: "CALL_CLICKS", timeSeries: { datedValues: [count(2026, 2, 1)] } },
    { dailyMetric: "WEBSITE_CLICKS", dailySubEntityType: { dayOfWeek: "MONDAY" }, timeSeries: { datedValues: [count(2026, 2, 1, "7")] } },
  ] }],
};
const totals = summarizeGbpPerformance(series, range).metrics;
assert.deepEqual(totals.find(item => item.key === "WEBSITE_CLICKS"), { key: "WEBSITE_CLICKS", days: 2, total: 4 });
assert.deepEqual(totals.find(item => item.key === "CALL_CLICKS"), { key: "CALL_CLICKS", days: 1, total: 0 });
assert.deepEqual(totals.find(item => item.key === "BUSINESS_DIRECTION_REQUESTS"), { key: "BUSINESS_DIRECTION_REQUESTS", days: 0, total: null });

const profileId = "11111111-1111-4111-8111-111111111111";
const env = { DATABASE_URL: "postgresql://test:test@db.example.invalid/neondb", SOCIAL_TOKEN_KEY: "local-fixture-key-long-enough", GOOGLE_CLIENT_ID: "qa-client", GOOGLE_CLIENT_SECRET: "qa-secret", SAFE_MODE: true };
const authBundle = { accessToken: "qa-read-token", refreshToken: "qa-renew-token", expiresAt: "2099-01-01T00:00:00Z" };
const connection = {
  status: "ACTIVE",
  provider_account_id: "locations/42",
  token_reference: await encryptTokenBundle(authBundle, env.SOCIAL_TOKEN_KEY),
  metadata: '{"locationName":"locations/42"}',
};

const path = `https://app.example.invalid/api/social/gbp-performance?profileId=${profileId}`;
const invoke = async (target = path, auth = true, method = "GET") => {
  const response = await handleSocialApi(new Request(target, { method, headers: auth ? { Authorization: "Bearer fixture-jwt" } : {} }), env);
  return { status: response!.status, cache: response!.headers.get("cache-control"), data: await response!.json() };
};
const originalFetch = globalThis.fetch;
let permitted = true, dbReads = 0, metricsReads = 0, renewals = 0, stale = false, throttled = false;
try {
  globalThis.fetch = async (input, init) => {
    const target = new URL(String(input));
    if (target.host.endsWith(".neon.tech") && target.pathname.endsWith("/profiles")) {
      assert.equal(target.searchParams.get("id"), "eq." + profileId);
      assert.equal(new Headers(init?.headers).get("authorization"), "Bearer fixture-jwt");
      return Response.json(permitted ? [{ id: profileId }] : []);
    }
    if (target.host === "api.example.invalid") {
      const sql = JSON.parse(String(init?.body)) as { query: string; params: string[] };
      assert.match(sql.query, /from public\.social_connections/);
      assert.deepEqual(sql.params, [profileId, "GBP"]);
      dbReads++;
      const fields = Object.keys(connection).map(name => ({ name, dataTypeID: name === "metadata" ? 3802 : 25 }));
      return Response.json({ fields, rows: [Object.values(connection)] });
    }
    if (target.host === "oauth2.googleapis.com") {
      assert.equal(init?.method, "POST");
      assert.equal((init!.body as URLSearchParams).get("grant_type"), "refresh_token");
      renewals++;
      return Response.json({ access_token: "qa-new-read-token", expires_in: 3600 });
    }
    assert.equal(target.host, "businessprofileperformance.googleapis.com");
    assert.equal(target.pathname, "/v1/locations/42:fetchMultiDailyMetricsTimeSeries");
    assert.equal(init?.method ?? "GET", "GET");
    metricsReads++;
    if (throttled) return Response.json({ error: "fixture rate limit" }, { status: 429 });
    if (stale && new Headers(init?.headers).get("authorization") === "Bearer qa-read-token") return Response.json({}, { status: 401 });
    const dates = gbpPerformanceRange().startDate.split("-").map(Number);
    return Response.json({ multiDailyMetricTimeSeries: [{ dailyMetricTimeSeries: [
      { dailyMetric: "WEBSITE_CLICKS", timeSeries: { datedValues: [count(dates[0], dates[1], dates[2], "4")] } },
    ] }] });
  };

  assert.equal((await invoke(path, false)).status, 401);
  assert.equal((await invoke(path, true, "POST")).status, 405);
  permitted = false;
  assert.equal((await invoke()).status, 404);
  assert.equal(dbReads, 0, "a caller outside the profile must never reach stored credentials");
  assert.equal(metricsReads, 0);
  permitted = true;
  const response = await invoke(path + "&location=999");
  assert.equal(response.status, 200);
  assert.equal(response.cache, "no-store");
  assert.equal(response.data.metrics.find((metric: { key: string }) => metric.key === "WEBSITE_CLICKS").total, 4);
  assert.ok(!JSON.stringify(response.data).includes("qa-read-token"));
  assert.equal(renewals, 0);

  stale = true;
  assert.equal((await invoke()).status, 200);
  assert.equal(renewals, 1, "a revoked access token is renewed once before retrying");
  throttled = true;
  const readsBefore = metricsReads;
  const limited = await invoke();
  assert.equal(limited.status, 429);
  assert.equal(limited.data.error, "GBP_RATE_LIMITED");
  assert.equal(metricsReads, readsBefore + 1, "a 429 must not loop over the provider");
} finally {
  globalThis.fetch = originalFetch;
}
console.log("GBP performance: PASS (scope, period, zero vs missing, refresh, rate limit, read-only)");
