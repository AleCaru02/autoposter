import { useEffect, useState, type ReactNode } from "react";
import { Navigate, NavLink, Route, Routes, useParams } from "react-router-dom";
import { Building2, LayoutDashboard, MessageSquareText, ScrollText, ShieldCheck, Users } from "lucide-react";
import { adminRequest } from "../lib/admin-api";
import { AdminAuditPage } from "./admin-audit-page";
import { AdminBanPanel } from "./admin-ban-panel";
import { ProductBrand } from "../components/product-brand";
import "../admin.css";
import "../admin-rebrand.css";

type AdminMe = { platformRole: "SUPER_ADMIN" };
type Overview = {
  users_total: number;
  profiles_total: number;
  onboarding_completed: number;
  onboarding_incomplete: number;
  social_connections_total: number;
};
type Customer = {
  auth_user_id: string;
  name: string | null;
  email: string | null;
  created_at: string | null;
  platform_role: "CUSTOMER" | "SUPER_ADMIN";
  banned: boolean | null;
  ban_reason: string | null;
  ban_expires: string | null;
  profile_count: number;
  onboarding_completed: number;
  onboarding_incomplete: number;
};
type Profile = {
  id: string;
  name: string;
  website_url: string | null;
  industry: string | null;
  onboarding_completed: boolean;
  created_at: string;
};
type Membership = { profile_id: string; profile_name: string; role: string };
type ActivityRow = Profile & {
  owner_name?: string | null;
  owner_email?: string | null;
  social_connections?: number;
};
type AdminSession = {
  id: string;
  createdAt: string | null;
  updatedAt: string | null;
  expiresAt: string | null;
  ipAddress: string | null;
  userAgent: string | null;
};
type ConfirmAction = { kind: "single"; session: AdminSession } | { kind: "all" };

function formatDate(value: string | null | undefined) {
  if (!value) return "Non disponibile";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Non disponibile" : new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeZone: "Europe/Rome" }).format(date);
}

function formatDateTime(value: string | null | undefined) {
  if (!value) return "Non disponibile";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "Non disponibile" : new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Rome" }).format(date);
}

function sessionDeviceLabel(userAgent: string | null) {
  if (!userAgent) return "Dispositivo non disponibile";
  const platform = /iPhone/i.test(userAgent) ? "iPhone"
    : /iPad/i.test(userAgent) ? "iPad"
      : /Android/i.test(userAgent) ? "Android"
        : /Windows/i.test(userAgent) ? "Windows"
          : /Macintosh|Mac OS X/i.test(userAgent) ? "Mac"
            : /Linux/i.test(userAgent) ? "Linux"
              : "Dispositivo";
  const browser = /Edg\//i.test(userAgent) ? "Edge"
    : /Firefox\//i.test(userAgent) ? "Firefox"
      : /CriOS\//i.test(userAgent) ? "Chrome"
        : /Chrome\//i.test(userAgent) ? "Chrome"
          : /Safari\//i.test(userAgent) && /Version\//i.test(userAgent) ? "Safari"
            : "Browser non disponibile";
  return `${platform} · ${browser}`;
}

function sessionState(expiresAt: string | null) {
  if (!expiresAt) return "Scadenza non disponibile";
  const expiry = Date.parse(expiresAt);
  if (!Number.isFinite(expiry)) return "Scadenza non disponibile";
  return expiry > Date.now() ? "Attiva" : "Scaduta";
}

function AdminShell({ children }: { children: ReactNode }) {
  return <div className="admin-shell">
    <aside className="admin-sidebar">
      <div className="admin-brand"><ProductBrand compact /><span className="admin-role"><ShieldCheck size={12} /> Super admin</span></div>
      <nav aria-label="Navigazione amministrazione">
        <NavLink end to="/admin"><LayoutDashboard size={18} />Overview</NavLink>
        <NavLink to="/admin/clienti"><Users size={18} />Clienti</NavLink>
        <NavLink to="/admin/attivita"><Building2 size={18} />Attività</NavLink>
        <NavLink to="/admin/audit"><ScrollText size={18} />Audit</NavLink>
        <NavLink to="/admin/preventivi"><MessageSquareText size={18} />Preventivi</NavLink>
      </nav>
      <NavLink className="admin-customer-link" to="/app/dashboard">Torna alla dashboard</NavLink>
    </aside>
    <main className="admin-main">{children}</main>
  </div>;
}

function Loading() { return <div className="admin-state">Caricamento…</div>; }
function ErrorState({ message }: { message: string }) { return <div className="admin-state admin-error">{message}</div>; }

