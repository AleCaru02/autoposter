import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { CAPABILITY_REGISTRY, capabilityCanBeCommerciallyAssigned } from "../api/_lib/capabilities.js";
import { COMMERCIAL_GUARDED_V1, PERSONAL_OPERATOR_V1, validateEntitlementPackage } from "../api/_lib/plan-packages.js";
import { plans } from "../src/features/billing/plans.js";

const packageDefinition = validateEntitlementPackage(COMMERCIAL_GUARDED_V1);
const assignable = Object.keys(CAPABILITY_REGISTRY).filter((key) => capabilityCanBeCommerciallyAssigned(key as keyof typeof CAPABILITY_REGISTRY));
assert.deepEqual(packageDefinition.capabilities.map((entry) => entry.capabilityKey), assignable);
assert.equal(packageDefinition.capabilities.some((entry) => entry.enabled && entry.limitType === "UNLIMITED"), false);
assert.equal(packageDefinition.capabilities.some((entry) => entry.enabled && entry.limitValue === null), false);
assert.equal(packageDefinition.hardMonthlyProviderCostCapUsd, 5);
assert.equal(packageDefinition.lifecycle, "DRAFT", "package must not be assignable before FASE 4F provider-budget certification");

const enabled = Object.fromEntries(packageDefinition.capabilities.filter((entry) => entry.enabled).map((entry) => [entry.capabilityKey, entry]));
assert.deepEqual(Object.keys(enabled), ["brand.analyze", "ai.content.generate_text", "ai.strategy.generate", "ai.image.generate"]);
assert.equal(enabled["ai.image.generate"]?.limitValue, 20);
assert.equal(enabled["ai.content.generate_text"]?.limitValue, 30);

const personal = validateEntitlementPackage(PERSONAL_OPERATOR_V1);
assert.equal(personal.lifecycle, "ACTIVE");
assert.equal(personal.hardMonthlyProviderCostCapUsd, 5);
assert.deepEqual(personal.capabilities.map((entry) => entry.capabilityKey), assignable);
assert.equal(personal.capabilities.every((entry) => entry.enabled), true);
assert.equal(personal.capabilities.some((entry) => entry.limitType === "UNLIMITED"), false);
assert.equal(personal.capabilities.some((entry) => entry.limitValue === null), false);
assert.equal(personal.capabilities.find((entry) => entry.capabilityKey === "autopilot.hourly")?.limitValue, 24);
assert.equal(personal.capabilities.find((entry) => entry.capabilityKey === "social.publish.scheduled")?.enabled, true);

const personalMigration = readFileSync(new URL("../db/migrations/20260922_personal_operator_package.sql", import.meta.url), "utf8");
assert.match(personalMigration, /'personal_operator'\s*,\s*1\s*,\s*'ACTIVE'/);
assert.match(personalMigration, /'social\.facebook\.connect'\s*,\s*true/);
assert.match(personalMigration, /'social\.instagram\.publish'\s*,\s*true/);
assert.match(personalMigration, /'social\.gbp\.publish'\s*,\s*true/);
assert.match(personalMigration, /'autopilot\.manage'\s*,\s*true/);
assert.doesNotMatch(personalMigration, /'UNLIMITED'/);

const migration = readFileSync(new URL("../db/migrations/20260905_fase4e_plan_packaging.sql", import.meta.url), "utf8");
const higgsfieldMigration = readFileSync(new URL("../db/migrations/20260929_z_higgsfield_personal_brand_image_engine.sql", import.meta.url), "utf8");
const contentQaMigration = readFileSync(new URL("../db/migrations/20260930_content_qa.sql", import.meta.url), "utf8");
const reelMigration = readFileSync(new URL("../db/migrations/20261114_reel_render_jobs.sql", import.meta.url), "utf8");
const avatarMigration = readFileSync(new URL("../db/migrations/20261117_identity_avatar.sql", import.meta.url), "utf8");
const budgetReelMigration = readFileSync(new URL("../db/migrations/20261202_zz_reel_budget_video.sql", import.meta.url), "utf8");
const formatQuotaMigration = readFileSync(new URL("../db/migrations/20261204_commercial_format_quotas.sql", import.meta.url), "utf8");
const packageMigrationChain = `${migration}\n${higgsfieldMigration}\n${contentQaMigration}\n${reelMigration}\n${avatarMigration}\n${budgetReelMigration}\n${formatQuotaMigration}`;
for (const plan of plans) {
  assert.ok(formatQuotaMigration.includes(`('billing_${plan.key}', ${plan.profiles}, ${plan.posts}, ${plan.carousels}, ${plan.stories}, ${plan.reels}, ${plan.images},`), `${plan.name} quotes must match the database`);
  assert.equal(plan.images, plan.posts + plan.carousels * 5 + plan.stories);
}
assert.match(budgetReelMigration, /'personal_operator', 1, 'video\.reel\.budget\.script', true, 'COUNT_PER_MONTH', 30/);
assert.match(budgetReelMigration, /'personal_operator', 1, 'video\.reel\.clip\.generate', true, 'COUNT_PER_MONTH', 180/);
assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.entitlement_packages/i);
assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.entitlement_package_capabilities/i);
assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.profile_entitlement_package_assignments/i);
assert.match(migration, /apply_entitlement_package[\s\S]+SECURITY DEFINER/i);
assert.match(migration, /REVOKE ALL ON FUNCTION public\.apply_entitlement_package[\s\S]+authenticated/i);
assert.match(migration, /DROP TRIGGER IF EXISTS profile_entitlements_bootstrap_trigger/i);
assert.match(migration, /WHERE package_key=p_package_key AND version=p_package_version AND lifecycle='ACTIVE'/i);
for (const entry of packageDefinition.capabilities) {
  assert.match(packageMigrationChain, new RegExp(`'${entry.capabilityKey.replaceAll(".", "\\.")}'`), `SQL package migration chain missing ${entry.capabilityKey}`);
}

console.log("FASE 4E plan packaging regression: PASS");
