import { neon } from "@neondatabase/serverless";
import { EntitlementUsageService } from "./entitlement-usage.js";
import type { CapabilityKey } from "./capabilities.js";
import { assertInstagramCaption, instagramCarouselChildForm, instagramCarouselParentForm, validateInstagramCarousel, validateInstagramPublishImage, type InstagramPublishImage } from "./instagram-media.js";
import { toInstagramJpeg } from "./instagram-jpeg.js";
import { neonDataApiUrl } from "./neon-endpoints.js";
import { dataApiFetch } from "./cold-start-fetch.js";
import { isMetaProvider, META_PUBLICATION_STATE } from "../../src/lib/social-publication-policy.js";
import { gbpPerformanceRange, gbpPerformanceUrl, summarizeGbpPerformance } from "./gbp-performance.js";

const DATA_API = neonDataApiUrl();
const PROVIDERS = ["INSTAGRAM", "FACEBOOK", "LINKEDIN", "GBP"] as const;
const META_SCOPES = {
  FACEBOOK: ["pages_show_list", "pages_read_engagement", "pages_manage_posts"],
  INSTAGRAM: ["pages_show_list", "pages_read_engagement", "instagram_basic", "instagram_content_publish", "instagram_manage_insights"],
} as const;
const GOOGLE_SCOPE = "https://www.googleapis.com/auth/business.manage";

export type SocialProvider = typeof PROVIDERS[number];
export type SocialReadiness = "PASS_REAL" | "USER_ACTION_REQUIRED" | "BLOCKED_PROVIDER" | "NOT_SUPPORTED_BY_PROVIDER" | "FAIL";
export type SocialEnv = {
  SAFE_MODE?: string | boolean;
  DATABASE_URL?: string;
  APP_BASE_URL?: string;
  SOCIAL_TOKEN_KEY?: string;
  META_APP_ID?: string;
  META_APP_SECRET?: string;
  META_GRAPH_VERSION?: string;
  LINKEDIN_CLIENT_ID?: string;
  LINKEDIN_CLIENT_SECRET?: string;
  LINKEDIN_API_VERSION?: string;
  LINKEDIN_ORGANIZATION_ACCESS?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  SOCIAL_PILOT_PROFILE_ID?: string;
  SOCIAL_PILOT_MAX_DAILY?: string;
};

type OAuthState = {
  provider: SocialProvider;
  profileId: string;
  callbackUri: string;
  exp: number;
  nonce: string;
};

type TokenBundle = {
  accessToken: string;
  refreshToken?: string | null | undefined;
  expiresAt?: string | null | undefined;
  kind?: string | undefined;
};

export type Candidate = {
  id: string;
  name: string;
  accountId?: string | undefined;
  accountType?: string | undefined;
  pageId?: string | undefined;
  username?: string | undefined;
  kind?: string | undefined;
};

type ConnectionRow = {
  provider: SocialProvider;
  status: string;
  provider_account_id: string | null;
  account_name: string | null;
  permissions: unknown;
  expires_at: string | null;
  metadata: unknown;
  last_validated_at: string | null;
  updated_at: string;
};

type StoredConnection = ConnectionRow & { token_reference: string | null };
type VariantRecord = {
  id: string;
  content_id: string;
  profile_id: string;
  provider: SocialProvider;
  format: string;
  caption: string;
  hook: string | null;
  cta: string | null;
  hashtags: unknown;
  alt_text: string | null;
  image_asset_id: string | null;
  video_asset_id: string | null;
  video_storage_url: string | null;
  video_mime_type: string | null;
  video_quality_status: string | null;
  video_identity_status: string | null;
  video_width: number | null;
  video_height: number | null;
  approval_status: string;
  workflow_status: string;
  qa_status: string;
  qa_fingerprint: string | null;
  approved_fingerprint: string | null;
  approved_by: string | null;
  approved_at: string | null;
  eligible: boolean;
  storage_url: string | null;
  mime_type: string | null;
  asset_width: number | null;
  asset_height: number | null;
  asset_quality_status: string | null;
  asset_identity_status: string | null;
};
type JobRecord = {
  id: string;
  profile_id: string;
  variant_id: string;
  provider: SocialProvider;
  scheduled_at: string;
  attempt_count: number;
  claim_token: string;
  lease_expires_at: string;
};

type PublishResult = { externalId: string; metadata?: Record<string, unknown> | undefined };
type PublishBoundary = () => Promise<void>;

export class SocialPublishError extends Error {
  constructor(
    public readonly code: string,
    public readonly retryable: boolean,
    public readonly outcomeUnknown: boolean,
    public readonly customerMessage: string,
  ) { super(code); this.name = "SocialPublishError"; }
}

function publishError(code: string, options: { retryable?: boolean; outcomeUnknown?: boolean; customerMessage?: string } = {}) {
  return new SocialPublishError(
    code,
    options.retryable === true,
    options.outcomeUnknown === true,
    options.customerMessage || "La pubblicazione non è riuscita.",
  );
}

export type SocialSafeModeState = "ON" | "OFF" | "INVALID";

export function socialSafeModeState(env: Pick<SocialEnv, "SAFE_MODE">): SocialSafeModeState {
  const value = env.SAFE_MODE;
  if (value === true || (typeof value === "string" && value.trim().toLowerCase() === "true")) return "ON";
  if (value === false || (typeof value === "string" && value.trim().toLowerCase() === "false")) return "OFF";
  return "INVALID";
}

export function assertSocialPublishingAllowed(env: Pick<SocialEnv, "SAFE_MODE">) {
  const state = socialSafeModeState(env);
  if (state === "OFF") return;
  throw publishError(state === "ON" ? "SAFE_MODE_ACTIVE" : "SAFE_MODE_UNDETERMINED", {
    customerMessage: state === "ON"
      ? "La pubblicazione reale è bloccata dal Safe Mode."
      : "La pubblicazione reale è bloccata perché il Safe Mode non è configurato in modo valido.",
  });
}

function assertProviderWriteAllowed(provider: SocialProvider) {
  if (isMetaProvider(provider)) {
    throw publishError(META_PUBLICATION_STATE, {
      customerMessage: "La pubblicazione su Instagram e Facebook resta in simulazione.",
    });
  }
}

type ProviderErrorNumbers = { providerCode?: number | undefined; providerSubcode?: number | undefined };

function safeProviderErrorNumber(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

async function providerErrorNumbers(response: Response): Promise<ProviderErrorNumbers> {
  try {
    const body = await response.clone().json() as { error?: { code?: unknown; error_subcode?: unknown } };
    return { providerCode: safeProviderErrorNumber(body.error?.code), providerSubcode: safeProviderErrorNumber(body.error?.error_subcode) };
  } catch {
    return {};
  }
}

export function classifyProviderFailure(provider: SocialProvider, stage: string, status: number | null, visibleWriteStarted: boolean, details: ProviderErrorNumbers = {}) {
  const prefix = provider === "INSTAGRAM" ? "INSTAGRAM" : provider === "FACEBOOK" ? "FACEBOOK" : provider === "LINKEDIN" ? "LINKEDIN" : "GBP";
  if (provider === "INSTAGRAM" && stage.includes("PUBLISH") && details.providerSubcode === 2207051) return publishError("PROVIDER_OUTCOME_UNKNOWN", { outcomeUnknown: true, customerMessage: "Meta potrebbe aver pubblicato nonostante l'errore: verifica prima di riprovare." });
  if (provider === "INSTAGRAM" && stage.includes("PUBLISH") && details.providerSubcode === 2207027) return publishError("INSTAGRAM_MEDIA_NOT_READY", { retryable: true, customerMessage: "Instagram sta elaborando il media." });
  if (status === 429) return publishError(`${prefix}_RATE_LIMITED`, { retryable: true, customerMessage: "Il social ha chiesto di riprovare più tardi." });
  if (status === 401 || status === 403) return publishError(`${prefix}_RECONNECT_REQUIRED`, { customerMessage: "Ricollega il social prima di riprovare." });
  if (status === 400 || status === 404 || status === 409 || status === 422) {
    const providerCode = safeProviderErrorNumber(details.providerCode);
    const providerSubcode = safeProviderErrorNumber(details.providerSubcode);
    const diagnostic = `${providerCode === undefined ? "" : `_C${providerCode}`}${providerSubcode === undefined ? "" : `_S${providerSubcode}`}`;
    return publishError(`${prefix}_${stage}_REJECTED${diagnostic}`, { customerMessage: "Il social ha rifiutato contenuto o formato." });
  }
  if (visibleWriteStarted) return publishError("PROVIDER_OUTCOME_UNKNOWN", { outcomeUnknown: true, customerMessage: "La pubblicazione potrebbe essere avvenuta: verifica il social prima di riprovare." });
  return publishError(`${prefix}_${stage}_TEMPORARY`, { retryable: true, customerMessage: "Il social non è disponibile. Il sistema riproverà automaticamente." });
}

export function retryDelaySeconds(jobId: string, attemptNo: number) {
  const base = Math.min(300 * (2 ** Math.max(attemptNo - 1, 0)), 3600);
  let hash = 0;
  for (const char of jobId) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return base + (hash % 91);
}

async function providerRequest(input: string | URL, init: RequestInit, options: {
  provider: SocialProvider; stage: string; visibleWrite?: boolean; beforeVisibleWrite?: PublishBoundary; timeoutMs?: number;
}) {
  const method = (init.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") assertProviderWriteAllowed(options.provider);
  const visibleWrite = options.visibleWrite === true;
  if (visibleWrite && options.beforeVisibleWrite) await options.beforeVisibleWrite();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 25_000);
  try {
    const response = await fetch(input, { ...init, signal: controller.signal });
    if (!response.ok) throw classifyProviderFailure(options.provider, options.stage, response.status, visibleWrite, await providerErrorNumbers(response));
    return response;
  } catch (reason) {
    if (reason instanceof SocialPublishError) throw reason;
    throw classifyProviderFailure(options.provider, options.stage, null, visibleWrite);
  } finally { clearTimeout(timeout); }
}

async function providerJson<T>(response: Response, provider: SocialProvider, stage: string, visibleWriteStarted: boolean): Promise<T> {
  try {
    return await response.json() as T;
  } catch {
    throw classifyProviderFailure(provider, `${stage}_RESPONSE`, null, visibleWriteStarted);
  }
}

function terminalPublishError(code: string) {
  if (code === "CONTENT_NOT_APPROVED") return publishError(code, { customerMessage: "Il contenuto deve essere approvato prima della pubblicazione." });
  if (code === "SOCIAL_NOT_CONNECTED" || code.includes("RECONNECT_REQUIRED") || code === "TOKEN_REFERENCE_INVALID") return publishError("SOCIAL_RECONNECT_REQUIRED", { customerMessage: "Ricollega il social prima di riprovare." });
  if (code.includes("FORMAT") || code.includes("MEDIA") || code.includes("ASSET")) return publishError("CONTENT_MEDIA_INVALID", { customerMessage: "Controlla formato e immagine del contenuto." });
  if (code.includes("CAPABILITY") || code.includes("ENTITLEMENT")) return publishError("PUBLISHING_NOT_AVAILABLE", { customerMessage: "La pubblicazione automatica non è disponibile per questa attività." });
  return publishError("SOCIAL_PUBLISH_FAILED");
}

type GoogleRequestRuntime = {
  fetch?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  random?: () => number;
  maxAttempts?: number;
};

type GoogleApiResult<T> = { body: T; attempts: number };

type OAuthCallbackClaim = {
  claimed: boolean;
  status: "PROCESSING" | "COMPLETED" | "FAILED";
  result: Record<string, string>;
};

type Sql = ReturnType<typeof neon>;

const GOOGLE_MAX_ATTEMPTS = 3;
const GOOGLE_RETRY_BASE_MS = 250;
const GOOGLE_MAX_RETRY_DELAY_MS = 2_000;

function sleep(milliseconds: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, milliseconds));
}

function googlePublicError(status: number, body: unknown = {}) {
  const envelope = body && typeof body === "object" ? body as { error?: { message?: unknown; status?: unknown; details?: Array<{ reason?: unknown; metadata?: { service?: unknown } }> } } : {};
  const message = typeof envelope.error?.message === "string" ? envelope.error.message.toLowerCase() : "";
  const reasons = Array.isArray(envelope.error?.details) ? envelope.error.details.map((detail) => typeof detail.reason === "string" ? detail.reason : "") : [];
  if (reasons.includes("SERVICE_DISABLED") || message.includes("api has not been used") || message.includes("is disabled")) return "GBP_API_NOT_ENABLED";
  if (status === 429) return "GBP_RATE_LIMITED";
  if (status === 401) return "GBP_OAUTH_ACCOUNT_MISMATCH";
  if (status === 403) return "GBP_ACCESS_DENIED";
  return `GBP_PROVIDER_${status}`;
}

export async function googleApiJson<T>(url: string | URL, headers: HeadersInit, runtime: GoogleRequestRuntime = {}): Promise<GoogleApiResult<T>> {
  const request = runtime.fetch ?? fetch;
  const pause = runtime.sleep ?? sleep;
  const random = runtime.random ?? Math.random;
  const maxAttempts = Math.max(1, Math.min(runtime.maxAttempts ?? GOOGLE_MAX_ATTEMPTS, GOOGLE_MAX_ATTEMPTS));
  let lastStatus = 502;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const response = await request(url, { headers });
    lastStatus = response.status;
    const body = await response.json().catch(() => ({})) as T;
    if (response.ok) return { body, attempts: attempt };

    const retryable = response.status === 429 || response.status >= 500;
    if (!retryable || attempt === maxAttempts) throw new Error(googlePublicError(response.status, body));
    const retryAfterSeconds = Number(response.headers.get("retry-after"));
    const retryAfterMs = Number.isFinite(retryAfterSeconds) && retryAfterSeconds >= 0 ? retryAfterSeconds * 1_000 : 0;
    const exponentialMs = GOOGLE_RETRY_BASE_MS * (2 ** (attempt - 1));
    const jitterMs = Math.floor(random() * GOOGLE_RETRY_BASE_MS);
    await pause(Math.min(Math.max(retryAfterMs, exponentialMs + jitterMs), GOOGLE_MAX_RETRY_DELAY_MS));
  }

  throw new Error(googlePublicError(lastStatus));
}