function useAdminData<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError(null);
    void adminRequest<T>(path).then((body) => { if (active) setData(body); }).catch(() => { if (active) setError("Dati amministrativi non disponibili."); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [path]);
  return { data, error, loading };
}

function OverviewPage() {
  const { data, error, loading } = useAdminData<{ overview: Overview }>("/api/admin/overview");
  if (loading) return <Loading />;
  if (error || !data?.overview) return <ErrorState message={error || "Overview non disponibile."} />;
  const overview = data.overview;
  const cards = [
    ["Utenti", overview.users_total],
    ["Attività", overview.profiles_total],
    ["Onboarding completati", overview.onboarding_completed],
    ["Onboarding incompleti", overview.onboarding_incomplete],
    ["Social collegati", overview.social_connections_total],
  ];
  return <><header className="admin-page-header"><div><span>Amministrazione</span><h1>Overview</h1><p>Dati reali letti dal database di produzione.</p></div></header><section className="admin-metrics">{cards.map(([label, value]) => <article key={String(label)}><span>{label}</span><strong>{value}</strong></article>)}</section></>;
}

function CustomersPage() {
  const { data, error, loading } = useAdminData<{ customers: Customer[] }>("/api/admin/customers");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<"ALL" | "ACTIVE" | "BANNED" | "INCOMPLETE">("ALL");
  if (loading) return <Loading />;
  if (error || !data) return <ErrorState message={error || "Clienti non disponibili."} />;
  const normalized = query.trim().toLowerCase();
  const customers = data.customers.filter((customer) => {
    const matchesQuery = !normalized || `${customer.name ?? ""} ${customer.email ?? ""}`.toLowerCase().includes(normalized);
    const matchesStatus = status === "ALL" || status === "BANNED" && customer.banned === true || status === "INCOMPLETE" && customer.onboarding_incomplete > 0 || status === "ACTIVE" && customer.banned !== true && customer.onboarding_incomplete === 0;
    return matchesQuery && matchesStatus;
  });
  return <><header className="admin-page-header"><div><span>Amministrazione</span><h1>Clienti</h1><p>{data.customers.length} account reali. Filtra senza modificare i dati.</p></div></header><section className="admin-list-toolbar" aria-label="Filtri clienti"><label><span>Cerca cliente</span><input type="search" placeholder="Nome o email" value={query} onChange={(event) => setQuery(event.target.value)} /></label><label><span>Stato</span><select value={status} onChange={(event) => setStatus(event.target.value as typeof status)}><option value="ALL">Tutti</option><option value="ACTIVE">Operativi</option><option value="INCOMPLETE">Onboarding incompleto</option><option value="BANNED">Sospesi</option></select></label><strong>{customers.length} risultat{customers.length === 1 ? "o" : "i"}</strong></section>{customers.length ? <div className="admin-table-wrap"><table className="admin-table admin-customers-table"><thead><tr><th>Utente</th><th>Ruolo</th><th>Attività</th><th>Onboarding</th><th>Creato</th><th><span className="sr-only">Azioni</span></th></tr></thead><tbody>{customers.map((customer) => <tr key={customer.auth_user_id}><td data-label="Utente"><strong>{customer.name || "Senza nome"}</strong><span>{customer.email || "Email non disponibile"}</span></td><td data-label="Stato"><span className={`admin-badge ${customer.platform_role === "SUPER_ADMIN" ? "admin" : ""}`}>{customer.platform_role}</span>{customer.banned ? <span className="admin-badge danger">Sospeso</span> : null}</td><td data-label="Attività">{customer.profile_count}</td><td data-label="Onboarding">{customer.onboarding_completed} completati{customer.onboarding_incomplete ? ` · ${customer.onboarding_incomplete} incompleti` : ""}</td><td data-label="Creato">{formatDate(customer.created_at)}</td><td data-label="Azioni"><NavLink className="admin-row-link" to={`/admin/clienti/${encodeURIComponent(customer.auth_user_id)}`}>Apri cliente</NavLink></td></tr>)}</tbody></table></div> : <div className="admin-empty admin-filter-empty"><strong>Nessun cliente corrisponde ai filtri.</strong><span>Modifica ricerca o stato per vedere altri risultati.</span></div>}</>;
}

