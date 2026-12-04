import assert from "node:assert/strict";
import { mkdirSync, readFileSync } from "node:fs";
import { chromium, webkit, devices } from "playwright";
import { spawn } from "node:child_process";

const base = (process.env.UI_SMOKE_BASE || "http://127.0.0.1:4173").replace(/\/$/, "");
const engineName = process.env.UI_QA_BROWSER || "chromium";
if (!["chromium", "webkit"].includes(engineName)) throw new Error("UI_QA_BROWSER_UNSUPPORTED");
function contextOptions(viewport) {
  const { defaultBrowserType: _, ...iphone } = devices["iPhone 13"];
  return { ...(engineName === "webkit" && viewport.width <= 760 ? iphone : {}), viewport };
}

let localServer = null;
async function startLocalServer() {
  if (process.env.UI_SMOKE_START_LOCAL !== "1") return;
  localServer = spawn("npm", ["run", process.env.UI_SMOKE_PREVIEW === "1" ? "preview" : "dev", "--", "--host", "127.0.0.1", "--port", "4173"], {
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
    detached: process.platform !== "win32",
  });
  await new Promise((resolve, reject) => {
    let settled = false;
    let timeout;
    const finish = (callback, value) => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      callback(value);
    };
    const onData = (chunk) => {
      const output = String(chunk).replace(/\x1b\[[0-9;]*m/g, "");
      if (/Local:|ready in/i.test(output)) finish(resolve);
    };
    localServer.stdout?.on("data", onData);
    localServer.stderr?.on("data", onData);
    localServer.once("exit", (code) => finish(reject, new Error("UI_QA_VITE_EXIT_" + code)));
    timeout = setTimeout(() => finish(reject, new Error("UI_QA_VITE_START_TIMEOUT")), 15000);
  });
}

function stopLocalServer() {
  if (!localServer) return;
  const child = localServer;
  localServer = null;
  try {
    if (!child.killed) {
      if (process.platform !== "win32" && child.pid) process.kill(-child.pid, "SIGTERM");
      else child.kill("SIGTERM");
    }
  } catch {
    try { child.kill("SIGTERM"); } catch { /* already stopped */ }
  }
  child.stdout?.destroy();
  child.stderr?.destroy();
  child.unref();
}

const dataApiHost = "ep-divine-band-arrkz7vq.apirest.c-4.us-west-2.aws.neon.tech";
const profileId = "10000000-0000-4000-8000-000000000001";
const contentId = "10000000-0000-4000-8000-000000000002";
const variantId = "10000000-0000-4000-8000-000000000003";
const jobId = "10000000-0000-4000-8000-000000000004";
const now = new Date();
const future = new Date(now.getTime() + 48 * 60 * 60 * 1000).toISOString();
const updatedAt = now.toISOString();

const profile = {
  id: profileId,
  name: "UI QA",
  slug: "ui-qa",
  website_url: "https://example.test",
  industry: "Servizi",
  timezone: "Europe/Rome",
  locale: "it-IT",
  onboarding_completed: true,
  created_at: "2026-10-01T00:00:00.000Z",
  profile_type: "BUSINESS",
  tenant_type: "QA_EPHEMERAL",
  external_publishing_enabled: false,
};

const contentItem = {
  id: contentId,
  profile_id: profileId,
  topic: "Contenuto UI QA",
  objective: "Test responsive",
  title: "Contenuto in revisione",
  status: "IN_REVIEW",
  pillar: "Educazione",
  source_profile_id: null,
  source_profile_ids: [],
  source_refs: [],
  audience: {},
  fact_provenance: [],
  editorial_cta: null,
  source_mix_approved: false,
  decision_record: {},
  created_at: updatedAt,
  updated_at: updatedAt,
};

const variant = {
  id: variantId,
  content_id: contentId,
  profile_id: profileId,
  provider: "FACEBOOK",
  format: "POST",
  eligible: true,
  hook: "Un contenuto leggibile anche da iPhone",
  caption: "Questo testo serve esclusivamente a verificare la leggibilità della schermata Revisioni sui viewport richiesti.",
  cta: "Scopri di più",
  hashtags: ["#uiqa"],
  visual_brief: "Grafica editoriale semplice.",
  image_asset_id: null,
  visual_generation_status: "FAIL",
  visual_generation_error: "OPENAI_IMAGE_HTTP_429_CREDIT_BALANCE_EXHAUSTED",
  visual_generation_operation_id: null,
  visual_generation_started_at: null,
  visual_generation_updated_at: updatedAt,
  alt_text: "Visuale di test",
  approval_status: "PENDING",
  approval_mode: "MANUAL",
  workflow_status: "REVIEW",
  approved_by: null,
  approved_at: null,
  rejected_reason: null,
  approved_fingerprint: null,
  factual_basis: [],
  qa_status: "FAIL",
  qa_fingerprint: null,
  qa_result: { copyStatus: "PASS", visualStatus: "FAIL", reasons: ["Visuale non disponibile"], visual: { result: { verdict: "FAIL", reason: "Il titolo occupa troppo spazio e non rispetta il brief." } } },
  qa_checked_at: updatedAt,
  created_at: updatedAt,
  updated_at: updatedAt,
};

const calendarJob = {
  id: jobId,
  profile_id: profileId,
  variant_id: variantId,
  provider: "FACEBOOK",
  state: "SCHEDULED",
  scheduled_at: future,
  idempotency_key: "ui-qa-job",
  attempt_count: 0,
  next_attempt_at: null,
  failure_code: null,
  outcome_unknown: false,
  remote_post_id: null,
  published_at: null,
  last_error: null,
  execution_mode: "REAL_EXTERNAL",
  created_at: updatedAt,
  updated_at: updatedAt,
};

const metric = {
  id: "10000000-0000-4000-8000-000000000005",
  provider: "FACEBOOK",
  external_post_id: "fixture-post-read-only",
  format: "POST",
  topic: "Contenuto storico fixture",
  published_at: "2026-09-30T10:00:00.000Z",
  captured_at: "2026-10-01T10:00:00.000Z",
  metrics: { impressions: 120, reach: 85, likes: 7, comments: 0 },
  source: "PROVIDER_API",
  data_origin: "QA_FIXTURE",
};

const providerBase = {
  configured: true,
  configurationIssues: [],
  expiresAt: null,
  lastValidatedAt: updatedAt,
  candidates: [],
  lastError: null,
  capabilities: { publish: ["POST"], note: "Fixture read only" },
};