function socialJson(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

function publicOAuthErrorCode(provider: SocialProvider, detail: string) {
  const safeCodes = new Set([
    "AUTH_DENIED", "AUTH_CODE_MISSING", "OAUTH_CALLBACK_IN_PROGRESS", "OAUTH_CALLBACK_ALREADY_USED",
    "GBP_API_NOT_ENABLED", "GBP_NO_ACCESSIBLE_ACCOUNT", "GBP_ACCOUNT_WITHOUT_LOCATIONS",
    "GBP_LOCATION_DISCOVERY_DEFECT", "GBP_OAUTH_ACCOUNT_MISMATCH", "GBP_RATE_LIMITED", "GBP_ACCESS_DENIED",
    "LINKEDIN_CLIENT_CREDENTIALS_INVALID", "LINKEDIN_REDIRECT_URI_MISMATCH", "LINKEDIN_AUTHORIZATION_CODE_INVALID",
    "LINKEDIN_PROFILE_ACCESS_DENIED", "LINKEDIN_TOKEN_REJECTED", "LINKEDIN_USERINFO_REJECTED",
  ]);
  if (safeCodes.has(detail)) return detail;
  if (detail.startsWith("MISSING_PERMISSIONS:")) return "MISSING_PERMISSIONS";
  if (detail === "NESSUN_ACCOUNT_INSTAGRAM_PROFESSIONALE_COLLEGATO_A_UNA_PAGINA") return detail;
  if (detail === "NESSUNA_PAGINA_FACEBOOK_GESTIBILE") return detail;
  if (detail === "NESSUNA_PAGINA_LINKEDIN_AMMINISTRATA_O_ACCESSO_COMMUNITY_MANAGEMENT_NON_ATTIVO") return detail;
  return `${provider}_OAUTH_FAILED`;
}

function linkedinFailureCode(stage: "TOKEN" | "USERINFO", status: number, detail: unknown) {
  const message = typeof detail === "string" ? detail.toLowerCase() : "";
  if (message.includes("redirect_uri") || message.includes("redirect uri")) return "LINKEDIN_REDIRECT_URI_MISMATCH";
  if (message.includes("invalid_client") || message.includes("client authentication") || message.includes("client secret")) return "LINKEDIN_CLIENT_CREDENTIALS_INVALID";
  if (message.includes("authorization code") || message.includes("invalid_grant") || message.includes("code has expired")) return "LINKEDIN_AUTHORIZATION_CODE_INVALID";
  if (message.includes("insufficient") || message.includes("permission") || message.includes("scope")) return stage === "USERINFO" ? "LINKEDIN_PROFILE_ACCESS_DENIED" : "MISSING_PERMISSIONS:LINKEDIN";
  return `LINKEDIN_${stage}_REJECTED_${status}`;
}

function bearer(request: Request) {
  const value = request.headers.get("authorization");
  return value?.startsWith("Bearer ") ? value.slice(7).trim() || null : null;
}

async function readBody(request: Request) {
  try { return await request.json() as Record<string, unknown>; }
  catch { return {}; }
}

function isProvider(value: unknown): value is SocialProvider {
  return typeof value === "string" && (PROVIDERS as readonly string[]).includes(value);
}

function baseUrl(env: SocialEnv, requestUrl?: string) {
  const configured = env.APP_BASE_URL?.trim().replace(/\/$/, "");
  if (configured) return configured;
  return requestUrl ? new URL(requestUrl).origin : "";
}

function metaVersion(env: SocialEnv) {
  const value = env.META_GRAPH_VERSION?.trim() || "v26.0";
  return /^v\d+\.\d+$/.test(value) ? value : "v26.0";
}

export function linkedinVersion(env: SocialEnv) {
  const value = env.LINKEDIN_API_VERSION?.trim() || "202608";
  return /^20\d{4}$/.test(value) ? value : "202608";
}

function linkedinOrganizationMode(env: SocialEnv) {
  return env.LINKEDIN_ORGANIZATION_ACCESS?.trim().toLowerCase() === "true";
}

export function missingProviderConfiguration(provider: SocialProvider, env: SocialEnv) {
  const missing: string[] = [];
  if (!env.DATABASE_URL) missing.push("DATABASE_URL");
  if (!env.SOCIAL_TOKEN_KEY) missing.push("SOCIAL_TOKEN_KEY");
  else if (env.SOCIAL_TOKEN_KEY.length < 24) missing.push("SOCIAL_TOKEN_KEY (minimo 24 caratteri)");
  if (provider === "FACEBOOK" || provider === "INSTAGRAM") {
    if (!env.META_APP_ID) missing.push("META_APP_ID");
    if (!env.META_APP_SECRET) missing.push("META_APP_SECRET");
  } else if (provider === "LINKEDIN") {
    if (!env.LINKEDIN_CLIENT_ID) missing.push("LINKEDIN_CLIENT_ID");
    if (!env.LINKEDIN_CLIENT_SECRET) missing.push("LINKEDIN_CLIENT_SECRET");
  } else {
    if (!env.GOOGLE_CLIENT_ID) missing.push("GOOGLE_CLIENT_ID");
    if (!env.GOOGLE_CLIENT_SECRET) missing.push("GOOGLE_CLIENT_SECRET");
  }
  return missing;
}

export function providerConfigured(provider: SocialProvider, env: SocialEnv) {
  return missingProviderConfiguration(provider, env).length === 0;
}

export function providerCapabilities(provider: SocialProvider) {
  if (provider === "INSTAGRAM") return { publish: ["POST", "STORY", "CAROUSEL", "REEL"], note: "Reel solo con MP4 9:16, QA PASS e approvazione." };
  if (provider === "FACEBOOK") return { publish: ["POST", "REEL"], note: "Reel con sessione ufficiale video_reels e QA PASS." };
  if (provider === "LINKEDIN") return { publish: ["POST"], note: "I caroselli organici richiedono più immagini; le storie non sono un formato LinkedIn." };
  return { publish: ["POST"], note: "Google Business Profile pubblica Local Posts; storie e caroselli non esistono nell’API GBP." };
}

function lastVerificationRefreshable(metadata: Record<string, unknown>) {
  const verification = metadata.lastVerification;
  if (!verification || typeof verification !== "object") return false;
  const record = verification as { ok?: unknown; token?: { refreshable?: unknown } };
  return record.ok === true && record.token?.refreshable === true;
}

export function socialReadiness(input: { provider: SocialProvider; configured: boolean; status?: string | null; permissions?: unknown; expiresAt?: string | null; lastValidatedAt?: string | null; accountType?: string | null; lastError?: string | null; refreshable?: boolean }, now = Date.now()): { state: SocialReadiness; detail: string } {
  if (!input.configured) return { state: "BLOCKED_PROVIDER", detail: "La configurazione OAuth necessaria non è disponibile sul server della versione corrente." };
  const status = input.status?.trim().toUpperCase() || "NOT_CONNECTED";
  if (input.lastError && status !== "ACTIVE") return { state: "FAIL", detail: "L’ultimo tentativo OAuth è fallito: il dettaglio è disponibile nella scheda del canale." };
  const permissions = Array.isArray(input.permissions) ? input.permissions.filter((permission): permission is string => typeof permission === "string") : [];
  if (status === "ACTIVE") {
    // A Google access token lasts 1 hour and is renewed with the refresh token (verified on reel-qa,
    // 16/11/2026): its expiry alone is not a user action when the last verification proved it refreshable.
    const renewable = input.provider === "GBP" && input.refreshable === true;
    if (!renewable && input.expiresAt && Number.isFinite(Date.parse(input.expiresAt)) && Date.parse(input.expiresAt) <= now) {
      return { state: "USER_ACTION_REQUIRED", detail: input.provider === "GBP"
        ? "Il token Google è scaduto. Ricollega l’account o verifica il rinnovo OAuth prima di pubblicare."
        : "L’autorizzazione è scaduta e richiede un nuovo consenso OAuth." };
    }
    if (!input.lastValidatedAt) return { state: "USER_ACTION_REQUIRED", detail: "Connessione mai verificata con il provider: premi «Verifica» prima di pubblicare." };
    if (!Number.isFinite(Date.parse(input.lastValidatedAt)) || Date.parse(input.lastValidatedAt) < now - 7 * 24 * 60 * 60 * 1000) {
      return { state: "USER_ACTION_REQUIRED", detail: "La connessione non viene verificata con il provider da oltre 7 giorni. Riconvalida l’account prima di pubblicare." };
    }
    const analyticsPermission = input.provider === "INSTAGRAM" ? "instagram_manage_insights" : null;
    if (analyticsPermission && !permissions.includes(analyticsPermission)) return { state: "USER_ACTION_REQUIRED", detail: `Manca il consenso ${analyticsPermission} richiesto per Analytics.` };
    return { state: "PASS_REAL", detail: "Account attivo con credenziali cifrate e validazione reale del provider." };
  }
  if (["NOT_CONNECTED", "DISCONNECTED", "PENDING", "CONNECTING", "PENDING_SELECTION", "OAUTH_PENDING", "RECONNECT_REQUIRED", "TOKEN_EXPIRED", "EXPIRED", "TOKEN_INVALID"].includes(status)) return { state: "USER_ACTION_REQUIRED", detail: status === "PENDING_SELECTION" ? "Scegli l’account restituito dal provider per completare il collegamento." : "È necessario completare o ripetere l’autorizzazione OAuth." };
  return { state: "FAIL", detail: "Il provider ha restituito uno stato di errore reale; non viene trattato come collegato." };
}

function toBase64Url(bytes: Uint8Array) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(value: string) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((value.length + 3) % 4);
  const binary = atob(normalized);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

async function hmac(value: string, secret: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(`state:${secret}`), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value));
  return toBase64Url(new Uint8Array(signature));
}

export async function createOAuthState(input: Omit<OAuthState, "exp" | "nonce">, secret: string, now = Date.now()) {
  const payload: OAuthState = { ...input, exp: now + 10 * 60_000, nonce: crypto.randomUUID() };
  const encoded = toBase64Url(new TextEncoder().encode(JSON.stringify(payload)));
  return `${encoded}.${await hmac(encoded, secret)}`;
}

export async function verifyOAuthState(value: string, secret: string, now = Date.now()): Promise<OAuthState> {
  const [encoded, signature] = value.split(".");
  if (!encoded || !signature) throw new Error("OAUTH_STATE_INVALID");
  const expected = await hmac(encoded, secret);
  if (expected.length !== signature.length) throw new Error("OAUTH_STATE_INVALID");
  let diff = 0;
  for (let index = 0; index < expected.length; index += 1) diff |= expected.charCodeAt(index) ^ signature.charCodeAt(index);
  if (diff !== 0) throw new Error("OAUTH_STATE_INVALID");
  const payload = JSON.parse(new TextDecoder().decode(fromBase64Url(encoded))) as OAuthState;
  if (!isProvider(payload.provider) || !payload.profileId || !payload.callbackUri || payload.exp < now) throw new Error("OAUTH_STATE_EXPIRED");
  return payload;
}

async function aesKey(secret: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`token:${secret}`));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function encryptTokenBundle(bundle: TokenBundle, secret: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(secret), new TextEncoder().encode(JSON.stringify(bundle)));
  return `enc:v1:${toBase64Url(iv)}:${toBase64Url(new Uint8Array(cipher))}`;
}

export async function decryptTokenBundle(value: string, secret: string): Promise<TokenBundle> {
  const [prefix, version, ivPart, cipherPart] = value.split(":");
  if (prefix !== "enc" || version !== "v1" || !ivPart || !cipherPart) throw new Error("TOKEN_REFERENCE_INVALID");
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64Url(ivPart) }, await aesKey(secret), fromBase64Url(cipherPart));
  const bundle = JSON.parse(new TextDecoder().decode(plain)) as TokenBundle;
  if (!bundle.accessToken) throw new Error("TOKEN_REFERENCE_INVALID");
  return bundle;
}

