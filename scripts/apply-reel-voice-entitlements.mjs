import { readFile } from "node:fs/promises";
import { neon } from "@neondatabase/serverless";

// Explicit, deployment-scoped migration. Regular preview and production builds are read-only.
if (process.env.AUTOP_APPLY_REEL_VOICE_ENTITLEMENTS === "1") {
  if (process.env.VERCEL_ENV !== "production" || !process.env.DATABASE_URL) {
    throw new Error("REEL_VOICE_MIGRATION_REQUIRES_PRODUCTION_DATABASE");
  }
  const migration = new URL("../db/migrations/20261204_zz_commercial_reel_voice.sql", import.meta.url);
  const commands = (await readFile(migration, "utf8")).split(";")
    .map((command) => command.trim())
    .filter((command) => command && command !== "BEGIN" && command !== "COMMIT");
  if (commands.length !== 2) throw new Error("REEL_VOICE_MIGRATION_UNEXPECTED_STATEMENTS");
  try {
    const sql = neon(process.env.DATABASE_URL);
    await sql.transaction(commands.map((command) => sql.query(command)));
    const [result] = await sql`
      select count(*)::int as enabled
      from public.entitlement_package_capabilities c
      join public.entitlement_package_capabilities reel using (package_key, package_version)
      where c.package_key in ('billing_essenziale','billing_crescita','billing_studio') and c.package_version=1
        and reel.capability_key='video.reel.budget.script'
        and c.capability_key in ('ai.voice.tts','ai.reel.script') and c.enabled
        and c.limit_value=reel.limit_value * case when c.capability_key='ai.voice.tts' then 2 else 1 end`;
    if (result?.enabled !== 6) throw new Error("REEL_VOICE_MIGRATION_VERIFICATION_FAILED");
    console.log("REEL_VOICE_ENTITLEMENTS_APPLIED: 6 commercial plan entries verified");
  } catch {
    throw new Error("REEL_VOICE_MIGRATION_FAILED");
  }
}