function SessionConfirmModal({ action, busy, onCancel, onConfirm }: { action: ConfirmAction; busy: boolean; onCancel(): void; onConfirm(): void }) {
  const isAll = action.kind === "all";
  const label = isAll ? "tutte le sessioni attive di questo cliente" : sessionDeviceLabel(action.session.userAgent);
  return <div className="admin-modal-backdrop" role="presentation">
    <div className="admin-modal" role="dialog" aria-modal="true" aria-labelledby="session-confirm-title" tabIndex={-1} onKeyDown={(event) => { if (event.key === "Escape" && !busy) onCancel(); }}>
      <h2 id="session-confirm-title">{isAll ? "Revoca tutte le sessioni" : "Revoca sessione"}</h2>
      <p>{isAll ? "Tutte le sessioni attive di questo cliente verranno invalidate. L’amministratore resterà connesso." : `Il cliente verrà disconnesso da questa sessione: ${label}.`}</p>
      <div className="admin-modal-actions">
        <button type="button" className="secondary" onClick={onCancel} disabled={busy} autoFocus>Annulla</button>
        <button type="button" className="danger" onClick={onConfirm} disabled={busy}>{busy ? "Revoca in corso…" : isAll ? "Revoca tutte" : "Revoca sessione"}</button>
      </div>
    </div>
  </div>;
}

