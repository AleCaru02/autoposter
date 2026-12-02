import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { summarizeGbpPerformance } from "../../api/_lib/gbp-performance.js";
import { authenticatedApiToken } from "../lib/auth-token";

type Performance = ReturnType<typeof summarizeGbpPerformance>;

const labels: Record<Performance["metrics"][number]["key"], string> = {
  BUSINESS_IMPRESSIONS_DESKTOP_SEARCH: "Ricerca Google · desktop",
  BUSINESS_IMPRESSIONS_MOBILE_SEARCH: "Ricerca Google · mobile",
  BUSINESS_IMPRESSIONS_DESKTOP_MAPS: "Google Maps · desktop",
  BUSINESS_IMPRESSIONS_MOBILE_MAPS: "Google Maps · mobile",
  WEBSITE_CLICKS: "Clic sul sito",
  CALL_CLICKS: "Clic per chiamare",
  BUSINESS_DIRECTION_REQUESTS: "Richieste di indicazioni",
};

const errors: Record<string, string> = {
  SOCIAL_NOT_CONNECTED: "Collega o riconvalida la sede per leggere i KPI.",
  GOOGLE_RECONNECT_REQUIRED: "L’autorizzazione Google è scaduta. Ricollega la sede.",
  GBP_OAUTH_ACCOUNT_MISMATCH: "Google ha rifiutato l’autorizzazione. Ricollega la sede.",
  GBP_LOCATION_MISSING: "Seleziona di nuovo la sede Google associata a questa attività.",
  GBP_ACCESS_DENIED: "Google non concede l’accesso alle metriche per questa sede.",
  GBP_API_NOT_ENABLED: "L’API Business Profile Performance è da configurare.",
  GBP_RATE_LIMITED: "Google ha raggiunto il limite di richieste. Riprova più tardi.",
  SOCIAL_SECURITY_NOT_CONFIGURED: "Collegamento Google da configurare.",
  SOCIAL_TOKEN_KEY_MISMATCH: "La sede salvata va riconvalidata dal server.",
  GBP_VERIFY_CLIENT_NOT_CONFIGURED: "Il rinnovo del collegamento Google è da configurare.",
};

const formatDay = new Intl.DateTimeFormat("it-IT", { dateStyle: "medium", timeZone: "UTC" });
const formatNumber = new Intl.NumberFormat("it-IT");

export function GbpPerformancePanel({ profileId }: { profileId: string }) {
  const [data, setData] = useState<Performance | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    async function readPerformance() {
      setLoading(true);
      setError("");
      setData(null);
      try {
        const token = await authenticatedApiToken();
        const response = await fetch(`/api/social/gbp-performance?profileId=${encodeURIComponent(profileId)}`, {
          headers: { authorization: `Bearer ${token}` },
          signal: controller.signal,
        });
        const body = await response.json();
        if (!response.ok) throw new Error(body.error);
        if (!controller.signal.aborted) setData(body as Performance);
      } catch (reason) {
        const code = reason instanceof Error ? reason.message : "";
        if (!controller.signal.aborted) setError(errors[code] ?? "Non riesco a leggere i KPI Google in questo momento.");
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void readPerformance();
    return () => controller.abort();
  }, [profileId, revision]);

  const hasMetrics = data?.metrics.some(metric => metric.days > 0) ?? false;
  return <section className="panel" aria-labelledby="gbp-performance-title" aria-busy={loading}>
    <h2 id="gbp-performance-title">Google Business Profile</h2>
    <p>KPI della sede da Google Business Profile Performance.</p>
    {loading && <p role="status">Caricamento dei KPI della sede…</p>}
    {error && <p role="status">{error} <Link to="/app/social">Apri collegamenti social</Link></p>}
    {data && <>
      <p>Dal {formatDay.format(new Date(data.startDate))} al {formatDay.format(new Date(data.endDate))}</p>
      {hasMetrics ? <div className="stat-grid">{data.metrics.map(metric => <article className="stat-card" key={metric.key}>
        <span>{labels[metric.key]}</span><strong>{metric.total === null ? "—" : formatNumber.format(metric.total)}</strong>
        <small>{metric.days ? `${metric.days}/30 giorni con dati` : "Dato non disponibile"}</small>
      </article>)}</div> : <p>Google non ha restituito dati per questo periodo.</p>}
    </>}
    <button className="compact-action" type="button" disabled={loading} onClick={() => setRevision(value => value + 1)}>Aggiorna KPI Google</button>
  </section>;
}