async function dataApi(path: string, token: string, init: RequestInit = {}) {
  return dataApiFetch(`${DATA_API}/${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      accept: "application/json",
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers ?? {}),
    },
  });
}

type ProfileAccess = { allowed: boolean; upstreamStatus: number | null };

async function profileAccess(profileId: string, token: string): Promise<ProfileAccess> {
  const response = await dataApi(`profiles?id=eq.${encodeURIComponent(profileId)}&select=id&limit=1`, token);
  if (!response.ok) return { allowed: false, upstreamStatus: response.status };
  const rows = await response.json() as Array<{ id?: string }>;
  return { allowed: rows.some((row) => row.id === profileId), upstreamStatus: null };
}

async function canAccessProfile(profileId: string, token: string) {
  return (await profileAccess(profileId, token)).allowed;
}

function connectionMetadata(value: unknown) {
  return value && typeof value === "object" ? value as Record<string, unknown> : {};
}

function safeCandidates(value: unknown): Candidate[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const row = entry as Record<string, unknown>;
    if (typeof row.id !== "string" || typeof row.name !== "string") return [];
    return [{
      id: row.id,
      name: row.name,
      accountId: typeof row.accountId === "string" ? row.accountId : undefined,
      accountType: typeof row.accountType === "string" ? row.accountType : undefined,
      pageId: typeof row.pageId === "string" ? row.pageId : undefined,
      username: typeof row.username === "string" ? row.username : undefined,
      kind: typeof row.kind === "string" ? row.kind : undefined,
    }];
  }).slice(0, 100);
}

async function upsertConnection(sql: Sql, input: {
  profileId: string;
  provider: SocialProvider;
  status: string;
  providerAccountId?: string | null | undefined;
  accountName?: string | null | undefined;
  tokenReference?: string | null | undefined;
  permissions?: string[] | undefined;
  expiresAt?: string | null | undefined;
  metadata?: Record<string, unknown> | undefined;
}) {
  const metadata = JSON.stringify(input.metadata ?? {});
  const permissions = JSON.stringify(input.permissions ?? []);
  await sql`
    insert into public.social_connections
      (profile_id, provider, status, provider_account_id, account_name, token_reference, permissions, expires_at, metadata, last_validated_at, updated_at)
    values
      (${input.profileId}::uuid, ${input.provider}, ${input.status}, ${input.providerAccountId ?? null}, ${input.accountName ?? null}, ${input.tokenReference ?? null}, ${permissions}::jsonb, ${input.expiresAt ?? null}::timestamptz, ${metadata}::jsonb, now(), now())
    on conflict (profile_id, provider) do update set
      status = excluded.status,
      provider_account_id = excluded.provider_account_id,
      account_name = excluded.account_name,
      token_reference = excluded.token_reference,
      permissions = excluded.permissions,
      expires_at = excluded.expires_at,
      metadata = excluded.metadata,
      last_validated_at = now(),
      updated_at = now()
  `;
}

async function persistOAuthFailure(sql: Sql, state: OAuthState, publicError: string) {
  const existing = await storedConnection(sql, state.profileId, state.provider);
  const metadata = { ...connectionMetadata(existing?.metadata), lastOAuthError: publicError, lastOAuthErrorAt: new Date().toISOString() };
  if (existing) {
    await sql`update public.social_connections set metadata=${JSON.stringify(metadata)}::jsonb, updated_at=now() where profile_id=${state.profileId}::uuid and provider=${state.provider}`;
    return;
  }
  await upsertConnection(sql, { profileId: state.profileId, provider: state.provider, status: "PROVIDER_ERROR", metadata });
}

async function claimOAuthCallback(sql: Sql, state: OAuthState): Promise<OAuthCallbackClaim> {
  const inserted = await sql`
    insert into public.social_oauth_callbacks (nonce, profile_id, provider, status, expires_at)
    values (${state.nonce}, ${state.profileId}::uuid, ${state.provider}, 'PROCESSING', to_timestamp(${Math.floor(state.exp / 1000)}))
    on conflict (nonce) do nothing
    returning status
  ` as unknown as Array<{ status: OAuthCallbackClaim["status"] }>;
  if (inserted[0]) return { claimed: true, status: "PROCESSING", result: {} };

  const existing = await sql`
    select status, result
    from public.social_oauth_callbacks
    where nonce=${state.nonce} and profile_id=${state.profileId}::uuid and provider=${state.provider}
    limit 1
  ` as unknown as Array<{ status: OAuthCallbackClaim["status"]; result: unknown }>;
  const row = existing[0];
  if (!row) return { claimed: false, status: "FAILED", result: {} };
  const result = row.result && typeof row.result === "object" ? row.result as Record<string, string> : {};
  return { claimed: false, status: row.status, result };
}

async function finishOAuthCallback(sql: Sql, state: OAuthState, status: "COMPLETED" | "FAILED", result: Record<string, string>, errorCode?: string) {
  await sql`
    update public.social_oauth_callbacks
    set status=${status}, result=${JSON.stringify(result)}::jsonb, error_code=${errorCode ?? null}, updated_at=now()
    where nonce=${state.nonce} and profile_id=${state.profileId}::uuid and provider=${state.provider}
  `;
}

async function storedConnection(sql: Sql, profileId: string, provider: SocialProvider): Promise<StoredConnection | null> {
  const rows = await sql`
    select provider, status, provider_account_id, account_name, token_reference, permissions, expires_at, metadata, last_validated_at, updated_at
    from public.social_connections
    where profile_id = ${profileId}::uuid and provider = ${provider}
    limit 1
  ` as unknown as StoredConnection[];
  return rows[0] ?? null;
}

function oauthRedirect(state: OAuthState, params: Record<string, string>) {
  const target = new URL("/app/social", new URL(state.callbackUri).origin);
  for (const [key, value] of Object.entries(params)) target.searchParams.set(key, value);
  return Response.redirect(target.toString(), 302);
}

function providerScopes(provider: SocialProvider, env: SocialEnv) {
  if (provider === "FACEBOOK" || provider === "INSTAGRAM") return [...META_SCOPES[provider]];
  if (provider === "GBP") return [GOOGLE_SCOPE];
  return linkedinOrganizationMode(env)
    ? ["openid", "profile", "rw_organization_admin", "w_organization_social"]
    : ["openid", "profile", "w_member_social"];
}

function buildAuthorizationUrl(provider: SocialProvider, env: SocialEnv, state: string, callbackUri: string) {
  const scopes = providerScopes(provider, env);
  if (provider === "FACEBOOK" || provider === "INSTAGRAM") {
    const url = new URL(`https://www.facebook.com/${metaVersion(env)}/dialog/oauth`);
    url.searchParams.set("client_id", env.META_APP_ID!);
    url.searchParams.set("redirect_uri", callbackUri);
    url.searchParams.set("state", state);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", scopes.join(","));
    return { url: url.toString(), scopes };
  }
  if (provider === "LINKEDIN") {
    const url = new URL("https://www.linkedin.com/oauth/v2/authorization");
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", env.LINKEDIN_CLIENT_ID!);
    url.searchParams.set("redirect_uri", callbackUri);
    url.searchParams.set("state", state);
    url.searchParams.set("scope", scopes.join(" "));
    return { url: url.toString(), scopes };
  }
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", env.GOOGLE_CLIENT_ID!);
  url.searchParams.set("redirect_uri", callbackUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", scopes.join(" "));
  url.searchParams.set("state", state);
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent select_account");
  url.searchParams.set("include_granted_scopes", "true");
  return { url: url.toString(), scopes };
}

async function metaLongUserToken(code: string, callbackUri: string, env: SocialEnv) {
  const version = metaVersion(env);
  const exchange = new URL(`https://graph.facebook.com/${version}/oauth/access_token`);
  exchange.searchParams.set("client_id", env.META_APP_ID!);
  exchange.searchParams.set("client_secret", env.META_APP_SECRET!);
  exchange.searchParams.set("redirect_uri", callbackUri);
  exchange.searchParams.set("code", code);
  const shortResponse = await fetch(exchange);
  const shortBody = await shortResponse.json() as { access_token?: string; expires_in?: number; error?: { message?: string } };
  if (!shortResponse.ok || !shortBody.access_token) throw new Error(shortBody.error?.message || `META_TOKEN_${shortResponse.status}`);

  const longUrl = new URL(`https://graph.facebook.com/${version}/oauth/access_token`);
  longUrl.searchParams.set("grant_type", "fb_exchange_token");
  longUrl.searchParams.set("client_id", env.META_APP_ID!);
  longUrl.searchParams.set("client_secret", env.META_APP_SECRET!);
  longUrl.searchParams.set("fb_exchange_token", shortBody.access_token);
  const longResponse = await fetch(longUrl);
  const longBody = await longResponse.json() as { access_token?: string; expires_in?: number; error?: { message?: string } };
  if (!longResponse.ok || !longBody.access_token) throw new Error(longBody.error?.message || `META_LONG_TOKEN_${longResponse.status}`);
  return { accessToken: longBody.access_token, expiresIn: longBody.expires_in ?? shortBody.expires_in ?? null };
}

type MetaPage = { id: string; name: string; access_token?: string; instagram_business_account?: { id?: string; username?: string; name?: string } };

async function metaPages(userAccessToken: string, env: SocialEnv) {
  const url = new URL(`https://graph.facebook.com/${metaVersion(env)}/me/accounts`);
  url.searchParams.set("fields", "id,name,access_token,tasks,instagram_business_account{id,username,name}");
  url.searchParams.set("limit", "100");
  url.searchParams.set("access_token", userAccessToken);
  const response = await fetch(url);
  const body = await response.json() as { data?: MetaPage[]; error?: { message?: string } };
  if (!response.ok) throw new Error(body.error?.message || `META_PAGES_${response.status}`);
  return body.data ?? [];
}

function metaCandidates(provider: "FACEBOOK" | "INSTAGRAM", pages: MetaPage[]): Candidate[] {
  if (provider === "FACEBOOK") return pages.map((page) => ({ id: page.id, name: page.name, pageId: page.id, kind: "PAGE" }));
  return pages.flatMap((page) => {
    const account = page.instagram_business_account;
    if (!account?.id) return [];
    return [{ id: account.id, name: account.name || account.username || page.name, username: account.username, pageId: page.id, kind: "INSTAGRAM_BUSINESS" }];
  });
}

async function activateMetaCandidate(sql: Sql, state: Pick<OAuthState, "profileId" | "provider">, userAccessToken: string, candidateId: string, env: SocialEnv, grantedPermissions = providerScopes(state.provider, env)) {
  if (state.provider !== "FACEBOOK" && state.provider !== "INSTAGRAM") throw new Error("META_PROVIDER_INVALID");
  const pages = await metaPages(userAccessToken, env);
  const candidates = metaCandidates(state.provider, pages);
  const candidate = candidates.find((item) => item.id === candidateId);
  if (!candidate) throw new Error("SOCIAL_ACCOUNT_NOT_FOUND");
  const page = pages.find((item) => item.id === candidate.pageId);
  if (!page?.access_token) throw new Error("META_PAGE_TOKEN_MISSING");
  const tokenReference = await encryptTokenBundle({ accessToken: page.access_token, kind: "meta_page" }, env.SOCIAL_TOKEN_KEY!);
  await upsertConnection(sql, {
    profileId: state.profileId,
    provider: state.provider,
    status: "ACTIVE",
    providerAccountId: candidate.id,
    accountName: candidate.username ? `${candidate.name} (@${candidate.username})` : candidate.name,
    tokenReference,
    permissions: grantedPermissions,
    metadata: { pageId: candidate.pageId, pageName: page.name, username: candidate.username ?? null, accountKind: candidate.kind },
  });
}

export async function metaGrantedPermissions(accessToken: string, env: SocialEnv, fetcher: typeof fetch = fetch) {
  const url = new URL(`https://graph.facebook.com/${metaVersion(env)}/me/permissions`);
  url.searchParams.set("access_token", accessToken);
  const response = await fetcher(url);
  const body = await response.json() as { data?: Array<{ permission?: unknown; status?: unknown }>; error?: { message?: string } };
  if (!response.ok || !Array.isArray(body.data)) throw new Error(body.error?.message || `META_PERMISSIONS_${response.status}`);
  return body.data.flatMap((entry) => entry.status === "granted" && typeof entry.permission === "string" ? [entry.permission] : []);
}

async function linkedinExchange(code: string, callbackUri: string, env: SocialEnv) {
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code,
    client_id: env.LINKEDIN_CLIENT_ID!,
    client_secret: env.LINKEDIN_CLIENT_SECRET!,
    redirect_uri: callbackUri,
  });
  const response = await fetch("https://www.linkedin.com/oauth/v2/accessToken", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form });
  const body = await response.json() as { access_token?: string; expires_in?: number; refresh_token?: string; scope?: string; error?: string; error_description?: string };
  if (!response.ok || !body.access_token) throw new Error(linkedinFailureCode("TOKEN", response.status, body.error_description || body.error));
  return body;
}

export function linkedinGrantedPermissions(scope: string | undefined, requested: string[]) {
  if (typeof scope !== "string") return [...requested];
  return scope.split(/[\s,]+/).map((permission) => permission.trim()).filter(Boolean);
}

async function linkedinUserInfo(accessToken: string) {
  const response = await fetch("https://api.linkedin.com/v2/userinfo", { headers: { authorization: `Bearer ${accessToken}` } });
  const body = await response.json() as { sub?: string; name?: string; given_name?: string; family_name?: string; message?: string; error_description?: string };
  if (!response.ok || !body.sub) throw new Error(linkedinFailureCode("USERINFO", response.status, body.error_description || body.message));
  return { id: body.sub, name: body.name || [body.given_name, body.family_name].filter(Boolean).join(" ") || "Profilo LinkedIn" };
}

async function linkedinOrganizations(accessToken: string, env: SocialEnv): Promise<Candidate[]> {
  const url = new URL("https://api.linkedin.com/rest/organizationAcls");
  url.searchParams.set("q", "roleAssignee");
  url.searchParams.set("role", "ADMINISTRATOR");
  url.searchParams.set("state", "APPROVED");
  url.searchParams.set("projection", "(elements*(*,organization~(localizedName)))");
  const response = await fetch(url, { headers: { authorization: `Bearer ${accessToken}`, "X-Restli-Protocol-Version": "2.0.0", "Linkedin-Version": linkedinVersion(env) } });
  const body = await response.json() as { elements?: Array<{ organization?: string; "organization~"?: { localizedName?: string } }>; message?: string };
  if (!response.ok) throw new Error(body.message || `LINKEDIN_ORGS_${response.status}`);
  return (body.elements ?? []).flatMap((entry) => {
    const urn = entry.organization;
    if (!urn) return [];
    const id = urn.split(":").pop();
    if (!id) return [];
    return [{ id, name: entry["organization~"]?.localizedName || `Pagina ${id}`, kind: "ORGANIZATION" }];
  });
}

async function googleExchange(code: string, callbackUri: string, env: SocialEnv) {
  const form = new URLSearchParams({
    code,
    client_id: env.GOOGLE_CLIENT_ID!,
    client_secret: env.GOOGLE_CLIENT_SECRET!,
    redirect_uri: callbackUri,
    grant_type: "authorization_code",
  });
  const response = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form });
  const body = await response.json() as { access_token?: string; expires_in?: number; refresh_token?: string; error_description?: string };
  if (!response.ok || !body.access_token) throw new Error(body.error_description || `GOOGLE_TOKEN_${response.status}`);
  return body;
}

type GoogleAccount = { name?: string; accountName?: string; type?: "PERSONAL" | "LOCATION_GROUP" | "USER_GROUP" | "ORGANIZATION" | string; role?: string; permissionLevel?: string };

export async function googleLocations(accessToken: string, runtime: GoogleRequestRuntime = {}): Promise<Candidate[]> {
  const headers = { authorization: `Bearer ${accessToken}` };
  const accounts: GoogleAccount[] = [];
  let accountPageToken: string | undefined;
  const seenAccountPageTokens = new Set<string>();
  for (;;) {
    const accountUrl = new URL("https://mybusinessaccountmanagement.googleapis.com/v1/accounts");
    accountUrl.searchParams.set("pageSize", "20");
    if (accountPageToken) accountUrl.searchParams.set("pageToken", accountPageToken);
    const { body } = await googleApiJson<{ accounts?: GoogleAccount[]; nextPageToken?: string }>(accountUrl, headers, runtime);
    accounts.push(...(body.accounts ?? []));
    accountPageToken = body.nextPageToken;
    if (!accountPageToken) break;
    if (seenAccountPageTokens.has(accountPageToken)) throw new Error("GBP_LOCATION_DISCOVERY_DEFECT");
    seenAccountPageTokens.add(accountPageToken);
  }
  if (!accounts.some((account) => account.name)) throw new Error("GBP_NO_ACCESSIBLE_ACCOUNT");
  const candidates: Candidate[] = [];
  const discoveryFailures: string[] = [];
  let successfulLocationQueries = 0;
  for (const account of accounts) {
    if (!account.name) continue;
    let locationPageToken: string | undefined;
    for (let page = 0; page < 2 && candidates.length < 100; page += 1) {
      const locationUrl = new URL(`https://mybusinessbusinessinformation.googleapis.com/v1/${account.name}/locations`);
      locationUrl.searchParams.set("readMask", "name,title,storefrontAddress,metadata");
      locationUrl.searchParams.set("pageSize", "100");
      if (locationPageToken) locationUrl.searchParams.set("pageToken", locationPageToken);
      try {
        const { body } = await googleApiJson<{ locations?: Array<{ name?: string; title?: string; storefrontAddress?: { locality?: string; administrativeArea?: string } }>; nextPageToken?: string }>(locationUrl, headers, runtime);
        successfulLocationQueries += 1;
        for (const location of body.locations ?? []) {
          if (!location.name) continue;
          const locality = [location.storefrontAddress?.locality, location.storefrontAddress?.administrativeArea].filter(Boolean).join(", ");
          candidates.push({ id: location.name, accountId: account.name, accountType: account.type || "ACCOUNT_TYPE_UNSPECIFIED", name: locality ? `${location.title || location.name} · ${locality}` : location.title || location.name, kind: "LOCATION" });
          if (candidates.length >= 100) break;
        }
        locationPageToken = body.nextPageToken;
        if (!locationPageToken) break;
      } catch (reason) {
        const code = reason instanceof Error ? reason.message : "GBP_LOCATION_DISCOVERY_DEFECT";
        if (code === "GBP_RATE_LIMITED" || code === "GBP_API_NOT_ENABLED" || code === "GBP_OAUTH_ACCOUNT_MISMATCH") throw reason;
        discoveryFailures.push(`${account.type || "ACCOUNT_TYPE_UNSPECIFIED"}:${code}`);
        break;
      }
    }
  }
  if (!candidates.length && discoveryFailures.length) throw new Error("GBP_LOCATION_DISCOVERY_DEFECT");
  if (!candidates.length && successfulLocationQueries > 0) throw new Error("GBP_ACCOUNT_WITHOUT_LOCATIONS");
  return candidates;
}