const socialStatus = {
  safeMode: "ON",
  providers: [
    { ...providerBase, provider: "FACEBOOK", status: "ACTIVE", accountId: "page-fixture", accountName: "Pagina UI QA", permissions: ["pages_read_engagement"], accountType: "PAGE", readiness: { state: "PASS_REAL", detail: "Collegamento disponibile." } },
    { ...providerBase, provider: "INSTAGRAM", status: "DISCONNECTED", accountId: null, accountName: null, permissions: [], accountType: null, readiness: { state: "USER_ACTION_REQUIRED", detail: "Collega un account Instagram." } },
    { ...providerBase, provider: "LINKEDIN", status: "DISCONNECTED", accountId: null, accountName: null, permissions: [], accountType: null, readiness: { state: "USER_ACTION_REQUIRED", detail: "Collega un account LinkedIn." } },
    { ...providerBase, provider: "GBP", configured: false, configurationIssues: ["Configurazione non completata"], status: "NOT_CONNECTED", accountId: null, accountName: null, permissions: [], accountType: null, readiness: { state: "BLOCKED_PROVIDER", detail: "Provider da configurare." } },
  ],
};

function cors(origin) {
  return {
    "access-control-allow-origin": origin,
    "access-control-allow-credentials": "true",
    "access-control-allow-headers": "*",
    "access-control-allow-methods": "GET,HEAD,OPTIONS",
    "access-control-expose-headers": "content-range,content-location",
    "content-type": "application/json; charset=utf-8",
  };
}

function rowsForTable(table, url) {
  if (table === "content_items") return [contentItem];
  if (table === "content_variants") return [variant];
  if (table === "publication_jobs") return [calendarJob, { ...calendarJob, id: "10000000-0000-4000-8000-000000000009", provider: "LINKEDIN", scheduled_at: "2020-01-01T12:00:00Z" }];
  if (table === "metric_snapshots") return [metric];
  if (table === "learning_insights") return [];
  if (table === "social_connections") return [{ id: "10000000-0000-4000-8000-000000000006", profile_id: profileId, status: "ACTIVE" }];
  if (table === "content_strategies") return [{ platform_strategy: {
    autopilotEnabled: true,
    researchMode: "BALANCED",
    aiEditorialPlanGeneratedAt: now.toISOString(),
    aiEditorialPlan: { items: [
      { dayOffset: 0, provider: "INSTAGRAM", contentType: "POST", topicDirection: "Come scegliere una gestione professionale", objective: "Educare il proprietario" },
      { dayOffset: 2, provider: "FACEBOOK", contentType: "CAROUSEL", topicDirection: "Le domande più comuni prima di affidare un immobile", objective: "Rispondere alle domande" }
    ] },
  } }];
  if (table === "content_carousel_slides" || table === "assets" || table === "schedules") return [];
  if (table === "profile_entitlements" || table === "capability_usage_buckets") return [];
  if (table === "website_scans") return [{
    id: "10000000-0000-4000-8000-000000000010", state: "COMPLETE", root_url: profile.website_url,
    discovered_pages: 1, analyzed_pages: 1, skipped_pages: 0, failed_pages: 0, page_limit: 20,
    created_at: updatedAt, finished_at: updatedAt, error: null,
  }];
  if (table === "website_pages") return [{
    id: "10000000-0000-4000-8000-000000000011",
    url: profile.website_url + "/analisi-di-una-pagina-con-un-indirizzo-che-deve-poter-andare-a-capo",
    status: "ANALYZED", title: "Pagina di prova", depth: 1, skip_reason: null, error: null,
  }];
  if (table === "brand_profiles") return [];
  return [];
}

async function installFixtureRoutes(page, { authenticated = true, socialFailure = false } = {}) {
  const blockedWrites = [];
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method().toUpperCase();

    if (url.hostname === dataApiHost) {
      if (method === "OPTIONS") {
        await route.fulfill({ status: 204, headers: cors(base) });
        return;
      }
      if (method === "POST" && url.pathname.endsWith("/rpc/customer_ai_budget_overview")) {
        await route.fulfill({ headers: cors(base), json: [{
          account_hard_cap_eur: 50, account_spend_eur: 0, account_remaining_eur: 50,
          activity_hard_cap_eur: 20, activity_spend_eur: 0, activity_remaining_eur: 20,
        }] });
        return;
      }
      if (!["GET", "HEAD"].includes(method)) {
        blockedWrites.push(method + " " + url.pathname);
        await route.fulfill({ status: 418, headers: cors(base), body: JSON.stringify({ error: "UI_QA_EXTERNAL_WRITE_BLOCKED" }) });
        return;
      }
      const table = url.pathname.split("/").filter(Boolean).at(-1) || "";
      const rows = rowsForTable(table, url);
      const headers = { ...cors(base), "content-range": rows.length ? "0-" + (rows.length - 1) + "/" + rows.length : "*/0" };
      await route.fulfill(method === "HEAD"
        ? { status: 200, headers }
        : { status: 200, headers, body: JSON.stringify(rows) });
      return;
    }

    if (url.origin === base && url.pathname.startsWith("/api/auth/")) {
      if (url.pathname.endsWith("/get-session")) {
        await route.fulfill({
          status: 200,
          headers: { "content-type": "application/json", "cache-control": "no-store" },
          body: JSON.stringify(authenticated ? {
            session: { id: "ui-qa-session", token: "fixture-session-token", userId: "ui-qa-user", expiresAt: "2099-01-01T00:00:00.000Z" },
            user: { id: "ui-qa-user", name: "UI QA", email: "ui-qa@example.invalid" },
          } : null),
        });
        return;
      }
      if (url.pathname.endsWith("/token")) {
        await route.fulfill({ status: authenticated ? 200 : 401, headers: { "content-type": "application/json" }, body: JSON.stringify(authenticated ? { token: "fixture.header.signature" } : { error: "AUTH_REQUIRED" }) });
        return;
      }
      if (!["GET", "HEAD"].includes(method)) {
        blockedWrites.push(method + " " + url.pathname);
        await route.fulfill({ status: 418, headers: { "content-type": "application/json" }, body: JSON.stringify({ error: "UI_QA_AUTH_WRITE_BLOCKED" }) });
        return;
      }
    }

    if (url.origin === base && url.pathname === "/api/profile-bootstrap") {
      if (method !== "GET") blockedWrites.push(method + " " + url.pathname);
      await route.fulfill({ status: 200, headers: { "content-type": "application/json" }, body: JSON.stringify({ profiles: [profile] }) });
      return;
    }

    if (url.origin === base && url.pathname === "/api/social/status") {
      if (method !== "GET") blockedWrites.push(method + " " + url.pathname);
      await route.fulfill({
        status: socialFailure ? 500 : 200,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(socialFailure ? { error: "SOCIAL_STATUS_FAILED" } : socialStatus),
      });
      return;
    }

    if (url.origin === base && url.pathname === "/api/social/gbp-performance") {
      if (method !== "GET") blockedWrites.push(method + " " + url.pathname);
      assert.equal(url.searchParams.get("profileId"), profileId);
      await route.fulfill({ json: {
        startDate: "2026-09-01", endDate: "2026-09-30",
        metrics: [{ key: "WEBSITE_CLICKS", total: 17, days: 30 }, { key: "CALL_CLICKS", total: null, days: 0 }],
      } });
      return;
    }

    if (url.origin === base && method === "GET" && url.pathname === "/api/render/status") {
      await route.fulfill({ json: { engine: { ready: false, missing: ["REEL_ENGINE_ENABLED"], dryRunAvailable: false }, jobs: [] } });
      return;
    }

    if (url.origin === base && method === "GET" && url.pathname === "/api/assets") {
      await route.fulfill({ json: { assets: [], variants: [] } });
      return;
    }

    if (url.origin === base && method === "GET" && url.pathname === "/api/ai-budget-recommendation") {
      await route.fulfill({ json: { recommendation: null } });
      return;
    }

    if (url.origin === base && method === "GET" && url.pathname === "/api/avatar/status") {
      await route.fulfill({ json: {
        storage: { configured: false, private: true, readUrlTtlSeconds: 300 },
        consent: null, assets: [], providers: [],
        setup: { provider: "HEYGEN", face_status: "NOT_STARTED", voice_status: "NOT_STARTED", missing: ["CONSENT", "VIDEO"], cost_usd: 0, live: { live: false, missing: [] } },
      } });
      return;
    }

    if (url.origin === base && process.env.UI_SMOKE_START_LOCAL === "1" && url.pathname.startsWith("/api/_lib/") && ["GET", "HEAD"].includes(method)) {
      await route.continue();
      return;
    }

    if (url.origin === base && url.pathname.startsWith("/api/")) {
      console.error("UI_QA_UNEXPECTED_API", method, url.pathname);
      if (!["GET", "HEAD"].includes(method)) blockedWrites.push(method + " " + url.pathname);
      await route.fulfill({
        status: 418,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ error: "UI_QA_UNEXPECTED_API_CALL" }),
      });
      return;
    }

    await route.continue();
  });
  return blockedWrites;
}

