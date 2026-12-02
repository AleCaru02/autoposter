import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import handler from "../api/cron.js";

const source = readFileSync(new URL("../api/cron.ts", import.meta.url), "utf8");
const config = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"));

assert.ok(config.crons.some((entry: { path?: string; schedule?: string }) => entry.path === "/api/cron" && entry.schedule === "0 * * * *"));
assert.match(source, /CRON_SECRET/);
assert.match(source, /UNAUTHORIZED_CRON/);
assert.match(source, /runLearningRuntime/);
assert.match(source, /runContentAutopilotSerialized\(env, \{ maxGenerations: 1 \}\)/);
assert.match(source, /Never publish here/);
assert.doesNotMatch(source, /processDuePublications/);
// 16/11: hourly read-only re-verification keeps "Collegato" truthful (no publishing, no AI).
assert.match(source, /revalidateSocialConnections\(/);
const social = readFileSync(new URL("../api/_lib/social.ts", import.meta.url), "utf8");
const reval = social.slice(social.indexOf("export async function revalidateSocialConnections"), social.indexOf("async function handleDisconnect"));
assert.match(reval, /interval '20 hours'/);
assert.doesNotMatch(reval, /publish|openai|processDue/i, "re-verification never publishes nor calls AI");

const keys = [
  "CRON_SECRET", "DATABASE_URL", "OPENAI_API_KEY", "SOCIAL_TOKEN_KEY",
  "AUTOPILOT_AI_ENABLED", "HISTORICAL_METRICS_ENABLED", "ASSET_BLOB_MIGRATION_ENABLED",
] as const;
const previous = keys.map(key => [key, process.env[key]] as const);
const originalFetch = globalThis.fetch;
let dbReads = 0;
try {
  for (const key of keys) delete process.env[key];
  process.env.CRON_SECRET = "qa-cron-secret";
  process.env.DATABASE_URL = "postgresql://test:test@db.example.invalid/neondb";
  globalThis.fetch = async (input, init) => {
    assert.equal(new URL(String(input)).hostname, "api.example.invalid");
    const body = JSON.parse(String(init?.body)) as { query: string };
    assert.match(body.query, /^select distinct profile\.id/);
    dbReads++;
    return Response.json({ fields: [], rows: [] });
  };
  for (const optedIn of [false, true]) {
    if (optedIn) process.env.AUTOPILOT_AI_ENABLED = "true";
    let response: { status?: number; body?: { learning: { ready: boolean }; autopilot: { generated: number }; autopilotBlock: string | null } } = {};
    const res = {
      status(status: number) { response.status = status; return res; },
      json(body: NonNullable<typeof response.body>) { response = { ...response, body }; return res; },
    };
    await handler({ method: "GET", headers: { authorization: "Bearer qa-cron-secret" } } as never, res as never);
    assert.equal(response.status, 200);
    assert.equal(response.body?.learning.ready, true);
    assert.equal(response.body?.autopilot.generated, 0);
    assert.equal(response.body?.autopilotBlock, optedIn ? "OPENAI_NOT_CONFIGURED" : null);
  }
  assert.equal(dbReads, 2, "learning must run with no AI key regardless of paid generation settings");
} finally {
  globalThis.fetch = originalFetch;
  for (const [key, value] of previous) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}
console.log("Vercel cron route: PASS (hourly, authenticated, budget-bounded, no social writes)");