async function handleConnect(request: Request, env: SocialEnv) {
  if (request.method !== "POST") return socialJson({ error: "METHOD_NOT_ALLOWED" }, 405);
  const token = bearer(request);
  if (!token) return socialJson({ error: "AUTH_REQUIRED" }, 401);
  const body = await readBody(request);
  const profileId = typeof body.profileId === "string" ? body.profileId : "";
  const provider = body.provider;
  if (!profileId || !isProvider(provider)) return socialJson({ error: "PROFILE_AND_PROVIDER_REQUIRED" }, 400);
  const missingConfiguration = missingProviderConfiguration(provider, env);
  if (missingConfiguration.length) {
    console.error("social-provider-not-configured", { provider, missingConfiguration });
    return socialJson({ error: "PROVIDER_NOT_CONFIGURED", provider }, 503);
  }
  if (!await canAccessProfile(profileId, token)) return socialJson({ error: "PROFILE_NOT_FOUND" }, 404);
  const sql = neon(env.DATABASE_URL!);
  const demo = await sql`select public.is_demo_persistent_profile(${profileId}::uuid) value` as unknown as Array<{ value: boolean }>;
  if (demo[0]?.value === true) return socialJson({ error: "DEMO_EXTERNAL_CONNECTION_DISABLED" }, 409);
  const callbackUri = `${baseUrl(env, request.url)}/api/social/callback/${provider.toLowerCase()}`;
  const state = await createOAuthState({ provider, profileId, callbackUri }, env.SOCIAL_TOKEN_KEY!);
  const authorization = buildAuthorizationUrl(provider, env, state, callbackUri);
  return socialJson({ provider, url: authorization.url, callbackUri, scopes: authorization.scopes });
}

async function handleCallback(request: Request, env: SocialEnv, providerFromPath: string) {
  const provider = providerFromPath.toUpperCase();
  if (!isProvider(provider)) return socialJson({ error: "PROVIDER_INVALID" }, 404);
  if (!providerConfigured(provider, env)) return socialJson({ error: "PROVIDER_NOT_CONFIGURED" }, 503);
  const url = new URL(request.url);
  const stateValue = url.searchParams.get("state") || "";
  let state: OAuthState;
  try { state = await verifyOAuthState(stateValue, env.SOCIAL_TOKEN_KEY!); }
  catch (reason) { return socialJson({ error: reason instanceof Error ? reason.message : "OAUTH_STATE_INVALID" }, 400); }
  if (state.provider !== provider) return socialJson({ error: "OAUTH_PROVIDER_MISMATCH" }, 400);
  if (url.searchParams.get("error")) return oauthRedirect(state, { social_error: url.searchParams.get("error") === "unauthorized_scope_error" ? "MISSING_PERMISSIONS" : "AUTH_DENIED" });
  const code = url.searchParams.get("code");
  if (!code) return oauthRedirect(state, { social_error: "AUTH_CODE_MISSING" });
  const sql = neon(env.DATABASE_URL!);
  const claim = await claimOAuthCallback(sql, state);
  if (!claim.claimed) {
    if (claim.status === "COMPLETED" && Object.keys(claim.result).length) return oauthRedirect(state, claim.result);
    return oauthRedirect(state, { social_error: claim.status === "PROCESSING" ? "OAUTH_CALLBACK_IN_PROGRESS" : "OAUTH_CALLBACK_ALREADY_USED" });
  }
  try {
    if (provider === "FACEBOOK" || provider === "INSTAGRAM") {
      const token = await metaLongUserToken(code, state.callbackUri, env);
      const grantedPermissions = await metaGrantedPermissions(token.accessToken, env);
      const missingPermissions = providerScopes(provider, env).filter((permission) => !grantedPermissions.includes(permission));
      if (missingPermissions.length) throw new Error(`MISSING_PERMISSIONS:${missingPermissions.join(",")}`);
      const pages = await metaPages(token.accessToken, env);
      const candidates = metaCandidates(provider, pages);
      if (!candidates.length) throw new Error(provider === "INSTAGRAM" ? "NESSUN_ACCOUNT_INSTAGRAM_PROFESSIONALE_COLLEGATO_A_UNA_PAGINA" : "NESSUNA_PAGINA_FACEBOOK_GESTIBILE");
      const tokenReference = await encryptTokenBundle({ accessToken: token.accessToken, expiresAt: token.expiresIn ? new Date(Date.now() + token.expiresIn * 1000).toISOString() : null, kind: "meta_user_pending" }, env.SOCIAL_TOKEN_KEY!);
      await upsertConnection(sql, { profileId: state.profileId, provider, status: "PENDING_SELECTION", tokenReference, permissions: grantedPermissions, metadata: { candidates } });
      const result = { selection: provider };
      await finishOAuthCallback(sql, state, "COMPLETED", result);
      return oauthRedirect(state, result);
    }

    if (provider === "LINKEDIN") {
      const token = await linkedinExchange(code, state.callbackUri, env);
      const requestedPermissions = providerScopes(provider, env);
      const grantedPermissions = linkedinGrantedPermissions(token.scope, requestedPermissions);
      // LinkedIn may return a narrower or incomplete `scope` value from the token
      // endpoint even when the authorization code was issued successfully.  The
      // reliable validation for the member connection is the OIDC userinfo call
      // below: it proves that the token can read the authorized LinkedIn profile.
      // Do not reject a valid callback merely because this optional response field
      // omits a requested scope; publishing remains protected by LinkedIn itself.
      const expiresAt = token.expires_in ? new Date(Date.now() + token.expires_in * 1000).toISOString() : null;
      const tokenReference = await encryptTokenBundle({ accessToken: token.access_token!, refreshToken: token.refresh_token ?? null, expiresAt, kind: "linkedin" }, env.SOCIAL_TOKEN_KEY!);
      if (linkedinOrganizationMode(env)) {
        const candidates = await linkedinOrganizations(token.access_token!, env);
        if (!candidates.length) throw new Error("NESSUNA_PAGINA_LINKEDIN_AMMINISTRATA_O_ACCESSO_COMMUNITY_MANAGEMENT_NON_ATTIVO");
        await upsertConnection(sql, { profileId: state.profileId, provider, status: "PENDING_SELECTION", tokenReference, permissions: grantedPermissions, expiresAt, metadata: { candidates, accountType: "ORGANIZATION" } });
        const result = { selection: provider };
        await finishOAuthCallback(sql, state, "COMPLETED", result);
        return oauthRedirect(state, result);
      }
      const member = await linkedinUserInfo(token.access_token!);
      await upsertConnection(sql, { profileId: state.profileId, provider, status: "ACTIVE", providerAccountId: member.id, accountName: member.name, tokenReference, permissions: grantedPermissions, expiresAt, metadata: { accountType: "MEMBER" } });
      const result = { connected: provider };
      await finishOAuthCallback(sql, state, "COMPLETED", result);
      return oauthRedirect(state, result);
    }

    const token = await googleExchange(code, state.callbackUri, env);
    const expiresAt = token.expires_in ? new Date(Date.now() + token.expires_in * 1000).toISOString() : null;
    const tokenReference = await encryptTokenBundle({ accessToken: token.access_token!, refreshToken: token.refresh_token ?? null, expiresAt, kind: "google" }, env.SOCIAL_TOKEN_KEY!);
    const candidates = await googleLocations(token.access_token!);
    await upsertConnection(sql, { profileId: state.profileId, provider, status: "PENDING_SELECTION", tokenReference, permissions: [GOOGLE_SCOPE], expiresAt, metadata: { candidates } });
    const result = { selection: provider };
    await finishOAuthCallback(sql, state, "COMPLETED", result);
    return oauthRedirect(state, result);
  } catch (reason) {
    const errorCode = reason instanceof Error ? reason.message : "SOCIAL_OAUTH_FAILED";
    const publicError = publicOAuthErrorCode(provider, errorCode);
    await finishOAuthCallback(sql, state, "FAILED", {}, errorCode).catch(() => undefined);
    await persistOAuthFailure(sql, state, publicError).catch(() => undefined);
    console.error("social-oauth-callback", { provider, errorCode });
    return oauthRedirect(state, { social_error: publicOAuthErrorCode(provider, errorCode) });
  }
}

async function handleStatus(request: Request, env: SocialEnv) {
  if (request.method !== "GET") return socialJson({ error: "METHOD_NOT_ALLOWED" }, 405);
  const token = bearer(request);
  if (!token) return socialJson({ error: "AUTH_REQUIRED" }, 401);
  const profileId = new URL(request.url).searchParams.get("profileId") || "";
  if (!profileId) return socialJson({ error: "PROFILE_REQUIRED" }, 400);
  const access = await profileAccess(profileId, token);
  if (access.upstreamStatus !== null) {
    console.error("social-profile-access-failed", { profileId, upstreamStatus: access.upstreamStatus });
    return socialJson({ error: "PROFILE_ACCESS_CHECK_FAILED", upstreamStatus: access.upstreamStatus }, 502);
  }
  if (!access.allowed) return socialJson({ error: "PROFILE_NOT_FOUND" }, 404);
  const response = await dataApi(`social_connections?profile_id=eq.${encodeURIComponent(profileId)}&select=provider,status,provider_account_id,account_name,permissions,expires_at,metadata,last_validated_at,updated_at`, token);
  if (!response.ok) return socialJson({ error: `SOCIAL_CONNECTIONS_${response.status}` }, 502);
  const rows = await response.json() as ConnectionRow[];
  const byProvider = new Map(rows.map((row) => [row.provider, row]));
  return socialJson({
    providers: PROVIDERS.map((provider) => {
      const row = byProvider.get(provider);
      const metadata = connectionMetadata(row?.metadata);
      const configured = providerConfigured(provider, env);
      const configurationIssues = missingProviderConfiguration(provider, env);
      const lastError = typeof metadata.lastOAuthError === "string" ? metadata.lastOAuthError : null;
      return {
        provider,
        configured,
        configurationIssues,
        verifiable: socialVerifiable(env),
        lastVerification: metadata.lastVerification && typeof metadata.lastVerification === "object" ? metadata.lastVerification : null,
        status: row?.status ?? "NOT_CONNECTED",
        accountId: row?.provider_account_id ?? null,
        accountName: row?.account_name ?? null,
        permissions: Array.isArray(row?.permissions) ? row.permissions : [],
        expiresAt: row?.expires_at ?? null,
        lastValidatedAt: row?.last_validated_at ?? null,
        candidates: row?.status === "PENDING_SELECTION" ? safeCandidates(metadata.candidates) : [],
        accountType: typeof metadata.accountType === "string" ? metadata.accountType : null,
        capabilities: providerCapabilities(provider),
        lastError,
        readiness: socialReadiness({ provider, configured, status: row?.status, permissions: row?.permissions, expiresAt: row?.expires_at, lastValidatedAt: row?.last_validated_at, accountType: typeof metadata.accountType === "string" ? metadata.accountType : null, lastError, refreshable: lastVerificationRefreshable(metadata) }),
      };
    }),
    linkedinOrganizationMode: linkedinOrganizationMode(env),
    publishingBaseUrlConfigured: Boolean(env.APP_BASE_URL),
    safeMode: socialSafeModeState(env),
  });
}

async function handleSelect(request: Request, env: SocialEnv) {
  if (request.method !== "POST") return socialJson({ error: "METHOD_NOT_ALLOWED" }, 405);
  const auth = bearer(request);
  if (!auth) return socialJson({ error: "AUTH_REQUIRED" }, 401);
  const body = await readBody(request);
  const profileId = typeof body.profileId === "string" ? body.profileId : "";
  const candidateId = typeof body.candidateId === "string" ? body.candidateId : "";
  const provider = body.provider;
  if (!profileId || !candidateId || !isProvider(provider)) return socialJson({ error: "SELECTION_REQUIRED" }, 400);
  if (!await canAccessProfile(profileId, auth)) return socialJson({ error: "PROFILE_NOT_FOUND" }, 404);
  if (!env.DATABASE_URL || !env.SOCIAL_TOKEN_KEY) return socialJson({ error: "SOCIAL_SECURITY_NOT_CONFIGURED" }, 503);
  const sql = neon(env.DATABASE_URL);
  const demo = await sql`select public.is_demo_persistent_profile(${profileId}::uuid) value` as unknown as Array<{ value: boolean }>;
  if (demo[0]?.value === true) return socialJson({ error: "DEMO_EXTERNAL_CONNECTION_DISABLED" }, 409);
  const row = await storedConnection(sql, profileId, provider);
  if (!row?.token_reference || row.status !== "PENDING_SELECTION") return socialJson({ error: "NO_PENDING_SELECTION" }, 409);
  try {
    const bundle = await decryptTokenBundle(row.token_reference, env.SOCIAL_TOKEN_KEY);
    if (provider === "FACEBOOK" || provider === "INSTAGRAM") {
      const grantedPermissions = Array.isArray(row.permissions) ? row.permissions.filter((permission): permission is string => typeof permission === "string") : [];
      await activateMetaCandidate(sql, { profileId, provider }, bundle.accessToken, candidateId, env, grantedPermissions);
    } else if (provider === "LINKEDIN") {
      if (!linkedinOrganizationMode(env)) return socialJson({ error: "LINKEDIN_ORGANIZATION_MODE_DISABLED" }, 409);
      const candidates = await linkedinOrganizations(bundle.accessToken, env);
      const candidate = candidates.find((item) => item.id === candidateId);
      if (!candidate) return socialJson({ error: "SOCIAL_ACCOUNT_NOT_FOUND" }, 404);
      const grantedPermissions = Array.isArray(row.permissions) ? row.permissions.filter((permission): permission is string => typeof permission === "string") : [];
      await upsertConnection(sql, { profileId, provider, status: "ACTIVE", providerAccountId: candidate.id, accountName: candidate.name, tokenReference: row.token_reference, permissions: grantedPermissions, expiresAt: row.expires_at, metadata: { accountType: "ORGANIZATION" } });
    } else {
      const candidates = safeCandidates(connectionMetadata(row.metadata).candidates);
      const candidate = candidates.find((item) => item.id === candidateId);
      if (!candidate) return socialJson({ error: "SOCIAL_ACCOUNT_NOT_FOUND" }, 404);
      await upsertConnection(sql, { profileId, provider, status: "ACTIVE", providerAccountId: candidate.id, accountName: candidate.name, tokenReference: row.token_reference, permissions: [GOOGLE_SCOPE], expiresAt: row.expires_at, metadata: { accountId: candidate.accountId, accountType: candidate.accountType, locationName: candidate.id } });
    }
    return socialJson({ connected: true, provider });
  } catch (reason) {
    console.error("social-selection-failed", { profileId, provider, code: reason instanceof Error ? reason.message : "unknown" });
    return socialJson({ error: "SOCIAL_SELECTION_FAILED" }, 502);
  }
}