async function layout(page) {
  return page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    innerWidth: window.innerWidth,
  }));
}

async function assertNoDocumentOverflow(page, label) {
  const value = await layout(page);
  if (value.scrollWidth > value.clientWidth + 2) {
    const overflow = await page.evaluate(() => [...document.querySelectorAll("body *")].map((node) => ({ tag: node.tagName, className: typeof node.className === "string" ? node.className : "", right: Math.round(node.getBoundingClientRect().right), width: Math.round(node.getBoundingClientRect().width), scrollWidth: node.scrollWidth, clientWidth: node.clientWidth, overflowX: getComputedStyle(node).overflowX })).filter((node) => node.right > document.documentElement.clientWidth + 2 || (node.clientWidth > 0 && node.scrollWidth > node.clientWidth + 2 && !["auto", "scroll"].includes(node.overflowX))).slice(0, 12));
    console.log("UI_OVERFLOW_ELEMENTS", JSON.stringify({ label, elements: overflow }));
    if (label.endsWith("/app/brand")) {
      const fields = await page.locator(".brand-kit-panel label").evaluateAll((nodes) => nodes.map((node) => ({
        title: node.querySelector("span")?.textContent,
        width: node.clientWidth,
        scroll: node.scrollWidth,
        children: [...node.children].map((child) => [child.tagName, child.clientWidth, child.scrollWidth]),
      })));
      console.log("UI_BRAND_FIELDS", JSON.stringify(fields));
    }
    console.log("UI_REEL_FORM_LAYOUT", JSON.stringify(await page.locator(".reel-create-row label,.reel-create-row select").evaluateAll((nodes) => nodes.map((node) => { const css = getComputedStyle(node); return { tag: node.tagName, width: node.getBoundingClientRect().width, minWidth: css.minWidth, maxWidth: css.maxWidth, overflow: css.overflowX, columns: css.gridTemplateColumns }; }))));
  }
  assert.ok(value.scrollWidth <= value.clientWidth + 2, label + " document overflow " + value.scrollWidth + " > " + value.clientWidth);
}

async function open(page, path, heading) {
  const response = await page.goto(base + path, { waitUntil: "domcontentloaded", timeout: 30000 });
  assert.ok(response && response.status() < 500, path + " document unavailable");
  try {
    await page.getByRole("heading", { name: heading, exact: true }).waitFor({ state: "visible", timeout: 15000 });
  } catch (reason) {
    const body = (await page.locator("body").innerText().catch(() => "")).slice(0, 1200);
    throw new Error("UI_QA_HEADING_TIMEOUT " + path + " -> " + heading + " | body=" + JSON.stringify(body) + " | cause=" + (reason instanceof Error ? reason.message : String(reason)));
  }
}