function CustomerSessions({ customerId }: { customerId: string }) {
  const endpoint = customerId ? `/api/admin/customers/${encodeURIComponent(customerId)}/sessions` : null;
  const [sessions, setSessions] = useState<AdminSession[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null);
  const [busy, setBusy] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    let active = true;
    setSessions([]);
    setLoading(true);
    setLoadError(null);
    if (!endpoint) {
      setLoading(false);
      setLoadError("Target cliente non disponibile. Nessuna sessione è stata richiesta.");
      return () => { active = false; };
    }
    void adminRequest<{ sessions: AdminSession[] }>(endpoint)
      .then((body) => { if (active) setSessions(Array.isArray(body.sessions) ? body.sessions : []); })
      .catch(() => {
        if (active) {
          setSessions([]);
          setLoadError("Sessioni non disponibili. Riprova.");
        }
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [endpoint, refreshKey]);

  async function confirmRevoke() {
    if (!endpoint || !confirmAction || busy) return;
    setBusy(true);
    setMutationError(null);
    setFeedback(null);
    try {
      if (confirmAction.kind === "single") {
        await adminRequest<{ revoked: boolean; sessionId: string }>(`${endpoint}/${encodeURIComponent(confirmAction.session.id)}`, { method: "DELETE" });
        setFeedback("Sessione revocata. Il cliente è stato disconnesso da quella sessione.");
      } else {
        await adminRequest<{ revoked: boolean; count: number }>(endpoint, { method: "DELETE" });
        setFeedback("Tutte le sessioni del cliente sono state revocate.");
      }
      setConfirmAction(null);
      setRefreshKey((value) => value + 1);
    } catch {
      setMutationError("Revoca non riuscita. La lista non è stata modificata e nessun successo è stato mostrato.");
    } finally {
      setBusy(false);
    }
  }

  return <section className="admin-section admin-sessions-section" aria-labelledby="active-sessions-title">
    <div className="admin-section-heading">
      <div><h2 id="active-sessions-title">Sessioni attive</h2><p>Sessioni reali gestite da Neon Managed Auth. Nessuna geolocalizzazione dell’IP.</p></div>
      {!loading && !loadError && sessions.length > 0 ? <button type="button" className="admin-danger-button" onClick={() => setConfirmAction({ kind: "all" })} disabled={!endpoint || busy}>Revoca tutte le sessioni</button> : null}
    </div>
    {feedback ? <div className="admin-inline-success" role="status">{feedback}</div> : null}
    {mutationError ? <div className="admin-inline-error admin-session-error" role="alert">{mutationError}</div> : null}
    {loading ? <div className="admin-session-loading">Caricamento sessioni…</div>
      : loadError ? <div className="admin-session-load-error" role="alert"><strong>{loadError}</strong><button type="button" className="secondary" onClick={() => setRefreshKey((value) => value + 1)} disabled={busy || !endpoint}>Riprova</button></div>
        : sessions.length === 0 ? <div className="admin-empty admin-session-empty"><strong>Nessuna sessione attiva.</strong><span>Il cliente non ha sessioni Managed Auth attive.</span></div>
          : <div className="admin-session-list">{sessions.map((session) => <article className="admin-session-card" key={session.id}>
            <div className="admin-session-card-main">
              <div className="admin-session-title"><strong>{sessionDeviceLabel(session.userAgent)}</strong><span className={`admin-badge ${sessionState(session.expiresAt) === "Attiva" ? "admin" : ""}`}>{sessionState(session.expiresAt)}</span></div>
              <dl className="admin-session-details">
                <div><dt>IP</dt><dd>{session.ipAddress || "Non disponibile"}</dd></div>
                <div><dt>Creata</dt><dd>{formatDateTime(session.createdAt)}</dd></div>
                <div><dt>Ultima attività</dt><dd>{formatDateTime(session.updatedAt)}</dd></div>
                <div><dt>Scadenza</dt><dd>{formatDateTime(session.expiresAt)}</dd></div>
              </dl>
            </div>
            <button type="button" className="admin-danger-button admin-session-revoke" onClick={() => setConfirmAction({ kind: "single", session })} disabled={busy}>Revoca sessione</button>
          </article>)}</div>}
    {confirmAction ? <SessionConfirmModal action={confirmAction} busy={busy} onCancel={() => { if (!busy) setConfirmAction(null); }} onConfirm={() => { void confirmRevoke(); }} /> : null}
  </section>;
}

function CustomerDetailPage() {
  const { id = "" } = useParams();
  const path = `/api/admin/customers/${encodeURIComponent(id)}`;
  const { data, error, loading } = useAdminData<{ customer: Customer; profiles: Profile[]; memberships: Membership[]; socialConnectionsByProfile: Array<{ profile_id: string; connections: number }> }>(path);
  if (loading) return <Loading />;
  if (error || !data) return <ErrorState message={error || "Cliente non disponibile."} />;
  if (!data.customer.auth_user_id) return <ErrorState message="Identificatore cliente non disponibile. Gestione sessioni bloccata." />;
  const socialMap = new Map(data.socialConnectionsByProfile.map((item) => [item.profile_id, item.connections]));
  const banPanel = data.customer.platform_role === "SUPER_ADMIN"
    ? <section className="admin-section admin-ban-panel"><h2>Accesso account</h2><p className="admin-muted">Ban/Unban non disponibile per account SUPER_ADMIN.</p></section>
    : <AdminBanPanel customerId={data.customer.auth_user_id} customerName={data.customer.name || data.customer.email || "Cliente"} initialBanned={data.customer.banned === true} initialReason={data.customer.ban_reason} initialExpiresAt={data.customer.ban_expires} />;
  const sessionPanel = data.customer.platform_role === "SUPER_ADMIN"
    ? <section className="admin-section admin-sessions-section"><h2>Sessioni attive</h2><p className="admin-muted">Gestione sessioni non disponibile per account SUPER_ADMIN.</p></section>
    : <CustomerSessions customerId={data.customer.auth_user_id} />;
  return <><header className="admin-page-header"><div><NavLink className="admin-back" to="/admin/clienti">← Clienti</NavLink><h1>{data.customer.name || "Cliente"}</h1><p>{data.customer.email || "Email non disponibile"}</p></div><span className={`admin-badge ${data.customer.platform_role === "SUPER_ADMIN" ? "admin" : ""}`}>{data.customer.platform_role}</span></header><section className="admin-detail-grid"><article><h2>Account</h2><dl><div><dt>Creato</dt><dd>{formatDate(data.customer.created_at)}</dd></div><div><dt>Attività</dt><dd>{data.profiles.length}</dd></div></dl></article><article><h2>Membership</h2>{data.memberships.length ? <ul className="admin-list">{data.memberships.map((item) => <li key={`${item.profile_id}-${item.role}`}><span>{item.profile_name}</span><strong>{item.role}</strong></li>)}</ul> : <p>Nessuna membership disponibile.</p>}</article></section>{banPanel}{sessionPanel}<section className="admin-section"><h2>Attività associate</h2><div className="admin-card-list">{data.profiles.map((profile) => <article key={profile.id}><div><strong>{profile.name}</strong><span>{profile.industry || "Settore non indicato"}</span></div><div><span>{profile.onboarding_completed ? "Onboarding completato" : "Onboarding incompleto"}</span><span>{socialMap.get(profile.id) ?? 0} social collegati</span></div></article>)}</div></section></>;
}

function ActivitiesPage() {
  const { data, error, loading } = useAdminData<{ activities: ActivityRow[] }>("/api/admin/activities");
  const [query, setQuery] = useState("");
  if (loading) return <Loading />;
  if (error || !data) return <ErrorState message={error || "Attività non disponibili."} />;
  const normalized = query.trim().toLowerCase();
  const activities = data.activities.filter((profile) => !normalized || `${profile.name} ${profile.owner_name ?? ""} ${profile.owner_email ?? ""}`.toLowerCase().includes(normalized));
  return <><header className="admin-page-header"><div><span>Amministrazione</span><h1>Attività</h1><p>{data.activities.length} profili disponibili.</p></div></header><section className="admin-list-toolbar admin-activity-toolbar" aria-label="Filtri attività"><label><span>Cerca attività</span><input type="search" placeholder="Attività o proprietario" value={query} onChange={(event) => setQuery(event.target.value)} /></label><strong>{activities.length} risultat{activities.length === 1 ? "o" : "i"}</strong></section>{activities.length ? <div className="admin-card-list">{activities.map((profile) => <article key={profile.id}><div><strong>{profile.name}</strong><span>{profile.owner_name || profile.owner_email || "Proprietario non disponibile"}</span></div><div><span className={`admin-status-text ${profile.onboarding_completed ? "ready" : "warning"}`}>{profile.onboarding_completed ? "Onboarding completato" : "Onboarding incompleto"}</span><span>{profile.social_connections ?? 0} social collegati</span></div></article>)}</div> : <div className="admin-empty admin-filter-empty"><strong>Nessuna attività trovata.</strong><span>Prova con un altro nome o proprietario.</span></div>}</>;
}

function CommercialOfferForm({ userId, priceId }: { userId: string; priceId: string | null }) {
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  return <form className="auth-form" onSubmit={async (event) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    setBusy(true);
    setMessage("");
    try {
      await adminRequest("/api/billing?action=admin-offer", {
        method: "POST", body: JSON.stringify({ userId, priceId: formData.get("priceId") }),
      });
      setMessage("Preventivo disponibile nell’account del cliente.");
    } catch {
      setMessage("Impossibile salvare il preventivo. Controlla che il prezzo Stripe sia mensile, attivo e in euro.");
    } finally { setBusy(false); }
  }}>
    <label>ID del prezzo mensile su Stripe<input name="priceId" required pattern="price_[a-zA-Z0-9]+" defaultValue={priceId ?? ""} placeholder="price_…" /></label>
    <button className="secondary-button" disabled={busy} type="submit">{busy ? "Salvataggio…" : "Salva preventivo"}</button>
    {message && <p role="status">{message}</p>}
  </form>;
}