/** Outcome of one read-only capability probe: "OK", "HTTP_<status>", "NOT_GRANTED" or "NOT_AVAILABLE". */
export type ProbeOutcome = string;
export type TokenFacts = { expiresAt: string | null; dataAccessExpiresAt: string | null; refreshable: boolean; note: string };
export type SocialVerification =
  | { ok: true; accountLabel: string; permissions: string[] | null; bundle: TokenBundle; checks: Record<string, ProbeOutcome>; token: TokenFacts }
  | { ok: false; code: string; reconnect: boolean };

async function probe(fetcher: typeof fetch, url: URL | string, init?: RequestInit): Promise<ProbeOutcome> {
  try {
    const response = await fetcher(url, init);
    return response.ok ? "OK" : `HTTP_${response.status}`;
  } catch { return "NETWORK_ERROR"; }
}

const epochToIso = (value: unknown) => typeof value === "number" && value > 0 ? new Date(value * 1000).toISOString() : null;

type VerifiableConnection = Pick<StoredConnection, "provider" | "provider_account_id" | "metadata">;

/**
 * Read-only check against the provider API (never publishes). A provider becomes "verified"
 * only after this call succeeds; 401/403 or Meta error 190 mean the user must reconnect.
 */
export async function verifySocialConnection(connection: VerifiableConnection, bundle: TokenBundle, env: SocialEnv, fetcher: typeof fetch = fetch): Promise<SocialVerification> {
  const metadata = connectionMetadata(connection.metadata);
  const reject = (status: number, providerCode?: unknown): SocialVerification => {
    const reconnect = status === 401 || status === 403 || providerCode === 190 || providerCode === 102;
    return { ok: false, code: `${connection.provider}_VERIFY_${reconnect ? "TOKEN_INVALID" : `HTTP_${status}`}`, reconnect };
  };
  try {
    if (connection.provider === "FACEBOOK" || connection.provider === "INSTAGRAM") {
      const id = connection.provider === "FACEBOOK" ? (typeof metadata.pageId === "string" ? metadata.pageId : connection.provider_account_id) : connection.provider_account_id;
      if (!id) return { ok: false, code: `${connection.provider}_ACCOUNT_ID_MISSING`, reconnect: true };
      const url = new URL(`https://graph.facebook.com/${metaVersion(env)}/${encodeURIComponent(id)}`);
      url.searchParams.set("fields", connection.provider === "FACEBOOK" ? "id,name" : "id,username");
      url.searchParams.set("access_token", bundle.accessToken);
      const response = await fetcher(url);
      const body = await response.json().catch(() => ({})) as { id?: string; name?: string; username?: string; error?: { code?: number } };
      if (!response.ok || !body.id) return reject(response.status, body.error?.code);
      const permissions = await metaGrantedPermissions(bundle.accessToken, env, fetcher).catch(() => null);
      const graph = (path: string, params: Record<string, string>) => {
        const probeUrl = new URL(`https://graph.facebook.com/${metaVersion(env)}/${path}`);
        for (const [key, value] of Object.entries(params)) probeUrl.searchParams.set(key, value);
        probeUrl.searchParams.set("access_token", bundle.accessToken);
        return probeUrl;
      };
      const checks: Record<string, ProbeOutcome> = connection.provider === "INSTAGRAM"
        ? {
            posts: await probe(fetcher, graph(`${encodeURIComponent(id)}/media`, { fields: "id,timestamp", limit: "1" })),
            accountMetrics: await probe(fetcher, graph(encodeURIComponent(id), { fields: "followers_count,media_count" })),
            insights: await probe(fetcher, graph(`${encodeURIComponent(id)}/insights`, { metric: "reach", period: "day" })),
          }
        : {
            posts: await probe(fetcher, graph(`${encodeURIComponent(id)}/published_posts`, { fields: "id,created_time", limit: "1" })),
            accountMetrics: await probe(fetcher, graph(encodeURIComponent(id), { fields: "followers_count,fan_count" })),
          };
      let token: TokenFacts = { expiresAt: null, dataAccessExpiresAt: null, refreshable: false, note: "Token di Pagina: nessuna scadenza dichiarata." };
      if (env.META_APP_ID && env.META_APP_SECRET) {
        try {
          const debug = new URL(`https://graph.facebook.com/${metaVersion(env)}/debug_token`);
          debug.searchParams.set("input_token", bundle.accessToken);
          debug.searchParams.set("access_token", `${env.META_APP_ID}|${env.META_APP_SECRET}`);
          const debugResponse = await fetcher(debug);
          const debugBody = await debugResponse.json().catch(() => ({})) as { data?: { is_valid?: boolean; expires_at?: number; data_access_expires_at?: number } };
          if (debugResponse.ok && debugBody.data) {
            checks.tokenDebug = debugBody.data.is_valid === false ? "INVALID" : "OK";
            token = { expiresAt: epochToIso(debugBody.data.expires_at), dataAccessExpiresAt: epochToIso(debugBody.data.data_access_expires_at), refreshable: false, note: debugBody.data.expires_at ? "Il token ha una scadenza: ricollega prima della data indicata." : "Token di Pagina senza scadenza; l'accesso ai dati va rinnovato con un nuovo consenso entro la data indicata." };
          } else checks.tokenDebug = `HTTP_${debugResponse.status}`;
        } catch { checks.tokenDebug = "NETWORK_ERROR"; }
      }
      return { ok: true, accountLabel: body.username ? `@${body.username}` : body.name || body.id, permissions, bundle, checks, token };
    }
    if (connection.provider === "LINKEDIN") {
      const response = await fetcher("https://api.linkedin.com/v2/userinfo", { headers: { authorization: `Bearer ${bundle.accessToken}` } });
      const body = await response.json().catch(() => ({})) as { sub?: string; name?: string };
      if (!response.ok || !body.sub) return reject(response.status);
      return {
        ok: true,
        accountLabel: body.name || "Profilo LinkedIn",
        permissions: null,
        bundle,
        // Member post analytics need a restricted LinkedIn scope; Page posting/metrics need Community Management.
        checks: { posts: "NOT_AVAILABLE", accountMetrics: "NOT_GRANTED" },
        token: { expiresAt: bundle.expiresAt ?? null, dataAccessExpiresAt: null, refreshable: Boolean(bundle.refreshToken), note: bundle.refreshToken ? "Rinnovo automatico con refresh token." : "LinkedIn non rilascia refresh token a questa app: ricollega prima della scadenza." },
      };
    }
    let current = bundle;
    if (!current.expiresAt || new Date(current.expiresAt).getTime() <= Date.now() + 5 * 60_000) {
      if (!current.refreshToken) return { ok: false, code: "GBP_VERIFY_TOKEN_INVALID", reconnect: true };
      // Our own missing OAuth client must never be mistaken for a revoked user grant.
      if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return { ok: false, code: "GBP_VERIFY_CLIENT_NOT_CONFIGURED", reconnect: false };
      const form = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID!, client_secret: env.GOOGLE_CLIENT_SECRET!, refresh_token: current.refreshToken, grant_type: "refresh_token" });
      const refresh = await fetcher("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form });
      const refreshed = await refresh.json().catch(() => ({})) as { access_token?: string; expires_in?: number; error?: string };
      if (!refresh.ok || !refreshed.access_token) return refreshed.error === "invalid_grant" ? { ok: false, code: "GBP_VERIFY_TOKEN_INVALID", reconnect: true } : reject(refresh.status);
      current = { ...current, accessToken: refreshed.access_token, expiresAt: refreshed.expires_in ? new Date(Date.now() + refreshed.expires_in * 1000).toISOString() : current.expiresAt };
    }
    const location = typeof metadata.locationName === "string" ? metadata.locationName : connection.provider_account_id;
    if (!location) return { ok: false, code: "GBP_LOCATION_MISSING", reconnect: true };
    const url = new URL(`https://mybusinessbusinessinformation.googleapis.com/v1/${location.startsWith("locations/") ? location : `locations/${location}`}`);
    url.searchParams.set("readMask", "name,title");
    const response = await fetcher(url, { headers: { authorization: `Bearer ${current.accessToken}` } });
    const body = await response.json().catch(() => ({})) as { name?: string; title?: string };
    if (!response.ok || !body.name) return reject(response.status);
    const auth = { headers: { authorization: `Bearer ${current.accessToken}` } };
    const locationId = (location.startsWith("locations/") ? location : `locations/${location}`).replace(/^locations\//, "");
    const accountName = typeof metadata.accountId === "string" ? metadata.accountId : "";
    const checks: Record<string, ProbeOutcome> = {};
    checks.posts = accountName
      ? await probe(fetcher, `https://mybusiness.googleapis.com/v4/${accountName.startsWith("accounts/") ? accountName : `accounts/${accountName}`}/locations/${encodeURIComponent(locationId)}/localPosts?pageSize=1`, auth)
      : "NOT_AVAILABLE";
    const metrics = gbpPerformanceUrl(locationId, gbpPerformanceRange(new Date(), 8), ["BUSINESS_IMPRESSIONS_MOBILE_MAPS"]);
    checks.accountMetrics = await probe(fetcher, metrics, auth);
    return {
      ok: true,
      accountLabel: body.title || body.name,
      permissions: null,
      bundle: current,
      checks,
      token: { expiresAt: current.expiresAt ?? null, dataAccessExpiresAt: null, refreshable: Boolean(current.refreshToken), note: current.refreshToken ? "Token d'accesso di 1 ora rinnovato automaticamente con il refresh token (in modalità Test di Google il refresh token scade dopo 7 giorni)." : "Nessun refresh token: ricollega." },
    };
  } catch {
    return { ok: false, code: `${connection.provider}_VERIFY_NETWORK_ERROR`, reconnect: false };
  }
}

/** Stored connections can be re-verified with the token key alone (no app secret needed for reads). */
export function socialVerifiable(env: SocialEnv) {
  return Boolean(env.DATABASE_URL && env.SOCIAL_TOKEN_KEY && env.SOCIAL_TOKEN_KEY.length >= 24);
}

async function handleVerify(request: Request, env: SocialEnv) {
  if (request.method !== "POST") return socialJson({ error: "METHOD_NOT_ALLOWED" }, 405);
  const auth = bearer(request);
  if (!auth) return socialJson({ error: "AUTH_REQUIRED" }, 401);
  const body = await readBody(request);
  const profileId = typeof body.profileId === "string" ? body.profileId : "";
  const provider = body.provider;
  if (!profileId || !isProvider(provider)) return socialJson({ error: "PROFILE_AND_PROVIDER_REQUIRED" }, 400);
  if (!await canAccessProfile(profileId, auth)) return socialJson({ error: "PROFILE_NOT_FOUND" }, 404);
  if (!socialVerifiable(env)) return socialJson({ error: "SOCIAL_SECURITY_NOT_CONFIGURED" }, 503);
  const outcome = await verifyStoredConnection(env, profileId, provider);
  return socialJson(outcome.body, outcome.status);
}

/** Shared by the Verifica button and the hourly cron: read-only provider check + state update. */
export async function verifyStoredConnection(env: SocialEnv, profileId: string, provider: SocialProvider): Promise<{ status: number; body: Record<string, unknown> }> {
  const sql = neon(env.DATABASE_URL!);
  const row = await storedConnection(sql, profileId, provider);
  if (!row?.token_reference || row.status !== "ACTIVE") return { status: 409, body: { error: "SOCIAL_NOT_CONNECTED" } };
  let bundle: TokenBundle;
  try { bundle = await decryptTokenBundle(row.token_reference, env.SOCIAL_TOKEN_KEY!); }
  catch {
    // Wrong SOCIAL_TOKEN_KEY (e.g. tokens encrypted by another runtime): never touch the stored row.
    return { status: 409, body: { error: "SOCIAL_TOKEN_KEY_MISMATCH", verified: false } };
  }
  const result = await verifySocialConnection(row, bundle, env);
  const checkedAt = new Date().toISOString();
  if (result.ok === true) {
    const tokenReference = result.bundle.accessToken !== bundle.accessToken ? await encryptTokenBundle(result.bundle, env.SOCIAL_TOKEN_KEY!) : row.token_reference;
    const verification = JSON.stringify({ lastVerification: { ok: true, at: checkedAt, account: result.accountLabel, checks: result.checks, token: result.token } });
    const storedPermissions = Array.isArray(row.permissions) ? row.permissions.filter((item): item is string => typeof item === "string") : [];
    const normalized = provider === "LINKEDIN" ? linkedinGrantedPermissions(storedPermissions.join(" "), []) : null;
    const permissions = result.permissions ? JSON.stringify(result.permissions) : normalized ? JSON.stringify(normalized) : null;
    await sql`update public.social_connections set token_reference=${tokenReference}, expires_at=coalesce(${result.bundle.expiresAt ?? null}::timestamptz, expires_at), permissions=coalesce(${permissions}::jsonb, permissions), metadata=coalesce(metadata,'{}'::jsonb) - 'lastOAuthError' || ${verification}::jsonb, last_validated_at=now(), updated_at=now() where profile_id=${profileId}::uuid and provider=${provider} and status='ACTIVE'`;
    return { status: 200, body: { verified: true, provider, account: result.accountLabel, checks: result.checks, token: result.token } };
  }
  // Explicit property check is required by Vercel's standalone API TypeScript
  // build: a truthy discriminant alone is not a valid failure-branch narrowing
  // under every compiler configuration.
  if (!("code" in result) || !("reconnect" in result)) {
    return { status: 502, body: { verified: false, error: "SOCIAL_VERIFICATION_RESULT_INVALID" } };
  }
  const verification = JSON.stringify({ lastVerification: { ok: false, at: checkedAt, code: result.code } });
  if (result.reconnect) await sql`update public.social_connections set status='RECONNECT_REQUIRED', metadata=coalesce(metadata,'{}'::jsonb) || ${verification}::jsonb, updated_at=now() where profile_id=${profileId}::uuid and provider=${provider} and status='ACTIVE'`;
  else await sql`update public.social_connections set metadata=coalesce(metadata,'{}'::jsonb) || ${verification}::jsonb, updated_at=now() where profile_id=${profileId}::uuid and provider=${provider}`;
  console.error("social-verify-failed", { provider, code: result.code });
  return { status: result.reconnect ? 409 : 502, body: { verified: false, error: result.code, reconnectRequired: result.reconnect } };
}

/**
 * Hourly cron: re-verify ACTIVE connections not checked for 20 hours (read-only provider calls,
 * no publishing, no AI). Keeps "Collegato" truthful without a user pressing Verifica.
 */