async function verifyAuthenticatedViewport(browser, viewport, label) {
  const context = await browser.newContext(contextOptions(viewport));
  const page = await context.newPage();
  const blockedWrites = await installFixtureRoutes(page);
  const critical = [];
  page.on("pageerror", (error) => critical.push("pageerror:" + error.message));
  page.on("console", (message) => { if (message.type() === "error") critical.push("console:" + message.text()); });

  try {
    await open(page, "/app/dashboard", "I tuoi social, sotto controllo.");
    assert.equal(await page.locator("main h1").count(), 1, label + " dashboard main heading");
    await page.locator(".studio-command-next").getByRole("heading", { name: "1 uscita oltre la data prevista" }).waitFor();
    await page.locator(".dashboard-issues").getByText("1 uscita oltre la data prevista").waitFor();
    await page.locator(".dashboard-schedule").getByText("In attesa · simulazione Meta", { exact: true }).waitFor();
    assert.equal(await page.locator(".dashboard-schedule .dashboard-list article").count(), 1, label + " upcoming list excludes overdue jobs");
    assert.equal(await page.locator(".dashboard-schedule").getByText("LinkedIn", { exact: true }).count(), 0, label + " overdue channel is not shown as upcoming");
    assert.equal(await page.locator(".dashboard-clear").count(), 0, label + " overdue jobs require attention");
    assert.equal(await page.locator(".creator-ig-frame").count(), 0, label + " must not render a fictional Instagram preview");
    if (process.env.UI_QA_SCREENSHOTS === "1" && [390, 1440].includes(viewport.width)) {
      mkdirSync("qa-artifacts", {recursive:true});
      await page.screenshot({ path: `qa-artifacts/dashboard-${viewport.width}.png`, animations: "disabled" });
    }
    await assertNoDocumentOverflow(page, label + " dashboard");

    const desktop = viewport.width > 760;
    assert.equal(await page.locator(".sidebar").isVisible(), desktop, label + " sidebar visibility");
    assert.equal(await page.locator(".mobile-nav").isVisible(), !desktop, label + " mobile nav visibility");

    const hrefs = await page.locator(desktop ? ".sidebar a.nav-link" : ".mobile-nav a.mobile-nav-link").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("href")));
    for (const required of ["/app/dashboard","/app/contenuti","/app/calendario","/app/social"]) {
      assert.ok(hrefs.includes(required), label + " navigation missing " + required);
    }

    if (!desktop) {
      const dock = await page.locator(".mobile-nav").boundingBox();
      const summary = await page.locator(".studio-command-metrics").boundingBox();
      assert.ok(dock && summary && summary.y + summary.height < dock.y, label + " dashboard metrics obscured by the dock " + JSON.stringify({ dock, summary }));
      const headerBrand = await page.locator(".mobile-header > a").boundingBox();
      const headerProfile = await page.locator(".mobile-header-profile").boundingBox();
      assert.ok(headerBrand && headerProfile && headerBrand.x + headerBrand.width < headerProfile.x, label + " mobile header controls overlap");
      const more = page.getByRole("button", { name: "Apri altre sezioni" });
      const box = await more.boundingBox();
      assert.ok(box && box.height >= 44, label + " Altro touch target below 44px");
      await more.click();
      const dialog = page.getByRole("dialog", { name: "Altre sezioni" });
      await dialog.waitFor({ state: "visible" });
      for (const name of ["Attività","Brand","Sito","Revisioni","Libreria","Analytics","Apprendimento","Impostazioni"]) {
        await dialog.getByRole("link", { name, exact: true }).waitFor({ state: "visible" });
      }
      const signOut = dialog.getByRole("button", { name: "Esci" });
      await signOut.focus();
      await page.keyboard.press("Tab");
      assert.equal(await dialog.getByRole("combobox").evaluate((node) => node === document.activeElement), true, label + " menu keeps keyboard focus");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.equal(await more.evaluate((node) => node === document.activeElement), true, label + " menu restores keyboard focus");
    }

    await open(page, "/app/contenuti", "Il tuo piano editoriale");
    await page.getByRole("heading", { name:"I prossimi argomenti", exact:true }).waitFor({state:"visible"});
    await page.getByText("Come scegliere una gestione professionale", {exact:true}).waitFor({state:"visible"});
    assert.equal(await page.locator(".editorial-manual-composer").count(), 0, label + " manual composer must not be rendered by default");
    assert.equal(await page.locator(".editorial-preferences").evaluate(node=>node.hasAttribute("open")), false, label + " advanced settings should initially be collapsed");
    const planBox=await page.locator(".editorial-plan-surface").boundingBox();
    const settingsBox=await page.locator(".editorial-preferences").boundingBox();
    assert.ok(planBox && settingsBox && planBox.y < settingsBox.y, label + " real AI plan must appear before settings");
    await page.locator(".editorial-preferences summary").click();
    await page.getByRole("button", { name:/Approvo io/ }).waitFor({state:"visible"});
    await assertNoDocumentOverflow(page,label + " editorial");
    if (process.env.UI_QA_SCREENSHOTS === "1" && [390, 1440].includes(viewport.width)) {
      mkdirSync("qa-artifacts", {recursive:true});
      await page.locator(".editorial-preferences summary").click();
      await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
        window.scrollTo({ top: 0, behavior: "instant" });
      });
      await page.screenshot({ path: `qa-artifacts/contenuti-${viewport.width}.png`, animations: "disabled" });
    }

    await open(page, "/app/approvazioni", "Revisione contenuti");
    await page.getByText("Facebook", { exact: true }).first().waitFor({ state: "visible" });
    await page.getByText("POST", { exact: true }).first().waitFor({ state: "visible" });
    await page.getByText("In revisione · Manuale", { exact: true }).waitFor({ state: "visible" });
    const approvalBody = await page.locator("body").innerText();
    assert.ok(approvalBody.includes("credito o la fatturazione OpenAI non sono disponibili"), label + " blocked billing explanation missing");
    assert.equal(approvalBody.includes("OPENAI_IMAGE_HTTP_429_CREDIT_BALANCE_EXHAUSTED"), false, label + " raw provider error exposed");
    assert.equal(await page.getByRole("button", { name: "Approva", exact: true }).isDisabled(), true, label + " approval should be disabled while QA FAIL");
    await page.locator("summary").filter({ hasText: "Content QA · FAIL" }).click();
    await page.getByText("Il titolo occupa troppo spazio e non rispetta il brief.", { exact: false }).waitFor();
    assert.equal(await page.locator("dt").getByText("Immagine", { exact: true }).count(), 1, label + " QA labels must be readable");
    await assertNoDocumentOverflow(page, label + " approvals");

    await open(page, "/app/calendario", "Calendario contenuti");
    await page.getByRole("button", { name: "Mese", exact: true }).click();
    const monthScroll = page.getByRole("region", { name: "Calendario mensile, scorri orizzontalmente" });
    await monthScroll.waitFor({ state: "visible" });
    await assertNoDocumentOverflow(page, label + " calendar month");
    await page.getByRole("button", { name: "Settimana", exact: true }).click();
    const weekScroll = page.locator(".calendar-week-scroll");
    await weekScroll.waitFor({ state: "visible" });
    const weekLayout = await weekScroll.evaluate((node) => {
      const style = getComputedStyle(node);
      return { clientWidth: node.clientWidth, scrollWidth: node.scrollWidth, overflowX: style.overflowX };
    });
    assert.equal(weekLayout.overflowX, "auto", label + " week viewport is not scrollable");
    if (!desktop) assert.ok(weekLayout.scrollWidth > weekLayout.clientWidth, label + " week content does not expose contained horizontal scroll");
    await assertNoDocumentOverflow(page, label + " calendar week");

    await open(page, "/app/social", "Collegamenti social");
    await page.getByText("Pagina UI QA", { exact: true }).waitFor({ state: "visible" });
    await page.getByText("Safe Mode attivo. Gli invii automatici sono sospesi.", { exact: true }).waitFor();
    await page.locator(".social-card").filter({ has: page.getByRole("heading", { name: "Facebook", exact: true }) }).getByText("Pubblicazione in simulazione.", { exact: true }).waitFor();
    await assertNoDocumentOverflow(page, label + " social");

    await open(page, "/app/analytics", "Risultati dei tuoi social");
    await page.getByText("120", { exact: true }).waitFor({ state: "visible" });
    await page.getByText("0", { exact: true }).waitFor({ state: "visible" });
    const gbpPanel = page.getByRole("region", { name: "Google Business Profile" });
    await gbpPanel.getByText("17", { exact: true }).waitFor({ state: "visible" });
    await gbpPanel.getByText("Dato non disponibile", { exact: true }).waitFor({ state: "visible" });
    await assertNoDocumentOverflow(page, label + " analytics");

    await open(page, "/app/profili", "Le tue attività");
    await page.locator(".profile-card h2", { hasText: "UI QA" }).waitFor({ state: "visible" });
    await assertNoDocumentOverflow(page, label + " profiles");

    for (const [path, heading, content] of [
      ["/app/brand", "Identità dell’attività", ".brand-edit-grid"],
      ["/app/sito", "Analisi pagina per pagina", ".panel"],
      ["/app/libreria", "Immagini", ".panel"],
      ["/app/apprendimento", "Ottimizzazione progressiva", ".panel"],
      ["/app/impostazioni", profile.name, ".panel"],
    ]) {
      await open(page, path, heading);
      await page.locator("main " + content).first().waitFor({ state: "visible" });
      await assertNoDocumentOverflow(page, label + " " + path);
    }

    const rendered = await page.locator("body").innerText();
    for (const forbidden of ["fixture-session-token","DATABASE_URL","SOCIAL_TOKEN_KEY","OPENAI_API_KEY","postgresql://"]) {
      assert.equal(rendered.includes(forbidden), false, label + " rendered secret pattern " + forbidden);
    }
    assert.deepEqual(blockedWrites, [], label + " unexpected write attempts: " + JSON.stringify(blockedWrites));
    assert.deepEqual(critical, [], label + " critical browser errors: " + JSON.stringify(critical));
    console.log("UI_VIEWPORT_PASS", JSON.stringify({ label, viewport, blockedWrites: 0 }));
  } finally {
    await context.close();
  }
}