function CommercialQuotesPage() {
  const { data, error, loading } = useAdminData<{ quotes: Array<{ auth_user_id: string; name: string | null; email: string; brief: string; updated_at: string; custom_price_id: string | null }> }>("/api/billing?action=admin-quotes");
  if (loading) return <Loading />;
  if (error || !data) return <ErrorState message={error || "Richieste non disponibili."} />;
  return <>
    <header className="admin-page-header"><div><h1>Preventivi su misura</h1><p>Richieste ricevute dal sito commerciale.</p></div></header>
    <div className="admin-card-list">{data.quotes.length ? data.quotes.map((quote) => <article key={quote.auth_user_id}>
      <div><strong>{quote.name ?? "Cliente"}</strong><span>{quote.email}</span><p style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{quote.brief}</p>
        <CommercialOfferForm userId={quote.auth_user_id} priceId={quote.custom_price_id} />
      </div>
      <span>{formatDate(quote.updated_at)}</span>
    </article>) : <div className="admin-empty">Nessuna richiesta ricevuta.</div>}</div>
  </>;
}

export function AdminBackoffice() {
  const [state, setState] = useState<"CHECKING" | "ALLOWED" | "DENIED">("CHECKING");
  useEffect(() => {
    let active = true;
    void adminRequest<AdminMe>("/api/admin/me").then((body) => {
      if (active) setState(body.platformRole === "SUPER_ADMIN" ? "ALLOWED" : "DENIED");
    }).catch(() => { if (active) setState("DENIED"); });
    return () => { active = false; };
  }, []);

  if (state === "CHECKING") return <main className="center-state">Verifica autorizzazione…</main>;
  if (state === "DENIED") return <Navigate to="/app/dashboard" replace />;

  return <AdminShell><Routes>
    <Route index element={<OverviewPage />} />
    <Route path="clienti" element={<CustomersPage />} />
    <Route path="clienti/:id" element={<CustomerDetailPage />} />
    <Route path="attivita" element={<ActivitiesPage />} />
    <Route path="audit" element={<AdminAuditPage />} />
    <Route path="preventivi" element={<CommercialQuotesPage />} />
    <Route path="*" element={<Navigate to="/admin" replace />} />
  </Routes></AdminShell>;
}