export async function revalidateSocialConnections(env: SocialEnv, limit = 12) {
  if (!socialVerifiable(env)) return { checked: 0, verified: 0, failed: 0, skipped: "SOCIAL_SECURITY_NOT_CONFIGURED" };
  const sql = neon(env.DATABASE_URL!);
  const due = await sql`
    select profile_id::text as profile_id, provider from public.social_connections
    where status='ACTIVE' and token_reference is not null and (
      last_validated_at is null or last_validated_at < now() - interval '20 hours'
      or (provider='GBP' and expires_at is not null and expires_at < now() + interval '30 minutes'
          and last_validated_at < now() - interval '30 minutes')
    )
    order by last_validated_at asc nulls first limit ${Math.min(Math.max(limit, 1), 50)}
  ` as unknown as Array<{ profile_id: string; provider: SocialProvider }>;
  let verified = 0; let failed = 0; const codes: string[] = [];
  for (const item of due) {
    const outcome = await verifyStoredConnection(env, item.profile_id, item.provider).catch(() => ({ status: 500, body: { error: "SOCIAL_VERIFY_CRASHED" } }));
    if (outcome.status === 200) verified += 1; else { failed += 1; codes.push(`${item.provider}:${String(outcome.body.error ?? outcome.status)}`); }
  }
  return { checked: due.length, verified, failed, codes };
}

async function handleDisconnect(request: Request, env: SocialEnv) {
  if (request.method !== "POST") return socialJson({ error: "METHOD_NOT_ALLOWED" }, 405);
  const auth = bearer(request);
  if (!auth) return socialJson({ error: "AUTH_REQUIRED" }, 401);
  const body = await readBody(request);
  const profileId = typeof body.profileId === "string" ? body.profileId : "";
  const provider = body.provider;
  if (!profileId || !isProvider(provider)) return socialJson({ error: "PROFILE_AND_PROVIDER_REQUIRED" }, 400);
  if (!await canAccessProfile(profileId, auth)) return socialJson({ error: "PROFILE_NOT_FOUND" }, 404);
  if (!env.DATABASE_URL) return socialJson({ error: "DATABASE_NOT_CONFIGURED" }, 503);
  const sql = neon(env.DATABASE_URL);
  await sql`update public.social_connections set status='NOT_CONNECTED', provider_account_id=null, account_name=null, token_reference=null, permissions='[]'::jsonb, expires_at=null, metadata='{}'::jsonb, last_validated_at=now(), updated_at=now() where profile_id=${profileId}::uuid and provider=${provider}`;
  return socialJson({ disconnected: true, provider });
}

async function refreshGoogleToken(bundle: TokenBundle, env: SocialEnv, force = false): Promise<TokenBundle> {
  if (!force && (!bundle.expiresAt || new Date(bundle.expiresAt).getTime() > Date.now() + 5 * 60_000)) return bundle;
  if (!bundle.refreshToken) throw new Error("GOOGLE_RECONNECT_REQUIRED");
  if (!env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) throw new Error("GBP_VERIFY_CLIENT_NOT_CONFIGURED");
  const form = new URLSearchParams({ client_id: env.GOOGLE_CLIENT_ID!, client_secret: env.GOOGLE_CLIENT_SECRET!, refresh_token: bundle.refreshToken, grant_type: "refresh_token" });
  const response = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form, redirect: "error", signal: AbortSignal.timeout(8_000) });
  const body = await response.json().catch(() => ({})) as { access_token?: string; expires_in?: number; error?: string };
  if (!response.ok || !body.access_token) throw new Error(body.error === "invalid_grant" ? "GOOGLE_RECONNECT_REQUIRED" : `GOOGLE_REFRESH_${response.status}`);
  return { ...bundle, accessToken: body.access_token, expiresAt: body.expires_in ? new Date(Date.now() + body.expires_in * 1000).toISOString() : bundle.expiresAt };
}

async function handleGbpPerformance(request: Request, env: SocialEnv) {
  if (request.method !== "GET") return socialJson({ error: "METHOD_NOT_ALLOWED" }, 405);
  const auth = bearer(request);
  if (!auth) return socialJson({ error: "AUTH_REQUIRED" }, 401);
  const profileId = new URL(request.url).searchParams.get("profileId") ?? "";
  if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(profileId)) return socialJson({ error: "PROFILE_REQUIRED" }, 400);
  if (!await canAccessProfile(profileId, auth)) return socialJson({ error: "PROFILE_NOT_FOUND" }, 404);
  if (!socialVerifiable(env)) return socialJson({ error: "SOCIAL_SECURITY_NOT_CONFIGURED" }, 503);

  const connection = await storedConnection(neon(env.DATABASE_URL!), profileId, "GBP");
  if (!connection?.token_reference || connection.status !== "ACTIVE") return socialJson({ error: "SOCIAL_NOT_CONNECTED" }, 409);

  let bundle: TokenBundle;
  try { bundle = await decryptTokenBundle(connection.token_reference, env.SOCIAL_TOKEN_KEY!); }
  catch { return socialJson({ error: "SOCIAL_TOKEN_KEY_MISMATCH" }, 409); }

  try {
    const metadata = connectionMetadata(connection.metadata);
    const location = typeof metadata.locationName === "string" ? metadata.locationName : connection.provider_account_id ?? "";
    const range = gbpPerformanceRange();
    const url = gbpPerformanceUrl(location, range);
    const getMetrics = (token: TokenBundle) => fetch(url, {
      headers: { authorization: `Bearer ${token.accessToken}` },
      redirect: "error",
      signal: AbortSignal.timeout(8_000),
    });
    const current = await refreshGoogleToken(bundle, env);
    let response = await getMetrics(current);
    if (response.status === 401 && current.accessToken === bundle.accessToken && bundle.refreshToken) {
      response = await getMetrics(await refreshGoogleToken(bundle, env, true));
    }
    if (!response.ok) {
      const code = googlePublicError(response.status, await response.json().catch(() => null));
      const status = response.status === 401 ? 409 : response.status === 403 || response.status === 429 ? response.status : 502;
      return socialJson({ error: code }, status);
    }
    return socialJson(summarizeGbpPerformance(await response.json(), range));
  } catch (reason) {
    const code = reason instanceof Error ? reason.message : "";
    if (code === "GOOGLE_RECONNECT_REQUIRED" || code === "GBP_LOCATION_MISSING") return socialJson({ error: code }, 409);
    if (code === "GBP_VERIFY_CLIENT_NOT_CONFIGURED") return socialJson({ error: code }, 503);
    return socialJson({ error: "GBP_PERFORMANCE_UNAVAILABLE" }, 502);
  }
}

function composeCaption(variant: VariantRecord) {
  const tags = Array.isArray(variant.hashtags) ? variant.hashtags.filter((item): item is string => typeof item === "string").map((item) => item.startsWith("#") ? item : `#${item.replace(/^#+/, "")}`) : [];
  return [variant.hook, variant.caption, variant.cta, tags.length ? tags.join(" ") : null].filter((part): part is string => Boolean(part?.trim())).join("\n\n").trim();
}

function dataUrlBytes(value: string) {
  const match = /^data:([^;,]+);base64,(.+)$/s.exec(value);
  if (!match) throw new Error("ASSET_DATA_URL_INVALID");
  const binary = atob(match[2]);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return { mimeType: match[1], bytes };
}

async function assetBytes(storageUrl: string, fallbackMime = "image/png") {
  if (storageUrl.startsWith("data:")) return dataUrlBytes(storageUrl);
  const response = await fetch(storageUrl);
  if (!response.ok) throw new Error(`ASSET_FETCH_${response.status}`);
  return { mimeType: response.headers.get("content-type") || fallbackMime, bytes: new Uint8Array(await response.arrayBuffer()) };
}

function bytesBody(bytes: Uint8Array) {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function mediaSignature(profileId: string, assetId: string, exp: number, secret: string, format = "") {
  return hmac(`media:${profileId}:${assetId}:${exp}${format ? `:${format}` : ""}`, secret);
}

async function publicMediaUrl(profileId: string, assetId: string, env: SocialEnv, jpeg = false) {
  const root = baseUrl(env);
  if (!root) throw new Error("APP_BASE_URL_NOT_CONFIGURED");
  const exp = Date.now() + 20 * 60_000;
  const sig = await mediaSignature(profileId, assetId, exp, env.SOCIAL_TOKEN_KEY!, jpeg ? "jpeg" : "");
  return `${root}/api/social/media/${encodeURIComponent(assetId)}?profile=${encodeURIComponent(profileId)}&exp=${exp}&sig=${encodeURIComponent(sig)}${jpeg ? "&fmt=jpeg" : ""}`;
}

async function handleMedia(request: Request, env: SocialEnv, assetId: string) {
  if (!env.DATABASE_URL || !env.SOCIAL_TOKEN_KEY) return socialJson({ error: "SOCIAL_SECURITY_NOT_CONFIGURED" }, 503);
  const url = new URL(request.url);
  const profileId = url.searchParams.get("profile") || "";
  const exp = Number(url.searchParams.get("exp"));
  const sig = url.searchParams.get("sig") || "";
  const requestedFormat = url.searchParams.get("fmt") || "";
  if (requestedFormat && requestedFormat !== "jpeg") return socialJson({ error: "MEDIA_FORMAT_INVALID" }, 403);
  if (!/^[0-9a-f-]{36}$/i.test(profileId) || !Number.isFinite(exp) || exp < Date.now() || sig !== await mediaSignature(profileId, assetId, exp, env.SOCIAL_TOKEN_KEY, requestedFormat)) return socialJson({ error: "MEDIA_LINK_INVALID" }, 403);
  const sql = neon(env.DATABASE_URL);
  const rows = await sql`select storage_url, mime_type from public.assets where id=${assetId}::uuid and profile_id=${profileId}::uuid limit 1` as unknown as Array<{ storage_url: string; mime_type: string | null }>;
  const asset = rows[0];
  if (!asset?.storage_url) return socialJson({ error: "ASSET_NOT_FOUND" }, 404);
  try {
    const data = await assetBytes(asset.storage_url, asset.mime_type || "image/png");
    const output = requestedFormat === "jpeg" ? await toInstagramJpeg(data.bytes, data.mimeType) : data.bytes;
    const outputMime = requestedFormat === "jpeg" ? "image/jpeg" : data.mimeType;
    return new Response(bytesBody(output), { status: 200, headers: { "content-type": outputMime, "cache-control": "public, max-age=600" } });
  } catch (reason) {
    console.error("social-asset-read-failed", { code: reason instanceof Error ? reason.message : "unknown" });
    return socialJson({ error: "ASSET_READ_FAILED" }, 502);
  }
}

export function instagramContainerDecision(status: unknown) {
  const normalized = typeof status === "string" ? status.toUpperCase() : "";
  if (normalized === "FINISHED") return "READY" as const;
  if (normalized === "ERROR" || normalized === "EXPIRED") return "TERMINAL" as const;
  return "PENDING" as const;
}

async function waitForInstagramContainer(containerId: string, accessToken: string, env: SocialEnv) {
  const attempts = 15;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const statusUrl = new URL(`https://graph.facebook.com/${metaVersion(env)}/${encodeURIComponent(containerId)}`);
    statusUrl.searchParams.set("fields", "status_code");
    statusUrl.searchParams.set("access_token", accessToken);
    const response = await providerRequest(statusUrl, { method: "GET" }, { provider: "INSTAGRAM", stage: "MEDIA_STATUS" });
    const body = await providerJson<{ status_code?: string }>(response, "INSTAGRAM", "MEDIA_STATUS", false);
    const decision = instagramContainerDecision(body.status_code);
    if (decision === "READY") return;
    if (decision === "TERMINAL") {
      throw publishError("INSTAGRAM_MEDIA_PROCESSING_FAILED", { customerMessage: "Instagram non ha potuto elaborare il contenuto multimediale." });
    }
    if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  throw publishError("INSTAGRAM_MEDIA_PROCESSING_DELAYED", { retryable: true, customerMessage: "Instagram sta ancora elaborando il contenuto. Il sistema riproverà automaticamente." });
}


type InstagramCarouselSlideRow = InstagramPublishImage & { alt_text: string | null };

async function publishInstagramCarousel(sql: Sql, variant: VariantRecord, connection: StoredConnection, bundle: TokenBundle, env: SocialEnv, beforeVisibleWrite?: PublishBoundary): Promise<PublishResult> {
  // No remote container is created until all slide and content gates have passed.
  const slides = await sql`
    select s.position, s.asset_id::text, s.qa_status, s.alt_text,
           a.mime_type, a.width, a.height,
           a.quality_status as asset_quality_status, a.identity_status as asset_identity_status
    from public.content_carousel_slides s
    left join public.assets a on a.id=s.asset_id and a.profile_id=s.profile_id
    where s.profile_id=${variant.profile_id}::uuid and s.content_id=${variant.content_id}::uuid and s.variant_id=${variant.id}::uuid
    order by s.position
  ` as unknown as InstagramCarouselSlideRow[];
  const assetIds = validateInstagramCarousel(slides);
  const caption = composeCaption(variant);
  assertInstagramCaption(caption);
  const base = `https://graph.facebook.com/${metaVersion(env)}/${connection.provider_account_id}`;
  const children: string[] = [];
  for (const [index, assetId] of assetIds.entries()) {
    const url = await publicMediaUrl(variant.profile_id, assetId, env, true);
    const response = await providerRequest(`${base}/media`, {
      method: "POST", body: instagramCarouselChildForm(url, bundle.accessToken, slides[index]?.alt_text),
    }, { provider: "INSTAGRAM", stage: "CAROUSEL_CHILD_CREATE" });
    const body = await providerJson<{id?:string}>(response, "INSTAGRAM", "CAROUSEL_CHILD_CREATE", false);
    if (!body.id || !/^[0-9]+$/.test(body.id)) throw classifyProviderFailure("INSTAGRAM", "CAROUSEL_CHILD_CREATE", null, false);
    await waitForInstagramContainer(body.id, bundle.accessToken, env);
    children.push(body.id);
  }
  const response = await providerRequest(`${base}/media`, {
    method: "POST", body: instagramCarouselParentForm(children, caption, bundle.accessToken),
  }, { provider: "INSTAGRAM", stage: "CAROUSEL_PARENT_CREATE" });
  const parent = await providerJson<{id?:string}>(response, "INSTAGRAM", "CAROUSEL_PARENT_CREATE", false);
  if (!parent.id || !/^[0-9]+$/.test(parent.id)) throw classifyProviderFailure("INSTAGRAM", "CAROUSEL_PARENT_CREATE", null, false);
  await waitForInstagramContainer(parent.id, bundle.accessToken, env);
  // A single externally visible write; uncertain outcomes require human reconciliation.
  const published = await providerRequest(`${base}/media_publish`, {
    method: "POST",
    body: new URLSearchParams({ creation_id: parent.id, access_token: bundle.accessToken }),
  }, { provider: "INSTAGRAM", stage: "CAROUSEL_PUBLISH", visibleWrite: true, beforeVisibleWrite });
  const result = await providerJson<{id?:string}>(published, "INSTAGRAM", "CAROUSEL_PUBLISH", true);
  if (!result.id) throw classifyProviderFailure("INSTAGRAM", "CAROUSEL_PUBLISH", null, true);
  return { externalId: result.id, metadata: { containerId: parent.id, childContainerIds: children } };
}


/** Official Meta Reels endpoints; publication remains guarded by the existing QA fingerprint and job lease. */
export function validatedReelVideoUrl(variant: Pick<VariantRecord,
  "video_asset_id" | "video_storage_url" | "video_mime_type" | "video_quality_status" |
  "video_identity_status" | "video_width" | "video_height">) {
  if (!variant.video_asset_id || variant.video_quality_status !== "PASS" ||
      !["NOT_REQUIRED", "PASS"].includes(variant.video_identity_status || "") ||
      variant.video_mime_type !== "video/mp4" ||
      variant.video_width !== 1080 || variant.video_height !== 1920) throw new Error("REEL_MEDIA_NOT_VERIFIED");
  let url: URL;
  try { url = new URL(variant.video_storage_url || ""); }
  catch { throw new Error("REEL_MEDIA_URL_INVALID"); }
  if (url.protocol !== "https:" || !/^[a-z0-9]+\.public\.blob\.vercel-storage\.com$/i.test(url.hostname) ||
      url.username || url.password || url.port || !url.pathname.toLowerCase().endsWith(".mp4")) {
    throw new Error("REEL_MEDIA_URL_UNTRUSTED");
  }
  return url.toString();
}

export async function publishInstagramReel(
  variant: VariantRecord, connection: StoredConnection, bundle: TokenBundle, env: SocialEnv,
  beforeVisibleWrite?: PublishBoundary,
): Promise<PublishResult> {
  const videoUrl = validatedReelVideoUrl(variant);
  const caption = composeCaption(variant);
  assertInstagramCaption(caption);
  const base = "https://graph.facebook.com/" + metaVersion(env) + "/" + connection.provider_account_id;
  const create = await providerRequest(base + "/media", {
    method: "POST",
    body: new URLSearchParams({ media_type: "REELS", video_url: videoUrl, caption,
      share_to_feed: "false", access_token: bundle.accessToken }),
  }, { provider: "INSTAGRAM", stage: "REEL_CREATE" });
  const container = await providerJson<{id?: string}>(create, "INSTAGRAM", "REEL_CREATE", false);
  if (!container.id || !/^[0-9]+$/.test(container.id)) throw new Error("INSTAGRAM_REEL_CONTAINER_INVALID");
  await waitForInstagramContainer(container.id, bundle.accessToken, env);
  // A media-not-ready response is safe to retry on the SAME container.
  // Uncertain outcomes are never retried: prevent duplicates.
  if (beforeVisibleWrite) await beforeVisibleWrite();
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const response = await providerRequest(base + "/media_publish", {
        method: "POST",
        body: new URLSearchParams({ creation_id: container.id, access_token: bundle.accessToken }),
      }, { provider: "INSTAGRAM", stage: "REEL_PUBLISH", visibleWrite: true });
      const body = await providerJson<{id?: string}>(response, "INSTAGRAM", "REEL_PUBLISH", true);
      if (!body.id) throw publishError("PROVIDER_OUTCOME_UNKNOWN", { outcomeUnknown: true });
      return { externalId: body.id, metadata: { containerId: container.id, format: "REEL" } };
    } catch (reason) {
      if (!(reason instanceof SocialPublishError) || reason.code !== "INSTAGRAM_MEDIA_NOT_READY" || attempt === 2) throw reason;
      await new Promise((resolve) => setTimeout(resolve, 5_000));
    }
  }
  throw new Error("INSTAGRAM_REEL_PUBLISH_UNREACHABLE");
}

