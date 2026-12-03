import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { authClient, neonClient } from "../../lib/neon-client";
import { authenticatedApiToken, tokenFromAuthSession } from "../../lib/auth-token";
import type { ProfileType } from "../../../api/_lib/onboarding-provisioning";
export type { ProfileType } from "../../../api/_lib/onboarding-provisioning";

export type Profile = {
  id: string;
  name: string;
  slug: string;
  website_url: string | null;
  industry: string | null;
  timezone: string;
  locale: string;
  onboarding_completed: boolean;
  created_at: string;
  profile_type: ProfileType;
  tenant_type: "CUSTOMER_REAL" | "QA_EPHEMERAL" | "DEMO_PERSISTENT";
  external_publishing_enabled: boolean;
};

type CreateProfileInput = {
  name: string;
  websiteUrl?: string;
  industry?: string;
  profileType?: ProfileType;
};

export type UpdateProfileInput = {
  name?: string;
  website_url?: string | null;
  industry?: string | null;
  timezone?: string;
  locale?: string;
};

type ProfileContextValue = {
  profiles: Profile[];
  selectedProfile: Profile | null;
  selectedProfileId: string | null;
  setSelectedProfileId: (id: string) => void;
  loading: boolean;
  error: string | null;
  reload: () => Promise<void>;
  createProfile: (input: CreateProfileInput) => Promise<Profile>;
  updateProfile: (id: string, input: UpdateProfileInput) => Promise<Profile>;
};

const ProfileContext = createContext<ProfileContextValue | null>(null);
const ACTIVE_PROFILE_KEY = "post-automatici.active-profile";
const ONBOARDING_OPERATION_KEY = "post-automatici.onboarding-operation";
const PROFILE_COLUMNS = "id,name,slug,website_url,industry,timezone,locale,onboarding_completed,created_at,profile_type";

type PendingOnboardingOperation = { operationId: string; fingerprint: string };

function provisioningOperation(fingerprint: string) {
  try {
    const existing = JSON.parse(sessionStorage.getItem(ONBOARDING_OPERATION_KEY) || "null") as PendingOnboardingOperation | null;
    if (existing?.fingerprint === fingerprint && /^[0-9a-f-]{36}$/i.test(existing.operationId)) return existing.operationId;
  } catch { /* replace invalid local state below */ }
  const operationId = crypto.randomUUID();
  sessionStorage.setItem(ONBOARDING_OPERATION_KEY, JSON.stringify({ operationId, fingerprint } satisfies PendingOnboardingOperation));
  return operationId;
}

function profileIdFromUrl() {
  try {
    const value = new URLSearchParams(window.location.search).get("profileId");
    return value && /^[0-9a-f-]{36}$/i.test(value) ? value : null;
  } catch {
    return null;
  }
}

// On some Neon Data API connections the first authenticated RLS read can
// produce an empty 200 response while the JWT context is being initialized.
// Repeat idempotent reads before deciding the account has no saved profiles.
// Never bypass RLS or infer ownership from local browser storage.
const PROFILE_BOOTSTRAP_RETRY_DELAYS_MS = [0, 250, 700, 1200, 1600] as const;

async function fetchBootstrappedProfiles(preferredToken?: string | null): Promise<Profile[]> {
  let lastError: unknown = new Error("PROFILE_BOOTSTRAP_FAILED");
  for (let attempt = 0; attempt < PROFILE_BOOTSTRAP_RETRY_DELAYS_MS.length; attempt += 1) {
    const delay = PROFILE_BOOTSTRAP_RETRY_DELAYS_MS[attempt];
    if (delay > 0) await new Promise((resolve) => window.setTimeout(resolve, delay));
    try {
      const token = await authenticatedApiToken(attempt === 0 ? preferredToken : null);
      const response = await fetch("/api/profile-bootstrap", {
        method: "GET",
        headers: {
          authorization: `Bearer ${token}`,
          accept: "application/json",
          "cache-control": "no-store",
        },
        cache: "no-store",
      });
      const body = await response.json().catch(() => ({})) as { profiles?: Profile[]; error?: string };
      if (!response.ok || !Array.isArray(body.profiles)) throw new Error(body.error || `PROFILE_BOOTSTRAP_${response.status}`);
      // An empty response is not proof that an existing account has lost its
      // activities. Give the authenticated RLS context time to settle.
      if (body.profiles.length === 0 && attempt < PROFILE_BOOTSTRAP_RETRY_DELAYS_MS.length - 1) continue;
      return body.profiles;
    } catch (reason) {
      lastError = reason;
    }
  }
  throw lastError;
}