async function verifyCustomerCreationJourney(browser) {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
    const context = await browser.newContext({ ...contextOptions(viewport), reducedMotion: "reduce" });
    const page = await context.newPage();
    const blockedWrites = await installFixtureRoutes(page);
    const topic = "Come evitare il riflesso sullo schermo alle quattro";
    const hook = "Abbiamo spostato la scrivania dopo una prova";
    const caption = "Alle quattro abbiamo osservato il riflesso dalla sedia. Ruotando la scrivania la luce è entrata di lato.";
    const editedCaption = caption + " Prova dalla stessa sedia prima di scegliere una posizione.";
    const generation = {
      content: { editorialTopic: topic, editorialAngle: hook, strategySummary: "Mostrare una scelta di progetto", variants: [
        { provider: "FACEBOOK", format: "POST", eligible: true, hook, caption, cta: null, hashtags: [],
          visualBrief: "Mostra il riflesso dell’arco sullo schermo visto dalla sedia.", altText: "La finestra riflessa nello schermo", factualBasis: [] },
      ] },
      editorialContext: { profileType: "BUSINESS", pillar: null, sourceProfileId: null, sourceProfileIds: [], sourceRefs: [], audience: {}, factProvenance: [], externalSources: [] },
    };
    let savedItem;
    let savedVariant;
    let visualRejected = false;
    let cloudReady = false;
    let firstRequestId;
    let enqueues = 0;
    const jobId = "22222222-2222-4222-8222-222222222222";
    await page.route("**/*", async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const method = request.method();
      if (url.hostname === dataApiHost && (url.pathname.endsWith("/content_items") || url.pathname.endsWith("/content_variants"))) {
        const isItem = url.pathname.endsWith("/content_items");
        if (method === "POST") {
          if (isItem) {
            savedItem = request.postDataJSON();
            assert.equal(savedItem.topic, topic);
            return route.fulfill({ json: savedItem, headers: cors(base) });
          }
          const [submittedVariant] = request.postDataJSON();
          savedVariant = { ...submittedVariant, created_at: submittedVariant.updated_at,
            qa_status: "PENDING", visual_generation_status: "PENDING", image_asset_id: null };
          assert.equal(savedVariant.caption, editedCaption);
          return route.fulfill({ json: [savedVariant], headers: cors(base) });
        }
        if (method === "PATCH" && savedVariant && url.searchParams.get("id") === `eq.${savedVariant.id}`) {
          savedVariant = { ...savedVariant, ...request.postDataJSON() };
          return route.fulfill({ status: 204, headers: cors(base) });
        }
        const saved = isItem ? savedItem : savedVariant;
        if (method === "GET" && saved) return route.fulfill({ json: [saved], headers: cors(base) });
      }
      if (url.origin === base && url.pathname === "/api/generate-text" && method === "POST") {
        const body = request.postDataJSON();
        assert.equal(body.topic, topic);
        assert.deepEqual(body.providers, ["FACEBOOK"]);
        assert.deepEqual(body.formats, ["POST"]);
        return route.fulfill({ json: generation });
      }
      if (url.origin === base && url.pathname === "/api/generate-text/status" && method === "POST") {
        return route.fulfill({ json: { state: "COMPLETED", result: generation } });
      }
      if (url.origin === base && url.pathname === "/api/content-review" && method === "POST") {
        const body = request.postDataJSON();
        assert.equal(body.variantId, savedVariant?.id);
        assert.equal(body.caption, editedCaption);
        return route.fulfill({ json: { variantId: savedVariant.id, approvalStatus: "PENDING", workflowStatus: "DRAFT",
          contentStatus: "IN_REVIEW", updatedAt: savedVariant.updated_at } });
      }
      if (url.origin === base && url.pathname === "/api/generate-image" && method === "POST") {
        assert.equal(request.postDataJSON().contentVariantId, savedVariant?.id);
        visualRejected = true;
        return route.fulfill({ status: 422, json: { error: "CREATIVE_CONCEPT_REJECTED" } });
      }
      if (url.origin === base && url.pathname === "/api/render/status" && method === "GET") {
        return route.fulfill({ json: {
          engine: cloudReady ? { ready: true, missing: [], cinematicQuotes: { "30-30": 0.62 }, cinematicProvider: "WAVESPEED" }
            : { ready: false, missing: ["REEL_ENGINE_ENABLED", "BLOB_READ_WRITE_TOKEN"] },
          jobs: enqueues ? [{ id: jobId, state: "READY_FOR_REVIEW", step: "DONE", steps_completed: 5, steps_total: 5,
            last_error_code: null, cost_usd: 0.32, created_at: new Date().toISOString(), title: "Luce di lato",
            hook, video_url: null, cover_url: null, duration_seconds: 30, cinematic: true }] : [],
        } });
      }
      if (url.origin === base && url.pathname === "/api/render/local-brief" && method === "GET") {
        assert.equal(url.searchParams.get("sourceVariantId"), savedVariant?.id);
        return route.fulfill({ json: { version: 1, duration: { minSeconds: 30, maxSeconds: 60 }, source: { caption: editedCaption } } });
      }
      if (url.origin === base && url.pathname === "/api/render/enqueue" && method === "POST") {
        const body = request.postDataJSON();
        assert.equal(body.sourceVariantId, savedVariant?.id);
        assert.deepEqual(body.duration, { minSeconds: 30, maxSeconds: 30 });
        assert.equal(body.approvedMaxCostUsd, 0.62);
        assert.equal(body.cinematic, true);
        enqueues += 1;
        if (enqueues === 1) {
          firstRequestId = body.requestId;
          return route.fulfill({ status: 503, json: { error: "RENDER_ROUTE_FAILED" } });
        }
        assert.equal(body.requestId, firstRequestId, "retry after reload must recover the same Reel request");
        return route.fulfill({ status: 202, json: { jobId, created: false, state: "READY_FOR_REVIEW" } });
      }
      return route.fallback();
    });
    try {
      await open(page, "/app/contenuti", "Il tuo piano editoriale");
      const create = page.getByRole("button", { name: "Crea contenuto", exact: true });
      assert.ok((await create.boundingBox())?.y < viewport.height, "the creation action is in the first viewport");
      await create.click();
      const composer = page.locator(".editorial-manual-composer");
      const input = composer.getByRole("textbox", { name: "Di cosa vuoi parlare?" });
      assert.equal(await input.evaluate((node) => node === document.activeElement), true);
      await input.fill(topic);
      for (const choice of await composer.getByRole("checkbox").all()) {
        if (await choice.isChecked()) await choice.uncheck();
      }
      await composer.getByRole("checkbox", { name: "Facebook", exact: true }).check();
      await composer.getByRole("button", { name: "Genera contenuto", exact: true }).click();
      await composer.getByRole("textbox", { name: "Testo", exact: true }).fill(editedCaption);
      await composer.getByRole("button", { name: "Salva per la revisione" }).click();
      await composer.getByRole("link", { name: "Aggiungi immagine e approva" }).click();
      await page.getByRole("heading", { name: "Revisione contenuti" }).waitFor();
      await page.getByRole("button", { name: "Genera immagine", exact: true }).click();
      await page.getByText("Il concept visivo è troppo generico.", { exact: false }).waitFor();
      assert.equal(visualRejected, true);
      await assertNoDocumentOverflow(page, "revisione nuova " + viewport.width);
      await open(page, "/app/contenuti", "Il tuo piano editoriale");
      const studio = page.locator("#reel-studio");
      await page.getByRole("link", { name: "Crea Reel", exact: true }).click();
      await studio.getByLabel("Contenuto di partenza").selectOption(savedVariant.id);
      await studio.getByText("Per caricare un MP4, l’archivio video va configurato.", { exact: false }).waitFor();
      assert.equal(await studio.getByLabel("File MP4 del Reel").isDisabled(), true);
      const [brief] = await Promise.all([
        page.waitForEvent("download", { timeout: 10_000 }),
        studio.getByRole("button", { name: "Scarica brief per il PC" }).press("Enter"),
      ]);
      assert.equal(brief.suggestedFilename(), "autoposter-reel.json");
      assert.equal(JSON.parse(readFileSync(await brief.path(), "utf8")).source.caption, editedCaption);
      assert.equal(enqueues, 0, "exporting a local brief must not enqueue AI generation");
      cloudReady = true;
      await page.reload();
      const startReel = async () => {
        await studio.locator('option[value="CINEMATIC"]:enabled').waitFor({ state: "attached", timeout: 10_000 });
        await studio.getByLabel("Come vuoi creare il video?").selectOption("CINEMATIC");
        await studio.getByLabel("Contenuto di partenza").selectOption(savedVariant.id);
        const generate = studio.getByRole("button", { name: /Genera Reel/ });
        const [response] = await Promise.all([
          page.waitForResponse((response) => response.url() === `${base}/api/render/enqueue`, { timeout: 10_000 }),
          generate.press("Enter"),
        ]).catch(async (error) => {
          throw new Error(`Reel ${engineName} ${viewport.width}: ${enqueues} richieste, ${await studio.innerText()}`, { cause: error });
        });
        return response.status();
      };
      assert.equal(await startReel(), 503);
      await studio.getByText("Conferma di avvio non ricevuta.", { exact: false }).waitFor();
      await page.reload();
      assert.equal(await startReel(), 202);
      await studio.getByText("Richiesta già ricevuta.", { exact: false }).waitFor();
      await page.getByRole("link", { name: "Rivedi e approva", exact: true }).waitFor();
      await assertNoDocumentOverflow(page, "Reel Studio " + viewport.width);
      assert.equal(enqueues, 2);
      assert.deepEqual(blockedWrites, []);
      if (process.env.UI_QA_SCREENSHOTS === "1") {
        await page.locator("#reel-studio").screenshot({ path: `qa-artifacts/customer-reel-${viewport.width}.png`, animations: "disabled" });
        await open(page, "/app/contenuti", "Il tuo piano editoriale");
        await page.screenshot({path: `qa-artifacts/customer-create-${viewport.width}.png`, animations: "disabled" });
      }
      console.log("CUSTOMER_CREATION_JOURNEY_PASS", engineName, viewport.width);
    } finally { await context.close(); }
  }
}