export async function publishFacebookReel(
  variant: VariantRecord, connection: StoredConnection, bundle: TokenBundle, env: SocialEnv,
  beforeVisibleWrite?: PublishBoundary,
): Promise<PublishResult> {
  const videoUrl = validatedReelVideoUrl(variant);
  const pageId = connection.provider_account_id;
  if (!pageId) throw new Error("FACEBOOK_PAGE_MISSING");
  const base = "https://graph.facebook.com/" + metaVersion(env) + "/" + encodeURIComponent(pageId) + "/video_reels";
  const create = await providerRequest(base, {
    method: "POST", body: new URLSearchParams({ upload_phase: "start", access_token: bundle.accessToken }),
  }, { provider: "FACEBOOK", stage: "REEL_START" });
  const session = await providerJson<{video_id?: string; upload_url?: string}>(create, "FACEBOOK", "REEL_START", false);
  if (!session.video_id || !/^[0-9]+$/.test(session.video_id) || !session.upload_url) throw new Error("FACEBOOK_REEL_SESSION_INVALID");
  let upload: URL;
  try { upload = new URL(session.upload_url); }
  catch { throw new Error("FACEBOOK_REEL_UPLOAD_URL_INVALID"); }
  if (upload.protocol !== "https:" || upload.hostname !== "rupload.facebook.com" ||
      !upload.pathname.startsWith("/video-upload/") || upload.username || upload.password || upload.port) {
    throw new Error("FACEBOOK_REEL_UPLOAD_URL_UNTRUSTED");
  }
  const uploaded = await providerRequest(upload, {
    method: "POST", headers: { Authorization: "OAuth " + bundle.accessToken, file_url: videoUrl },
  }, { provider: "FACEBOOK", stage: "REEL_UPLOAD", timeoutMs: 60_000 });
  const uploadBody = await providerJson<{success?: boolean}>(uploaded, "FACEBOOK", "REEL_UPLOAD", false);
  if (uploadBody.success !== true) throw new Error("FACEBOOK_REEL_UPLOAD_FAILED");
  const response = await providerRequest(base, {
    method: "POST", body: new URLSearchParams({
      upload_phase: "finish", video_id: session.video_id, video_state: "PUBLISHED",
      description: composeCaption(variant).slice(0, 2200), title: (variant.hook || "Reel").slice(0, 200),
      access_token: bundle.accessToken,
    }),
  }, { provider: "FACEBOOK", stage: "REEL_FINISH", visibleWrite: true, beforeVisibleWrite });
  const body = await providerJson<{success?: boolean; post_id?: string}>(response, "FACEBOOK", "REEL_FINISH", true);
  if (body.success !== true) throw publishError("PROVIDER_OUTCOME_UNKNOWN", { outcomeUnknown: true });
  return { externalId: body.post_id || session.video_id, metadata: { videoId: session.video_id, format: "REEL" } };
}

async function publishInstagram(sql: Sql, variant: VariantRecord, connection: StoredConnection, bundle: TokenBundle, env: SocialEnv, beforeVisibleWrite?: PublishBoundary): Promise<PublishResult> {
  if (variant.format === "REEL") return publishInstagramReel(variant, connection, bundle, env, beforeVisibleWrite);
  if (variant.format === "CAROUSEL") return publishInstagramCarousel(sql, variant, connection, bundle, env, beforeVisibleWrite);
  if (!variant.image_asset_id) throw new Error("INSTAGRAM_REQUIRES_MEDIA");
  if (variant.format !== "POST" && variant.format !== "STORY") throw new Error("FORMAT_NOT_SUPPORTED");
  const issue = validateInstagramPublishImage({
    position: 1, asset_id: variant.image_asset_id,
    mime_type: variant.mime_type, width: variant.asset_width, height: variant.asset_height,
    qa_status: variant.qa_status, asset_quality_status: variant.asset_quality_status,
    asset_identity_status: variant.asset_identity_status,
  }, variant.format);
  if (issue) throw new Error(issue);
  const caption = composeCaption(variant);
  if (variant.format === "POST") assertInstagramCaption(caption);
  const mediaUrl = await publicMediaUrl(variant.profile_id, variant.image_asset_id, env, true);
  const form = new URLSearchParams({ image_url: mediaUrl, access_token: bundle.accessToken });
  if (variant.format === "POST") {
    form.set("caption", caption);
    if (variant.alt_text?.trim()) form.set("alt_text", variant.alt_text.trim().slice(0,100));
  }
  if (variant.format === "STORY") form.set("media_type", "STORIES");
  const create = await providerRequest(`https://graph.facebook.com/${metaVersion(env)}/${connection.provider_account_id}/media`, { method: "POST", body: form }, { provider: "INSTAGRAM", stage: "MEDIA_CREATE" });
  const createBody = await providerJson<{ id?: string }>(create, "INSTAGRAM", "MEDIA_CREATE", false);
  if (!createBody.id) throw classifyProviderFailure("INSTAGRAM", "MEDIA_CREATE", null, false);
  await waitForInstagramContainer(createBody.id, bundle.accessToken, env);
  const publish = await providerRequest(`https://graph.facebook.com/${metaVersion(env)}/${connection.provider_account_id}/media_publish`, { method: "POST", body: new URLSearchParams({ creation_id: createBody.id, access_token: bundle.accessToken }) }, { provider: "INSTAGRAM", stage: "PUBLISH", visibleWrite: true, beforeVisibleWrite });
  const publishBody = await providerJson<{ id?: string }>(publish, "INSTAGRAM", "PUBLISH", true);
  if (!publishBody.id) throw classifyProviderFailure("INSTAGRAM", "PUBLISH", null, true);
  return { externalId: publishBody.id, metadata: { containerId: createBody.id } };
}

async function publishFacebook(variant: VariantRecord, connection: StoredConnection, bundle: TokenBundle, env: SocialEnv, beforeVisibleWrite?: PublishBoundary): Promise<PublishResult> {
  if (variant.format === "REEL") return publishFacebookReel(variant, connection, bundle, env, beforeVisibleWrite);
  if (variant.format !== "POST") throw new Error("FACEBOOK_FORMAT_REQUIRES_ADDITIONAL_MEDIA_ASSETS");
  const pageId = connection.provider_account_id;
  if (!pageId) throw new Error("FACEBOOK_PAGE_MISSING");
  const caption = composeCaption(variant);
  const endpoint = variant.image_asset_id ? "photos" : "feed";
  const form = new URLSearchParams({ access_token: bundle.accessToken });
  if (variant.image_asset_id) {
    form.set("url", await publicMediaUrl(variant.profile_id, variant.image_asset_id, env));
    form.set("caption", caption);
  } else form.set("message", caption);
  const response = await providerRequest(`https://graph.facebook.com/${metaVersion(env)}/${pageId}/${endpoint}`, { method: "POST", body: form }, { provider: "FACEBOOK", stage: "PUBLISH", visibleWrite: true, beforeVisibleWrite });
  const body = await providerJson<{ id?: string; post_id?: string }>(response, "FACEBOOK", "PUBLISH", true);
  const externalId = body.post_id || body.id;
  if (!externalId) throw classifyProviderFailure("FACEBOOK", "PUBLISH", null, true);
  return { externalId };
}

async function publishLinkedIn(variant: VariantRecord, connection: StoredConnection, bundle: TokenBundle, env: SocialEnv, beforeVisibleWrite?: PublishBoundary): Promise<PublishResult> {
  if (variant.format !== "POST") throw new Error("LINKEDIN_FORMAT_NOT_SUPPORTED");
  if (connection.expires_at && new Date(connection.expires_at).getTime() <= Date.now()) throw new Error("LINKEDIN_RECONNECT_REQUIRED");
  const accountType = connectionMetadata(connection.metadata).accountType === "ORGANIZATION" ? "organization" : "person";
  const author = `urn:li:${accountType}:${connection.provider_account_id}`;
  const headers = { authorization: `Bearer ${bundle.accessToken}`, "Linkedin-Version": linkedinVersion(env), "X-Restli-Protocol-Version": "2.0.0", "content-type": "application/json" };
  let content: Record<string, unknown> | undefined;
  if (variant.image_asset_id && variant.storage_url) {
    const initialize = await providerRequest("https://api.linkedin.com/rest/images?action=initializeUpload", { method: "POST", headers, body: JSON.stringify({ initializeUploadRequest: { owner: author } }) }, { provider: "LINKEDIN", stage: "IMAGE_INIT" });
    const initBody = await providerJson<{ value?: { uploadUrl?: string; image?: string } }>(initialize, "LINKEDIN", "IMAGE_INIT", false);
    if (!initBody.value?.uploadUrl || !initBody.value.image) throw classifyProviderFailure("LINKEDIN", "IMAGE_INIT", null, false);
    const media = await assetBytes(variant.storage_url, variant.mime_type || "image/png");
    await providerRequest(initBody.value.uploadUrl, { method: "PUT", headers: { "content-type": media.mimeType }, body: bytesBody(media.bytes) }, { provider: "LINKEDIN", stage: "IMAGE_UPLOAD" });
    content = { media: { id: initBody.value.image, altText: variant.alt_text || "" } };
  }
  const postBody: Record<string, unknown> = {
    author,
    commentary: composeCaption(variant),
    visibility: "PUBLIC",
    distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] },
    lifecycleState: "PUBLISHED",
    isReshareDisabledByAuthor: false,
  };
  if (content) postBody.content = content;
  const response = await providerRequest("https://api.linkedin.com/rest/posts", { method: "POST", headers, body: JSON.stringify(postBody) }, { provider: "LINKEDIN", stage: "PUBLISH", visibleWrite: true, beforeVisibleWrite });
  const externalId = response.headers.get("x-restli-id");
  if (!response.ok || !externalId) {
    throw classifyProviderFailure("LINKEDIN", "PUBLISH", null, true);
  }
  return { externalId };
}