export function ProfileProvider({ children }: { children: ReactNode }) {
  const authSession = authClient.useSession();
  const sessionToken = tokenFromAuthSession(authSession.data);
  const [profiles, setProfiles] = useState<Profile[]>([]);
  const [selectedProfileId, setSelectedProfileIdState] = useState<string | null>(() => profileIdFromUrl() || localStorage.getItem(ACTIVE_PROFILE_KEY));
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await fetchBootstrappedProfiles(sessionToken);
      setProfiles(next);
      setSelectedProfileIdState((current) => {
        const urlProfileId = profileIdFromUrl();
        const preferred = urlProfileId && next.some((profile) => profile.id === urlProfileId) ? urlProfileId : current;
        const resolved = preferred && next.some((profile) => profile.id === preferred) ? preferred : next[0]?.id ?? null;
        if (resolved) localStorage.setItem(ACTIVE_PROFILE_KEY, resolved);
        else localStorage.removeItem(ACTIVE_PROFILE_KEY);
        return resolved;
      });
    } catch (reason) {
      const rawCode = reason instanceof Error ? reason.message : "";
      const code = /^[-A-Z0-9_]{3,70}$/.test(rawCode)
        ? rawCode
        : rawCode.includes("Sessione non valida")
          ? "AUTH_TOKEN_REQUIRED"
          : "PROFILE_BOOTSTRAP_UNAVAILABLE";
      setError(`Impossibile caricare le attività. Codice: ${code}. Riprova.`);
    } finally {
      setLoading(false);
    }
  }, [sessionToken]);

  useEffect(() => { void reload(); }, [reload]);

  const setSelectedProfileId = useCallback((id: string) => {
    setSelectedProfileIdState(id);
    localStorage.setItem(ACTIVE_PROFILE_KEY, id);
  }, []);

  const createProfile = useCallback(async (input: CreateProfileInput) => {
    const name = input.name.trim();
    if (!name) throw new Error("Il nome dell’attività è obbligatorio.");
    const normalized = { name, websiteUrl: input.websiteUrl?.trim() || null, industry: input.industry?.trim() || null, profileType: input.profileType ?? "BUSINESS" };
    const fingerprint = JSON.stringify(normalized);
    const operationId = provisioningOperation(fingerprint);
    const token = await authenticatedApiToken();
    const response = await fetch("/api/onboarding-provision", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ operationId, ...normalized }),
    });
    const result = await response.json() as { profile?: Profile; error?: string };
    if (!response.ok || !result.profile) {
      if (result.error === "ONBOARDING_IDEMPOTENCY_CONFLICT") sessionStorage.removeItem(ONBOARDING_OPERATION_KEY);
      if (result.error === "COMMERCIAL_SUBSCRIPTION_REQUIRED") throw new Error("Per creare un’attività devi avere un abbonamento attivo. Consulta i piani del servizio.");
      if (result.error === "COMMERCIAL_PROFILE_LIMIT") throw new Error("Hai raggiunto il numero di attività consentito dal tuo piano.");
      throw new Error(result.error === "ONBOARDING_WEBSITE_INVALID" ? "Inserisci un indirizzo web valido." : "Impossibile creare il profilo.");
    }
    sessionStorage.removeItem(ONBOARDING_OPERATION_KEY);
    const created = { ...result.profile, tenant_type: "CUSTOMER_REAL", external_publishing_enabled: true } as Profile;
    setProfiles((rows) => [...rows, created]);
    setSelectedProfileId(created.id);
    return created;
  }, [setSelectedProfileId]);

  const updateProfile = useCallback(async (id: string, input: UpdateProfileInput) => {
    const payload: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (input.name !== undefined) {
      const name = input.name.trim();
      if (!name) throw new Error("Il nome dell’attività non può essere vuoto.");
      payload.name = name;
    }
    if (input.website_url !== undefined) payload.website_url = input.website_url?.trim() || null;
    if (input.industry !== undefined) payload.industry = input.industry?.trim() || null;
    if (input.timezone !== undefined) payload.timezone = input.timezone.trim() || "Europe/Rome";
    if (input.locale !== undefined) payload.locale = input.locale.trim() || "it-IT";

    const result = await neonClient.from("profiles").update(payload).eq("id", id).select(PROFILE_COLUMNS).single();
    if (result.error || !result.data) throw new Error("Salvataggio attività non riuscito. Riprova.");
    const current = profiles.find((profile) => profile.id === id);
    const updated = {
      ...result.data,
      tenant_type: current?.tenant_type ?? "CUSTOMER_REAL",
      external_publishing_enabled: current?.external_publishing_enabled ?? true,
    } as Profile;
    setProfiles((rows) => rows.map((profile) => profile.id === id ? updated : profile));
    return updated;
  }, [profiles]);

  const selectedProfile = useMemo(() => profiles.find((profile) => profile.id === selectedProfileId) ?? null, [profiles, selectedProfileId]);

  const value = useMemo<ProfileContextValue>(() => ({ profiles, selectedProfile, selectedProfileId, setSelectedProfileId, loading, error, reload, createProfile, updateProfile }), [profiles, selectedProfile, selectedProfileId, setSelectedProfileId, loading, error, reload, createProfile, updateProfile]);

  return <ProfileContext.Provider value={value}>{children}</ProfileContext.Provider>;
}

export function useProfiles() {
  const context = useContext(ProfileContext);
  if (!context) throw new Error("useProfiles deve essere usato dentro ProfileProvider");
  return context;
}