async function verifySocialErrorState(browser) {
  const context = await browser.newContext(contextOptions({ width: 390, height: 844 }));
  const page = await context.newPage();
  const blockedWrites = await installFixtureRoutes(page, { socialFailure: true });
  try {
    await page.goto(base + "/app/social", { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.getByRole("heading", { name: "Stato social non disponibile", exact: true }).waitFor({ state: "visible", timeout: 10000 });
    await page.getByRole("button", { name: "Riprova", exact: true }).waitFor({ state: "visible" });
    assert.deepEqual(blockedWrites, []);
    console.log("UI_ERROR_STATE_RUNTIME = PASS");
  } finally {
    await context.close();
  }
}

async function verifyLoginValidation(browser) {
  const context = await browser.newContext(contextOptions({ width: 360, height: 800 }));
  const page = await context.newPage();
  const blockedWrites = await installFixtureRoutes(page, { authenticated: false });
  try {
    await page.goto(base + "/login", { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.getByRole("heading", { name: "Bentornato", exact: true }).waitFor({ state: "visible" });
    await page.getByRole("button", { name: "Accedi", exact: true }).click();
    assert.equal(new URL(page.url()).pathname, "/login");
    assert.equal(await page.locator('input[type="email"]').evaluate((input) => input.matches(":invalid")), true);
    assert.deepEqual(blockedWrites, [], "native form validation triggered a network write");
    await assertNoDocumentOverflow(page, "360x800 login");
    console.log("UI_FORM_VALIDATION_RUNTIME = PASS");
  } finally {
    await context.close();
  }
}

async function verifyCommercialPreview(browser) {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }, { width: 320, height: 720 }]) {
    const context = await browser.newContext(contextOptions(viewport));
    const page = await context.newPage();
    const blockedWrites = await installFixtureRoutes(page);
    let active = false;
    let quoteSaved = false;
    let checkoutCalls = 0;
    await page.route("**/api/billing?**", async (route) => {
      const request = route.request();
      const action = new URL(request.url()).searchParams.get("action");
      if (action === "catalog") return route.fulfill({ json: { mode: "test", prices: { essenziale: 3900, crescita: 9900, studio: 24900 } } });
      if (action === "status") return route.fulfill({ json: { active, canManage: active, existingWorkspace: false, requestedQuote: quoteSaved, offerCents: null } });
      if (action === "checkout") {
        assert.deepEqual(request.postDataJSON(), { plan: "crescita" });
        checkoutCalls++;
        return route.fulfill({ json: { url: base + "/abbonamento?esito=ritorno" } });
      }
      if (action === "quote") {
        assert.equal(request.postDataJSON().brief, "Richiesta di prova per quattro attività.");
        quoteSaved = true;
        return route.fulfill({ json: { saved: true } });
      }
      return route.fallback();
    });
    try {
      await open(page, "/servizio", "Tre piani mensili.");
      await page.getByRole("link", { name: "Scegli Crescita" }).waitFor();
      assert.equal(await page.locator(".commercial-plan").count(), 3);
      await assertNoDocumentOverflow(page, "landing " + viewport.width);
      await page.getByRole("heading", { name: "La tua settimana sui social.", level: 1 }).waitFor();
      const week = page.getByRole("group", { name: "Contenuti della settimana" });
      const wednesdayPost = week.getByRole("button", { name: /Una scelta di progetto/ });
      await week.getByRole("button", { name: /Consulenza per interni/ }).click();
      const weekPost = page.locator("#commercial-week-preview");
      await weekPost.getByText("Contatta Studio Marea per fissare un primo incontro.", { exact: false }).waitFor();
      await wednesdayPost.press("Enter");
      assert.equal(await wednesdayPost.getAttribute("aria-pressed"), "true");
      await weekPost.getByRole("heading", { name: "Alle 16:00 abbiamo cambiato la pianta." }).waitFor();
      await weekPost.getByText("Una decisione sull’arredo si verifica dalla sedia.", { exact: false }).waitFor();
      await weekPost.getByText("Mercoledì, 09:00", { exact: true }).waitFor();
      await assertNoDocumentOverflow(page, "anteprima della settimana " + viewport.width);
      await page.getByRole("link", { name: "Prova la demo", exact: true }).click();
      const story = page.locator("#prova");
      const carousel = story.locator("#commercial-story-carousel");
      const comparisonSlide = story.getByRole("button", { name: "Una scrivania, due orientamenti" });
      await comparisonSlide.press("Enter");
      assert.equal(await comparisonSlide.getAttribute("aria-pressed"), "true");
      await carousel.getByRole("heading", { name: "Una scrivania, due orientamenti" }).waitFor();
      await carousel.scrollIntoViewIfNeeded();
      await page.waitForFunction(() => {
        const photos = Array.from(document.querySelectorAll("#commercial-story-carousel img"));
        return photos.length === 2 && photos.every((photo) => photo.complete && photo.naturalWidth > 0);
      }, null, { timeout: 8000 });
      await story.getByRole("button", { name: "La prova delle tre foto" }).click();
      await carousel.getByText("Si riflette la finestra sullo schermo?", { exact: true }).waitFor();
      await story.getByRole("button", { name: "Storie", exact: true }).click();
      const pollAnswer = carousel.getByRole("button", { name: "Sì, mi capita" });
      await pollAnswer.click();
      assert.equal(await pollAnswer.getAttribute("aria-pressed"), "true");
      await story.getByRole("button", { name: "La prova da fare oggi" }).click();
      await carousel.getByRole("heading", { name: "Fai la prova oggi" }).waitFor();
      await assertNoDocumentOverflow(page, "storie della campagna " + viewport.width);
      await story.getByRole("button", { name: "Carosello", exact: true }).click();
      await carousel.getByRole("heading", { name: "La stanza delle 16:00" }).waitFor();
      for (const [format, frames] of [
        ["Carosello", ["La stanza delle 16:00", "Il riflesso fuori pianta", "Una scrivania, due orientamenti", "La prova delle tre foto", "Prima di fissare la pianta"]],
        ["Storie", ["Il sondaggio sul riflesso", "Il cambio di orientamento", "La prova da fare oggi"]],
      ]) {
        await story.getByRole("button", { name: format, exact: true }).click();
        for (const frame of frames) {
          await story.getByRole("button", { name: frame, exact: true }).click();
          const fits = await carousel.evaluate((node) => {
            const content = node.querySelector(".campaign-art-content");
            return content && Math.abs(content.clientWidth - node.clientWidth) <= 1
              && node.scrollWidth <= node.clientWidth + 1 && node.scrollHeight <= node.clientHeight + 1;
          });
          assert.ok(fits, format + " / " + frame + " entra nella schermata a " + viewport.width);
        }
      }
      await story.getByRole("button", { name: "Carosello", exact: true }).click();
      const channels = story.getByRole("group", { name: "Canale del contenuto dimostrativo" });
      await story.getByRole("heading", { name: "Alle quattro, lo schermo diventa uno specchio.", exact: true }).waitFor();
      await story.getByText("tienilo accanto alla pianta quando scegli dove mettere la scrivania", { exact: false }).waitFor();
      await channels.getByRole("button", { name: "LinkedIn" }).press("Enter");
      await story.getByRole("heading", { name: "Alle 16:00 abbiamo cambiato la pianta." }).waitFor();
      await story.getByText("Nome del cliente, indirizzo dell’immobile e budget del progetto.", { exact: true }).waitFor();
      await story.getByRole("button", { name: "Modifica il post" }).click();
      const draftText = "Test di una bozza per Studio Marea.";
      await story.getByRole("textbox", { name: "Testo del post" }).fill(draftText);
      await assertNoDocumentOverflow(page, "editor della demo " + viewport.width);
      await story.getByRole("button", { name: "Approva in demo" }).click();
      await story.getByRole("status").filter({ hasText: "Post approvato." }).waitFor();
      await story.getByRole("button", { name: "Aggiungi al calendario di prova" }).click();
      await story.getByRole("status").filter({ hasText: "Mercoledì, 09:00 · LinkedIn" }).waitFor();
      await channels.getByRole("button", { name: "Facebook" }).click();
      await story.getByRole("heading", { name: "A casa tua, a che ora sposti la sedia?" }).waitFor();
      await channels.getByRole("button", { name: "LinkedIn" }).click();
      await story.getByText(draftText, { exact: true }).waitFor();
      await story.getByRole("button", { name: "In calendario nella demo" }).waitFor();
      await story.getByRole("button", { name: "Ripristina" }).click();
      await story.getByText(draftText, { exact: true }).waitFor({ state: "detached" });
      await story.getByRole("button", { name: "Approva in demo" }).waitFor();
      await page.getByRole("link", { name: "Il prodotto", exact: true }).click();
      const preview = page.locator("#commercial-product-preview");
      for (const [label, title, asset] of [
        ["Revisione", "Rivedi il contenuto intero.", "revisione"],
        ["Calendario", "Dai una data ai contenuti approvati.", "calendario"],
        ["Piano editoriale", "Un brief diventa un piano.", "piano"],
      ]) {
        const button = page.getByRole("button", { name: label, exact: true });
        await button.focus();
        await page.keyboard.press("Enter");
        assert.equal(await button.getAttribute("aria-pressed"), "true");
        await preview.getByRole("heading", { name: title, exact: true }).waitFor();
        const demoImage = preview.locator("img");
        const imagePath = `/piano-social/${asset}.webp`;
        assert.equal(await demoImage.getAttribute("src"), imagePath);
        await demoImage.scrollIntoViewIfNeeded();
        await page.waitForFunction((path) => {
          const element = document.querySelector("#commercial-product-preview img");
          return element?.complete && element.naturalWidth > 0 && element.currentSrc.endsWith(path);
        }, imagePath, { timeout: 8000 });
      }
      const faq = page.locator(".commercial-faq summary").filter({ hasText: "Posso usarlo se non ho un sito?" });
      await faq.click();
      await page.getByText("Nel brief puoi descrivere cosa fai", { exact: false }).waitFor();
      await faq.click();
      if (process.env.UI_QA_SCREENSHOTS === "1" && viewport.width !== 320) {
        mkdirSync("qa-artifacts", { recursive: true });
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
        await page.screenshot({ path: `qa-artifacts/piano-social-${viewport.width}.png`, fullPage: true, animations: "disabled" });
      }
      await page.getByRole("link", { name: "Scegli Crescita" }).click();
      await page.getByRole("button", { name: "Continua su Stripe" }).click();
      await page.getByText("Attendo la conferma di Stripe.", { exact: false }).waitFor();
      assert.equal(await page.getByRole("link", { name: "Configura il profilo" }).count(), 0);
      assert.equal(checkoutCalls, 1);
      active = true;
      await page.reload();
      await page.getByRole("link", { name: "Configura il profilo" }).waitFor();
      await assertNoDocumentOverflow(page, "billing return " + viewport.width);
      await open(page, "/abbonamento?piano=su-misura", "Preventivo su misura");
      await page.getByRole("textbox", { name: "Di cosa hai bisogno?" }).fill("Richiesta di prova per quattro attività.");
      await page.getByRole("button", { name: "Invia richiesta" }).click();
      await page.getByText("Richiesta salvata.", { exact: false }).waitFor();
      assert.deepEqual(blockedWrites, []);
      console.log("COMMERCIAL_UI_FIXTURE_PASS", viewport.width);
    } finally { await context.close(); }
  }
}

async function verifyGoogleAccountLink(browser) {
  for (const scenario of ["success", "rejected", "unconfirmed", "sdk-retry"]) {
    const context = await browser.newContext(contextOptions({ width: 390, height: 844 }));
    const page = await context.newPage();
    const blockedWrites = await installFixtureRoutes(page);
    let linked = false;
    let calls = 0;
    let scriptLoads = 0;
    const payloads = [];
    await page.route("**/api/auth/list-accounts", (route) => route.fulfill({ json: linked ? [{ providerId: "google" }] : [] }));
    await page.route("**/api/auth/link-social", async (route) => {
      calls++;
      payloads.push(route.request().postDataJSON());
      linked = scenario === "success" || scenario === "sdk-retry";
      await route.fulfill(scenario === "rejected"
        ? { status: 401, json: { code: "INVALID_TOKEN", message: "Fixture rejection" } }
        : { json: { status: true, redirect: false, url: "" } });
    });
    await page.route("https://accounts.google.com/gsi/client", async (route) => {
      scriptLoads++;
      if (scenario === "sdk-retry" && scriptLoads === 1) return route.abort();
      await route.fulfill({ contentType: "application/javascript", body: `window.google={accounts:{id:{initialize(options){this.options=options},renderButton(container){const button=document.createElement('button');button.textContent='Continua con Google (test)';button.onclick=()=>{this.options.callback({credential:'fixture-google-id-token'});this.options.callback({credential:'fixture-google-id-token'})};container.append(button)}}}};` });
    });
    try {
      await open(page, "/collega-google", "Collega il tuo account Google");
      if (scenario === "sdk-retry") await page.getByRole("button", { name: "Riprova Google", exact: true }).click();
      const button = page.getByRole("button", { name: "Continua con Google (test)", exact: true });
      await button.click();
      if (scenario === "success" || scenario === "sdk-retry") await page.getByRole("status").filter({ hasText: "Google risulta collegato" }).waitFor();
      else await page.getByRole("alert").filter({ hasText: "Collegamento non confermato" }).waitFor();
      assert.equal(calls, 1, "duplicate GIS callback must not send a second linking request");
      assert.equal(payloads[0].provider, "google");
      assert.equal(payloads[0].idToken.token, "fixture-google-id-token");
      assert.match(payloads[0].idToken.nonce, /^[0-9a-f-]{36}$/);
      assert.equal(payloads[0].callbackURL, undefined, "linking must not start the broken cross-origin redirect");
      assert.deepEqual(blockedWrites, [], "Google linking attempted an unexpected write");
      await assertNoDocumentOverflow(page, "390x844 Google account link " + scenario);
      console.log("GOOGLE_ACCOUNT_LINK_BROWSER_PASS", scenario);
    } finally { await context.close(); }
  }
}

await startLocalServer();

const browser = await ({ chromium, webkit })[engineName].launch({ headless: true });
try {
  if (process.env.UI_QA_GOOGLE_ONLY === "1") {
    await verifyGoogleAccountLink(browser);
  } else if (process.env.UI_QA_COMMERCIAL_ONLY === "1") {
    await verifyCommercialPreview(browser);
  } else if (process.env.UI_QA_CREATION_ONLY === "1") {
    await verifyCustomerCreationJourney(browser);
  } else {
  for (const item of [
    { viewport: { width: 320, height: 720 }, label: "320x720" },
    { viewport: { width: 1440, height: 900 }, label: "1440x900" },
    { viewport: { width: 1280, height: 720 }, label: "1280x720" },
    { viewport: { width: 768, height: 1024 }, label: "768x1024" },
    { viewport: { width: 390, height: 844 }, label: "390x844" },
    { viewport: { width: 360, height: 800 }, label: "360x800" },
  ]) await verifyAuthenticatedViewport(browser, item.viewport, item.label);
  await verifySocialErrorState(browser);
  await verifyLoginValidation(browser);
  await verifyCommercialPreview(browser);
  console.log("MOBILE_DESKTOP_UI_BROWSER_QA = PASS");
  console.log("UI_QA_BROWSER_PASS", engineName);
  }
} finally {
  await browser.close();
  stopLocalServer();
}