async function publishGoogle(variant: VariantRecord, connection: StoredConnection, bundle: TokenBundle, env: SocialEnv, sql: Sql, beforeVisibleWrite?: PublishBoundary): Promise<PublishResult> {
  if (variant.format !== "POST") throw new Error("GBP_ONLY_SUPPORTS_LOCAL_POSTS");
  const refreshed = await refreshGoogleToken(bundle, env);
  if (refreshed.accessToken !== bundle.accessToken) {
    const encrypted = await encryptTokenBundle(refreshed, env.SOCIAL_TOKEN_KEY!);
    await sql`update public.social_connections set token_reference=${encrypted}, expires_at=${refreshed.expiresAt ?? null}::timestamptz, last_validated_at=now(), updated_at=now() where profile_id=${variant.profile_id}::uuid and provider='GBP'`;
  }
  const metadata = connectionMetadata(connection.metadata);
  const accountId = typeof metadata.accountId === "string" ? metadata.accountId.replace(/^accounts\//, "") : "";
  const locationName = typeof metadata.locationName === "string" ? metadata.locationName : connection.provider_account_id || "";
  const locationId = locationName.replace(/^locations\//, "");
  if (!accountId || !locationId) throw new Error("GBP_LOCATION_MISSING");
  const payload: Record<string, unknown> = { languageCode: "it-IT", summary: composeCaption(variant).slice(0, 1500), topicType: "STANDARD" };
  if (variant.image_asset_id) payload.media = [{ mediaFormat: "PHOTO", sourceUrl: await publicMediaUrl(variant.profile_id, variant.image_asset_id, env) }];
  const response = await providerRequest(`https://mybusiness.googleapis.com/v4/accounts/${encodeURIComponent(accountId)}/locations/${encodeURIComponent(locationId)}/localPosts`, { method: "POST", headers: { authorization: `Bearer ${refreshed.accessToken}`, "content-type": "application/json" }, body: JSON.stringify(payload) }, { provider: "GBP", stage: "PUBLISH", visibleWrite: true, beforeVisibleWrite });
  const body = await providerJson<{ name?: string }>(response, "GBP", "PUBLISH", true);
  if (!body.name) throw classifyProviderFailure("GBP", "PUBLISH", null, true);
  return { externalId: body.name };
}

async function loadVariant(sql: Sql, variantId: string, profileId: string): Promise<VariantRecord | null> {
  const rows = await sql`
    select v.id, v.content_id, v.profile_id, v.provider, v.format, v.caption, v.hook, v.cta, v.hashtags, v.alt_text, v.image_asset_id, v.video_asset_id,
           v.approval_status, v.workflow_status, v.qa_status, v.qa_fingerprint, v.approved_fingerprint, v.approved_by, v.approved_at, v.eligible,
           a.storage_url, a.mime_type, a.width as asset_width, a.height as asset_height,
           a.quality_status as asset_quality_status, a.identity_status as asset_identity_status,
           va.storage_url as video_storage_url, va.mime_type as video_mime_type,
           va.width as video_width, va.height as video_height,
           va.quality_status as video_quality_status, va.identity_status as video_identity_status
    from public.content_variants v
    left join public.assets a on a.id = v.image_asset_id and a.profile_id = v.profile_id
    left join public.assets va on va.id = v.video_asset_id and va.profile_id = v.profile_id and va.kind = 'VIDEO'
    where v.id=${variantId}::uuid and v.profile_id=${profileId}::uuid
    limit 1
  ` as unknown as VariantRecord[];
  return rows[0] ?? null;
}

export function variantReadyForPublishing(variant: Pick<VariantRecord,"approval_status"|"workflow_status"|"qa_status"|"qa_fingerprint"|"approved_fingerprint"|"approved_by"|"approved_at"|"eligible">) {
  return variant.eligible === true
    && variant.approval_status === "APPROVED"
    && variant.workflow_status === "APPROVED"
    && variant.qa_status === "PASS"
    && Boolean(variant.qa_fingerprint)
    && variant.approved_fingerprint === variant.qa_fingerprint
    && Boolean(variant.approved_by?.trim())
    && Boolean(variant.approved_at);
}

async function publishVariant(sql: Sql, variant: VariantRecord, env: SocialEnv, beforeVisibleWrite?: PublishBoundary): Promise<PublishResult> {
  assertSocialPublishingAllowed(env);
  if (!variantReadyForPublishing(variant)) throw new Error("CONTENT_NOT_APPROVED");
  const connection = await storedConnection(sql, variant.profile_id, variant.provider);
  if (!connection || connection.status !== "ACTIVE" || !connection.token_reference || !connection.provider_account_id) throw new Error("SOCIAL_NOT_CONNECTED");
  const bundle = await decryptTokenBundle(connection.token_reference, env.SOCIAL_TOKEN_KEY!);
  if (variant.provider === "INSTAGRAM") return publishInstagram(sql, variant, connection, bundle, env, beforeVisibleWrite);
  if (variant.provider === "FACEBOOK") return publishFacebook(variant, connection, bundle, env, beforeVisibleWrite);
  if (variant.provider === "LINKEDIN") return publishLinkedIn(variant, connection, bundle, env, beforeVisibleWrite);
  return publishGoogle(variant, connection, bundle, env, sql, beforeVisibleWrite);
}

export async function handleSocialApi(request: Request, env: SocialEnv): Promise<Response | null> {
  const path = new URL(request.url).pathname;
  if (path === "/api/social/status") return handleStatus(request, env);
  if (path === "/api/social/gbp-performance") return handleGbpPerformance(request, env);
  if (path === "/api/social/connect") return handleConnect(request, env);
  if (path === "/api/social/select") return handleSelect(request, env);
  if (path === "/api/social/disconnect") return handleDisconnect(request, env);
  if (path === "/api/social/verify") return handleVerify(request, env);
  if (path === "/api/social/publish-now") return socialJson({ error: "PUBLISH_VIA_CALENDAR_REQUIRED" }, 410);
  const callback = /^\/api\/social\/callback\/([a-z]+)$/.exec(path);
  if (callback) return handleCallback(request, env, callback[1]);
  const media = /^\/api\/social\/media\/([0-9a-f-]{36})$/i.exec(path);
  if (media) return handleMedia(request, env, media[1]);
  return null;
}

function providerPublishCapability(provider: SocialProvider): CapabilityKey {
  return `social.${provider.toLowerCase()}.publish` as CapabilityKey;
}

async function failClaim(sql: Sql, job: JobRecord, error: SocialPublishError, usageEventId: string | null) {
  const retryAfter = retryDelaySeconds(job.id, job.attempt_count);
  const rows = await sql`
    select public.fail_publication_job(
      ${job.id}::uuid, ${job.claim_token}::uuid, ${error.code}, ${error.customerMessage},
      ${error.retryable}, ${error.outcomeUnknown}, ${retryAfter}, ${usageEventId}::uuid
    ) result
  ` as unknown as Array<{ result: "RETRY_SCHEDULED" | "BLOCKED_APPROVAL" | "OUTCOME_UNKNOWN" | "FAILED" | "STALE_CLAIM" }>;
  return rows[0]?.result ?? "STALE_CLAIM";
}

async function completeDemoPublication(sql: Sql, job: JobRecord) {
  const modes = await sql`
    select public.is_demo_persistent_profile(${job.profile_id}::uuid) as demo
  ` as unknown as Array<{ demo: boolean }>;
  if (modes[0]?.demo !== true) return null;
  const completed = await sql`
    select public.complete_demo_publication_job(${job.id}::uuid,${job.claim_token}::uuid) completed
  ` as unknown as Array<{ completed: boolean }>;
  return { published: completed[0]?.completed === true, demo: true, externalRequest: false, retryScheduled: false, reviewRequired: false };
}

async function processJob(sql: Sql, job: JobRecord, env: SocialEnv) {
  let usageEventId: string | null = null;
  try {
    const demoResult = await completeDemoPublication(sql, job);
    if (demoResult) return demoResult;
    assertSocialPublishingAllowed(env);
    assertProviderWriteAllowed(job.provider);
    if (job.profile_id !== env.SOCIAL_PILOT_PROFILE_ID) throw terminalPublishError("PILOT_PROFILE_NOT_ALLOWED");
    // Never turn an approval of an old draft into a surprise post weeks later.
    if (!publicationDateIsFresh(job.scheduled_at)) throw terminalPublishError("PUBLICATION_SCHEDULE_TOO_OLD");
    const meter = new EntitlementUsageService(env.DATABASE_URL!);
    const scheduled = await meter.canUseCapability(job.profile_id, "social.publish.scheduled");
    if (!scheduled.allowed) throw terminalPublishError("CAPABILITY_SCHEDULED_DISABLED");
    const capabilityKey = providerPublishCapability(job.provider);
    const reservation = await meter.reserveUsage({
      profileId: job.profile_id,
      capabilityKey,
      quantity: 1,
      idempotencyKey: `publication:v1:${job.id}`,
      source: "SCHEDULED_PUBLICATION",
      referenceId: job.id,
      metadata: { logical_unit: 1, execution_state: "JOB_CLAIMED", job_id: job.id, provider: job.provider },
    });
    if (!reservation.allowed || !reservation.result?.event_id) throw terminalPublishError(reservation.reason || "CAPABILITY_PROVIDER_DISABLED");
    usageEventId = reservation.result.event_id;
    if (reservation.result.duplicate) {
      const event = await meter.getUsageEvent(usageEventId);
      if (!event || event.state !== "RESERVED") throw terminalPublishError("PUBLICATION_METERING_INVALID");
    }
    const attached = await sql`
      select public.attach_publication_usage_event(${job.id}::uuid,${job.claim_token}::uuid,${usageEventId}::uuid) attached
    ` as unknown as Array<{ attached: boolean }>;
    if (attached[0]?.attached !== true) {
      await meter.releaseUsage(usageEventId).catch(() => undefined);
      return { skipped: true };
    }

    const variant = await loadVariant(sql, job.variant_id, job.profile_id);
    if (!variant) throw terminalPublishError("CONTENT_VARIANT_NOT_FOUND");
    const beforeVisibleWrite = async () => {
      const rows = await sql`select public.mark_publication_request_started(${job.id}::uuid,${job.claim_token}::uuid) started` as unknown as Array<{ started: boolean }>;
      if (rows[0]?.started !== true) {
        const current = await loadVariant(sql, job.variant_id, job.profile_id);
        if (!current || !variantReadyForPublishing(current)) throw terminalPublishError("CONTENT_NOT_APPROVED");
        throw publishError("STALE_PUBLICATION_CLAIM", { outcomeUnknown: false, customerMessage: "La pubblicazione è stata presa in carico da un altro processo." });
      }
    };
    const result = await publishVariant(sql, variant, env, beforeVisibleWrite);
    const completed = await sql`
      select public.complete_publication_job(
        ${job.id}::uuid,${job.claim_token}::uuid,${result.externalId},${JSON.stringify(result.metadata ?? {})}::jsonb,${usageEventId}::uuid
      ) completed
    ` as unknown as Array<{ completed: boolean }>;
    if (completed[0]?.completed !== true) return { published: false, reviewRequired: true, error: "PROVIDER_OUTCOME_UNKNOWN" };
    return { published: true, externalId: result.externalId };
  } catch (reason) {
    const error = reason instanceof SocialPublishError
      ? reason
      : terminalPublishError(reason instanceof Error ? reason.message : "SOCIAL_PUBLISH_FAILED");
    if (error.code === "STALE_PUBLICATION_CLAIM") return { skipped: true };
    const outcome = await failClaim(sql, job, error, usageEventId);
    return { published: false, reviewRequired: outcome === "OUTCOME_UNKNOWN", retryScheduled: outcome === "RETRY_SCHEDULED", error: error.code };
  }
}

/** A scheduled post is obsolete after 24h, even if it was approved later. */
export function publicationDateIsFresh(scheduledAt: string, now = Date.now()) {
  const scheduled = Date.parse(scheduledAt);
  return Number.isFinite(scheduled) && scheduled <= now + 60_000 && scheduled >= now - 24 * 60 * 60_000;
}

/** Profile-scoped, rate-limited production pilot; fail closed on bad config. */
export function pilotPublicationDecision(input: {
  profileId: string | undefined; maxDaily: number | undefined;
  dueProfileIds: string[]; publishedToday: number;
}): { ok: true; limit: number } | { ok: false; reason: string } {
  const id = input.profileId?.trim() || "";
  if (!/^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(id)) return { ok: false, reason: "PILOT_PROFILE_NOT_CONFIGURED" };
  const requested = Number(input.maxDaily);
  if (!Number.isInteger(requested) || requested < 1 || requested > 3) {
    return { ok: false, reason: "PILOT_DAILY_LIMIT_INVALID" };
  }
  if (input.dueProfileIds.some(candidate => candidate !== id)) return { ok: false, reason: "PILOT_OUT_OF_SCOPE_DUE_JOB" };
  const alreadyPublished = Number(input.publishedToday);
  if (!Number.isInteger(alreadyPublished) || alreadyPublished < 0) return { ok: false, reason: "PILOT_COUNT_INVALID" };
  if (alreadyPublished >= requested) return { ok: false, reason: "PILOT_DAILY_LIMIT_REACHED" };
  return { ok: true, limit: Math.min(1,requested-alreadyPublished) };
}

export async function processDuePublications(env: SocialEnv, limit = 20) {
  const safeMode = socialSafeModeState(env);
  if (safeMode !== "OFF") return {
    ready: true,
    blocked: true,
    safeMode,
    reason: safeMode === "ON" ? "SAFE_MODE_ACTIVE" : "SAFE_MODE_UNDETERMINED",
    checked: 0,
    published: 0,
    failed: 0,
    retryScheduled: 0,
    reviewRequired: 0,
  };
  if (!env.DATABASE_URL || !env.SOCIAL_TOKEN_KEY) return { ready: false, reason: "SOCIAL_SECURITY_NOT_CONFIGURED", checked: 0, published: 0, failed: 0 };
  const sql = neon(env.DATABASE_URL);
  // Read-only preflight before the DB claim: never claim posts belonging to another
  // profile or publish more than one per invocation during the controlled pilot.
  const pilotRows = await sql`
    select distinct profile_id::text as profile_id from public.publication_jobs
    where state='SCHEDULED' and attempt_count<3 and scheduled_at<=now()
    limit 20
  ` as unknown as Array<{ profile_id: string }>;
  const dailyRows = await sql`
    select count(*)::int as n from public.publication_jobs
    where profile_id=${env.SOCIAL_PILOT_PROFILE_ID ?? null}::uuid
      and state='PUBLISHED'
      and published_at >= date_trunc('day', now() at time zone 'Europe/Rome') at time zone 'Europe/Rome'
  ` as unknown as Array<{ n: number }>;
  const pilot = pilotPublicationDecision({
    profileId: env.SOCIAL_PILOT_PROFILE_ID,
    maxDaily: Number(env.SOCIAL_PILOT_MAX_DAILY),
    dueProfileIds: pilotRows.map(row=>row.profile_id),
    publishedToday: Number(dailyRows[0]?.n ?? 0),
  });
  if ("reason" in pilot) return {ready:true, blocked:true, reason:pilot.reason,checked:0,published:0,failed:0,retryScheduled:0,reviewRequired:0};
  const jobs = await sql`
    select job_id::text id, profile_id::text, variant_id::text, provider, scheduled_at::text,
      attempt_no attempt_count, claim_token::text, lease_expires_at::text
    from public.claim_due_publication_jobs(${pilot.limit},600)
  ` as unknown as JobRecord[];
  let published = 0;
  let failed = 0;
  let retryScheduled = 0;
  let reviewRequired = 0;
  for (const job of jobs) {
    const result = await processJob(sql, job, env);
    if ("published" in result && result.published) published += 1;
    else if ("published" in result && result.published === false) {
      failed += 1;
      if (result.retryScheduled) retryScheduled += 1;
      if (result.reviewRequired) reviewRequired += 1;
    }
  }
  return { ready: true, checked: jobs.length, published, failed, retryScheduled, reviewRequired };
}
