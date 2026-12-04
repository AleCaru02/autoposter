import { useCallback, useEffect, useRef, useState } from "react";
import { Clapperboard, LoaderCircle, RefreshCcw, TriangleAlert } from "lucide-react";
import { NavLink } from "react-router-dom";
import { uploadPresigned } from "@vercel/blob/client";
import { authenticatedApiToken } from "../lib/auth-token";
import { neonClient } from "../lib/neon-client";
import { ReelVideo } from "../lib/private-media";
import "../reel-studio.css";

type RenderJobView = {
  id: string;
  state: "QUEUED" | "RUNNING" | "READY_FOR_REVIEW" | "FAILED" | "BLOCKED" | "CANCELED";
  step: string;
  steps_completed: number;
  steps_total: number;
  last_error_code: string | null;
  cost_usd: number;
  created_at: string;
  title: string | null;
  hook: string | null;
  video_url: string | null;
  cover_url: string | null;
  duration_seconds: number | null;
  output_workflow_status: string | null;
  output_qa_status: string | null;
  dry_run?: boolean;
  kind?: "REEL_FACELESS" | "REEL_AVATAR";
  cinematic?: boolean;
  design_mode?: "OPENAI" | "COMPARE" | null;
  design_narrator?: string | null;
  voice_trial?: boolean;
  voice_trial_available?: boolean;
  coral_trial_available?: boolean;
  voice_trial_fit_available?: boolean;
  audio_level_repair_available?: boolean;
  render_lease_expired?: boolean;
  voice_timing_retry_exhausted?: boolean;
  clip_retry_exhausted?: boolean;
};
type SourceVariant = { id: string; provider: string; format: string; hook: string | null; created_at: string };
const CINEMATIC_STATUS = {
  PROVIDER: "Il servizio che crea le clip video va configurato.",
  PLAN: "Il piano di questa attività deve abilitare i Reel cinematografici.",
  MONTHLY_LIMIT: "Hai raggiunto la quota mensile di Reel o clip AI.",
  QUOTE: "Il preventivo delle clip supera il limite configurato per Reel.",
};
type Engine = { ready: boolean; missing: string[]; unavailable?: boolean; dryRunAvailable?: boolean; designQuote?: number | null; designNarrator?: string; designRealtimeAvailable?: boolean; designComparisonQuote?: number; cinematicQuotes?: Record<string, number>; cinematicUnavailable?: keyof typeof CINEMATIC_STATUS | null };
type ReelMode = "LOCAL" | "DESIGN" | "CINEMATIC" | "REEL_FACELESS" | "REEL_AVATAR";

/** Duration presets for a single Reel; "" keeps the profile default (30–60 s if not set). */
const DURATION_PRESETS: Record<string, { label: string; minSeconds?: number; maxSeconds?: number }> = {
  "": { label: "Durata predefinita del profilo" },
  "30-40": { label: "Breve · 30–40 s", minSeconds: 30, maxSeconds: 40 },
  "30-30": { label: "30 secondi", minSeconds: 30, maxSeconds: 30 },
  "40-50": { label: "40–50 s", minSeconds: 40, maxSeconds: 50 },
  "30-60": { label: "Standard · 30–60 s", minSeconds: 30, maxSeconds: 60 },
};

const STEP_LABEL: Record<string, string> = { SCRIPT: "Sceneggiatura", VISUALS: "Materiale visivo", VOICE: "Voce", AVATAR: "Avatar parlante", RENDER: "Montaggio video", QA: "Controllo qualità", DONE: "Completato" };
const STATE_LABEL: Record<RenderJobView["state"], string> = { QUEUED: "In coda", RUNNING: "In lavorazione", READY_FOR_REVIEW: "Pronto per la revisione", FAILED: "Non riuscito", BLOCKED: "Bloccato dal budget", CANCELED: "Annullato" };
const MISSING_LABEL: Record<string, string> = {
  REEL_ENGINE_ENABLED: "attivazione del motore Reel",
  DATABASE_URL: "database",
  OPENAI_API_KEY: "chiave OpenAI",
  BLOB_READ_WRITE_TOKEN: "archivio video (Vercel Blob)",
};

function errorMessage(code: string | null) {
  if (!code) return "Errore non specificato.";
  if (code === "REEL_CINEMATIC_SOURCE_BUSY") return "Questo contenuto ha già un Reel di un altro tipo in lavorazione.";
  if (code === "REEL_CINEMATIC_BUDGET_NOT_APPROVED" || code === "REEL_CINEMATIC_QUOTE_CHANGED") return "L'importo del Reel è cambiato. Aggiorna la pagina per vedere il nuovo tetto.";
  if (code === "REEL_CINEMATIC_MOTION_REQUIRED") return "Per un Reel servono scene video animate. Scegli la modalità cinematografica.";
  if (code === "REEL_VOICE_PAUSE_TOO_LONG") return "Il parlato contiene una pausa oltre un secondo. Il Reel è stato fermato.";
  if (code.startsWith("REEL_SARA_")) return "La voce italiana Sara non è disponibile. Il Reel è stato fermato.";
  if (code === "REEL_CINEMATIC_MONTHLY_LIMIT") return "Hai raggiunto il limite mensile di 30 Reel in questa modalità.";
  if (code === "REEL_CINEMATIC_NOT_CONFIGURED" || code === "REEL_CINEMATIC_CAPABILITY_UNAVAILABLE") return "La generazione con clip video non è disponibile per questa attività.";
  if (code === "REEL_CINEMATIC_CLIP_INVALID" || code === "REEL_CINEMATIC_MOTION_MISSING") return "Una clip non ha superato i controlli di formato, durata o movimento.";
  if (code.startsWith("REEL_CINEMATIC_") || code.startsWith("REEL_PROVIDER_")) return "Il servizio video non ha completato tutte le riprese.";
  if (code.startsWith("AI_BUDGET") || code.includes("BUDGET")) return "Budget AI dell'attività esaurito: aumenta il limite o attendi il mese successivo.";
  if (code.startsWith("CAPABILITY_")) return "Limite mensile Reel raggiunto per questa attività.";
  if (code === "REEL_SCRIPT_REJECTED") return "Lo script conteneva dati non presenti nel contenuto originale ed è stato scartato. Nessun video prodotto.";
  if (code === "REEL_TECHNICAL_QA_FAILED") return "Il video non ha superato il controllo tecnico (formato, audio o durata).";
  if (code === "REEL_VOICE_TOO_LONG") return "La voce supera la durata massima scelta: il Reel è stato fermato prima di generare le immagini.";
  if (code === "REEL_VOICE_TOO_SHORT") return "La voce è più corta della durata minima scelta: il Reel è stato fermato prima di generare le immagini.";
  if (code === "REEL_VOICE_SCRIPT_MISMATCH") return "La voce ha alterato il copione. Il Reel è stato fermato prima di generare il materiale visivo.";
  if (code === "OPENAI_TTS_CONNECT_FAILED") return "Non è stato possibile connettersi al servizio voce.";
  if (code === "OPENAI_TTS_TRANSPORT_UNCERTAIN") return "La connessione al servizio voce si è interrotta. Il passaggio è stato fermato per evitare un doppio addebito.";
  if (code === "REEL_STORAGE_UPLOAD_FAILED") return "Il salvataggio del materiale video è fallito. Il passaggio AI non viene ripetuto automaticamente.";
  if (code === "REEL_STORAGE_NOT_CONFIGURED") return "L’archivio video dell’attività non è disponibile.";
  if (code === "LOCAL_REEL_INVALID_MEDIA") return "Carica un MP4 verticale 1080 × 1920 con audio, di durata compresa tra 30 e 60 secondi.";
  if (code === "LOCAL_REEL_INVALID_AUDIO") return "Il volume del Reel non rientra nei limiti del controllo audio.";
  if (code === "LOCAL_REEL_UPLOAD_MISSING") return "Il video non è arrivato all’archivio. Riprova il caricamento.";
  if (code.startsWith("OPENAI_")) return "OpenAI non ha completato il passaggio.";
  if (code === "IDENTITY_CONSENT_REQUIRED" || code === "IDENTITY_CONSENT_REVOKED") return "Consenso all'uso di volto e voce assente o revocato: il Reel con avatar è stato fermato.";
  if (code === "AVATAR_TRAINING_VIDEO_MISSING") return "Carica e verifica il video di addestramento nella sezione Avatar.";
  if (code === "AVATAR_PROVIDER_NOT_ENABLED" || code === "AVATAR_NOT_READY") return "Il provider avatar non è ancora attivo: serve la tua autorizzazione separata.";
  return `Errore tecnico (${code}).`;
}

async function api(path: string, init?: RequestInit) {
  const token = await authenticatedApiToken();
  const response = await fetch(path, { ...init, headers: { ...(init?.headers ?? {}), authorization: `Bearer ${token}`, "content-type": "application/json" } });
  const body = await response.json().catch(() => ({})) as Record<string, unknown>;
  return { ok: response.ok, status: response.status, body };
}

export function ReelStudioPanel({ profileId }: { profileId: string }) {
  const [engine, setEngine] = useState<Engine | null>(null);
  const [jobs, setJobs] = useState<RenderJobView[]>([]);
  const [sources, setSources] = useState<SourceVariant[]>([]);
  const [sourcesState, setSourcesState] = useState<"loading" | "ready" | "failed">("loading");
  const [sourceId, setSourceId] = useState("");
  const [durationKey, setDurationKey] = useState("");
  const [selectedMode, setSelectedMode] = useState<ReelMode | null>(null);
  const [compareSara, setCompareSara] = useState(false);
  const [avatarReady, setAvatarReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reelFile, setReelFile] = useState<File | null>(null);
  const [localNotice, setLocalNotice] = useState<string | null>(null);
  const [enqueueNotice, setEnqueueNotice] = useState<string | null>(null);
  const pendingEnqueues = useRef(new Map<string, string>());
  const localUpload = useRef<{ profileId: string; sourceId: string; file: File; id: string; uploaded: boolean } | null>(null);
  const currentProfile = useRef(profileId);
  currentProfile.current = profileId;

  const refresh = useCallback(async () => {
    const requested = profileId;
    const result = await api(`/api/render/status?profileId=${encodeURIComponent(requested)}`);
    if (currentProfile.current !== requested) return;
    if (!result.ok) { setEngine({ ready: false, missing: [], unavailable: true }); return; }
    setEngine(result.body.engine as Engine);
    setJobs((result.body.jobs as RenderJobView[]) ?? []);
    // Avatar Reels need consent + a verified training video (checked again by the server).
    const avatar = await api(`/api/avatar/status?profileId=${encodeURIComponent(requested)}`).catch(() => null);
    if (currentProfile.current !== requested) return;
    const body = avatar?.ok ? avatar.body as { consent?: { scopes?: string[] } | null; assets?: Array<{ kind: string; status: string }> } : null;
    setAvatarReady(Boolean(body?.consent?.scopes?.includes("FACE") && body.assets?.some((asset) => asset.kind === "VIDEO" && asset.status === "READY")));
  }, [profileId]);

  const loadSources = useCallback(async () => {
    setSourcesState("loading");
    try {
      const result = await neonClient.from("content_variants").select("id,provider,format,hook,created_at")
        .eq("profile_id", profileId).in("format", ["POST", "STORY", "CAROUSEL"]).order("created_at", { ascending: false }).limit(20);
      if (result.error) throw result.error;
      if (currentProfile.current !== profileId) return;
      const items = (result.data ?? []) as SourceVariant[];
      setSources(items);
      setSourceId((selected) => items.some((item) => item.id === selected) ? selected : "");
      setSourcesState("ready");
    } catch {
      if (currentProfile.current === profileId) setSourcesState("failed");
    }
  }, [profileId]);

  useEffect(() => {
    setJobs([]); setEngine(null); setSources([]); setSourceId(""); setAvatarReady(false); setError(null); setSelectedMode(null); setDurationKey(""); setCompareSara(false);
    setReelFile(null); setLocalNotice(null); setEnqueueNotice(null); localUpload.current = null;
    void refresh().catch(() => { if (currentProfile.current === profileId) setEngine({ ready: false, missing: [], unavailable: true }); });
    void loadSources();
  }, [profileId, refresh, loadSources]);

  const active = jobs.some((job) => job.state === "QUEUED" || job.state === "RUNNING");
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => void refresh().catch(() => undefined), 6000);
    return () => window.clearInterval(timer);
  }, [active, refresh]);

  const quotes = engine?.cinematicQuotes;
  const defaultCinematicDuration = Object.keys(quotes ?? {})[0];
  const reelKind = selectedMode ?? (engine?.designQuote ? "DESIGN" : "LOCAL");
  const designed = reelKind === "DESIGN";
  const local = reelKind === "LOCAL";
  const cinematic = reelKind === "CINEMATIC";
  const useVoiceComparison = compareSara && engine?.designRealtimeAvailable !== false;
  const designDuration = useVoiceComparison ? "30-40" : "30-30";
  const effectiveDuration = designed ? designDuration : cinematic ? (quotes?.[durationKey] ? durationKey : defaultCinematicDuration ?? "") : durationKey === "30-30" ? "" : durationKey;
  const designQuote = useVoiceComparison ? engine?.designComparisonQuote ?? engine?.designQuote : engine?.designQuote;
  const approvedMaxCostUsd = designed ? engine?.designQuote && designQuote : cinematic ? quotes?.[effectiveDuration] : undefined;
  const costLabel = approvedMaxCostUsd?.toLocaleString("it-IT", { style: "currency", currency: "USD" });
  const selectedSource = sources.find((source) => source.id === sourceId);
  const localStorageMissing = engine?.missing.includes("BLOB_READ_WRITE_TOKEN") === true;

  async function downloadLocalBrief() {
    if (!sourceId) return;
    setBusy(true); setError(null);
    try {
      const query = new URLSearchParams({ profileId, sourceVariantId: sourceId });
      const preset = DURATION_PRESETS[effectiveDuration];
      if (preset?.minSeconds && preset.maxSeconds) {
        query.set("minSeconds", String(preset.minSeconds));
        query.set("maxSeconds", String(preset.maxSeconds));
      }
      const result = await api("/api/render/local-brief?" + query.toString());
      if (!result.ok || result.body.version !== 1) {
        setError("Non è stato possibile scaricare il brief per il PC.");
        return;
      }
      const url = URL.createObjectURL(new Blob([JSON.stringify(result.body, null, 2)], { type: "application/json" }));
      const link = document.createElement("a");
      link.href = url;
      link.download = "autoposter-reel.json";
      link.hidden = true;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch {
      setError("Download del brief non riuscito. Controlla la connessione e riprova.");
    } finally {
      setBusy(false);
    }
  }

  async function addLocalReel() {
    if (!sourceId || !reelFile) return;
    if (!/\.mp4$/i.test(reelFile.name) || reelFile.size < 1 || reelFile.size > 100_000_000) {
      setError("Scegli un file MP4 fino a 100 MB.");
      return;
    }
    let upload = localUpload.current;
    if (!upload || upload.profileId !== profileId || upload.sourceId !== sourceId || upload.file !== reelFile) {
      upload = { profileId, sourceId, file: reelFile, id: crypto.randomUUID(), uploaded: false };
      localUpload.current = upload;
    }
    setBusy(true);
    setError(null);
    setLocalNotice(null);
    const payload = JSON.stringify({ profileId, sourceVariantId: sourceId, importId: upload.id });
    try {
      if (!upload.uploaded) {
        const token = await authenticatedApiToken();
        await uploadPresigned(`reels/${profileId}/local/${sourceId}/${upload.id}/video.mp4`, reelFile, {
          access: "public", contentType: "video/mp4", multipart: reelFile.size > 50_000_000,
          handleUploadUrl: "/api/render/local-import/upload", clientPayload: payload,
          headers: { authorization: `Bearer ${token}` },
        });
        upload.uploaded = true;
      }
      const completed = await api("/api/render/local-import/complete", { method: "POST", body: payload });
      if (!completed.ok) {
        const code = String(completed.body.error ?? "");
        if (code === "LOCAL_REEL_UPLOAD_MISSING" || code === "LOCAL_REEL_INVALID_MEDIA" ||
            code === "LOCAL_REEL_INVALID_AUDIO" || code === "REEL_VOICE_PAUSE_TOO_LONG") localUpload.current = null;
        throw new Error(errorMessage(code));
      }
      if (currentProfile.current === profileId) {
        setLocalNotice("Reel importato e pronto in Revisione.");
        setReelFile(null);
      }
    } catch (reason) {
      if (currentProfile.current === profileId) setError(upload.uploaded && reason instanceof Error ? reason.message : "Caricamento non riuscito. Riprova.");
    } finally { setBusy(false); }
  }

  async function createReel(dryRun = false) {
    if (!sourceId || ((cinematic || designed) && !approvedMaxCostUsd)) return;
    setBusy(true); setError(null); setEnqueueNotice(null);
    const preset = DURATION_PRESETS[effectiveDuration];
    const duration = preset?.minSeconds && preset.maxSeconds ? { minSeconds: preset.minSeconds, maxSeconds: preset.maxSeconds } : undefined;
    const avatar = reelKind === "REEL_AVATAR";
    const designMode = designed ? useVoiceComparison ? "COMPARE" : "OPENAI" : undefined;
    const key = `post-automatici:reel:${profileId}:${sourceId}:${reelKind}:${effectiveDuration}:${designMode ?? ""}`;
    let requestId = pendingEnqueues.current.get(key);
    try { requestId ??= sessionStorage.getItem(key) ?? undefined; } catch { /* in-memory retry remains available */ }
    requestId ??= crypto.randomUUID();
    pendingEnqueues.current.set(key, requestId);
    try { sessionStorage.setItem(key, requestId); } catch { /* in-memory retry remains available */ }
    const forgetAttempt = () => {
      pendingEnqueues.current.delete(key);
      try { sessionStorage.removeItem(key); } catch { /* storage may be unavailable */ }
    };
    try {
      const result = await api("/api/render/enqueue", { method: "POST", body: JSON.stringify({
        profileId, sourceVariantId: sourceId, requestId, dryRun: avatar ? true : dryRun, duration,
        ...(avatar ? { kind: "REEL_AVATAR" } : {}), ...(cinematic ? { cinematic: true, approvedMaxCostUsd } : {}),
        ...(designed ? { designMode, approvedMaxCostUsd } : {}),
      }) });
      if (!result.ok) {
        if (result.status >= 500) throw new Error("REEL_ENQUEUE_UNCONFIRMED");
        forgetAttempt();
        const code = String(result.body.error ?? "");
        const detailed = /^(IDENTITY_|AVATAR_|REEL_CINEMATIC_|CAPABILITY_|AI_BUDGET_)/.test(code);
        setError(code === "REEL_QUEUE_FULL" ? "Ci sono già 3 Reel in lavorazione per questa attività." : code === "REEL_SOURCE_NOT_ELIGIBLE" ? "Il contenuto scelto non ha un testo sufficiente per un Reel." : code === "REEL_ENGINE_NOT_CONFIGURED" ? "Il motore Reel non è ancora configurato." : code === "REEL_DRY_RUN_NOT_ALLOWED" ? "L'anteprima simulata dell'avatar è disponibile solo nell'ambiente di test." : detailed ? errorMessage(code) : "Avvio del Reel non riuscito. Riprova.");
        return;
      }
      if (typeof result.body.jobId !== "string" || !result.body.jobId) throw new Error("REEL_ENQUEUE_UNCONFIRMED");
      forgetAttempt();
      setEnqueueNotice(result.body.created === false ? "Richiesta già ricevuta. Trovi il Reel negli ultimi lavori." : "Richiesta ricevuta. Segui il risultato negli ultimi Reel.");
      await refresh().catch(() => undefined);
    } catch {
      setError("Conferma di avvio non ricevuta. Riprova: verrà verificata la stessa richiesta.");
    } finally {
      setBusy(false);
    }
  }

  async function startVoiceTrial(jobId: string, coral = false) {
    setBusy(true); setError(null); setEnqueueNotice(null);
    try {
      const path = coral ? "coral-trial" : "voice-trial";
      const result = await api(`/api/render/${path}`, { method: "POST", body: JSON.stringify({ profileId, jobId, approvedMaxCostUsd: coral ? 0.16 : 0.12 }) });
      if (!result.ok) throw new Error(errorMessage(String(result.body.error ?? "")));
      setEnqueueNotice(result.body.created === false ? "La prova è già negli ultimi Reel." : "Prova avviata sul copione originale. Troverai il confronto in Revisione.");
      await refresh().catch(() => undefined);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Avvio della prova non riuscito. Riprova.");
    } finally { setBusy(false); }
  }

  async function recoverJob(jobId: string, step: "audio-level" | "voice" | "voice-audio" | "clips" | "review" | "resume") {
    setBusy(true); setError(null); setEnqueueNotice(null);
    try {
      const path = step === "resume" ? "resume" : `recover-${step}`;
      const result = await api(`/api/render/${path}`, { method: "POST", body: JSON.stringify({ profileId, jobId }) });
      if (!result.ok) throw new Error("REEL_VOICE_RECOVERY_UNAVAILABLE");
      setEnqueueNotice(step === "voice" ? "Il Reel riparte dalla voce italiana. Il copione e il tetto di spesa restano quelli del lavoro originale."
        : step === "voice-audio" ? "Il sito adatta la traccia Realtime già generata e riprende il confronto con Sara."
        : step === "audio-level" ? "Il sito regola il volume del Reel già montato e ripete il controllo tecnico."
        : step === "clips" ? "Il Reel riparte dalle clip. Il sistema riusa quelle già richieste e genera le altre una alla volta."
          : step === "resume" ? "L’elaborazione riprende dallo stesso punto, con il tetto di spesa originale."
            : "Il video è già montato. Sto completando il salvataggio in Revisione.");
      await refresh().catch(() => undefined);
    } catch {
      setError("Non è stato possibile riprendere il Reel. Aggiorna gli ultimi Reel per vedere lo stato.");
    } finally { setBusy(false); }
  }

  return <section id="reel-studio" className="panel reel-studio" aria-labelledby="reel-studio-title">
    <header className="reel-studio-header">
      <Clapperboard size={22} aria-hidden="true" />
      <div>
        <p className="eyebrow">Reel · video 9:16</p>
        <h2 id="reel-studio-title">Trasforma un contenuto in Reel</h2>
        <p>Parti da un post, una storia o un carosello già salvato. Monta il video sul PC oppure scegli la generazione con clip AI, quando disponibile.</p>
      </div>
    </header>

    {engine && !engine.ready && <div className="reel-config-state" role="status">
      <TriangleAlert size={16} aria-hidden="true" />
      <span>{engine.unavailable ? "Stato della generazione AI non disponibile. Puoi ancora scaricare il brief per il PC." :
        `Generazione AI da configurare${engine.missing.length ? `: ${engine.missing.map((key) => MISSING_LABEL[key] ?? key).join(", ")}` : ""}. Il brief per il PC è disponibile.`}</span>
    </div>}
    {engine?.ready && !engine.designQuote && !defaultCinematicDuration && <p className="field-help reel-feedback" role="status">La generazione online è indisponibile per il piano o il limite mensile di questa attività. Puoi importare un MP4.</p>}

    <div className="reel-create-row">
      <label>Contenuto di partenza
        <select value={sourceId} onChange={(event) => { setSourceId(event.target.value); setReelFile(null); setLocalNotice(null); setEnqueueNotice(null); }} disabled={busy || sourcesState !== "ready" || !sources.length || (!local && !engine?.ready)}>
          <option value="">Scegli un contenuto…</option>
          {sources.map((source) => <option key={source.id} value={source.id}>{source.provider} · {source.format} · {(source.hook ?? "Senza hook").slice(0, 70)}</option>)}
        </select>
      </label>
      <label>Come vuoi creare il video?
        <select value={reelKind} onChange={(event) => { setSelectedMode(event.target.value as ReelMode); setError(null); setEnqueueNotice(null); }} disabled={busy}>
          <option value="DESIGN" disabled={!engine?.designQuote}>Grafica animata · OpenAI e Remotion</option>
          <option value="LOCAL">Montaggio sul PC</option>
          {defaultCinematicDuration && <option value="CINEMATIC" disabled={!engine?.ready}>Clip video generative</option>}
          {engine?.dryRunAvailable && <option value="REEL_FACELESS" disabled={!engine?.ready}>Prova tecnica a costo zero</option>}
          <option value="REEL_AVATAR" disabled={!engine?.ready || !avatarReady || !engine?.dryRunAvailable}>Con il mio avatar · anteprima simulata{avatarReady ? "" : " (configura l'avatar)"}</option>
        </select>
      </label>
      <label>Durata
        <select value={effectiveDuration} onChange={(event) => setDurationKey(event.target.value)} disabled={busy || designed || (!local && !engine?.ready) || (cinematic && !defaultCinematicDuration)}>
          {Object.entries(DURATION_PRESETS).filter(([key]) => designed ? key === designDuration : cinematic ? quotes?.[key] : key !== "30-30").map(([key, preset]) => <option key={key || "default"} value={key}>{preset.label}</option>)}
        </select>
      </label>
      {local ? <button className="primary-button" type="button" onClick={() => void downloadLocalBrief()} disabled={!sourceId || sourcesState !== "ready" || busy}>
        {busy ? <LoaderCircle className="spin" size={16} /> : <Clapperboard size={16} />} Scarica brief per il PC
      </button> : <button className="primary-button" type="button" onClick={() => void createReel(reelKind === "REEL_FACELESS")} disabled={!engine?.ready || !sourceId || sourcesState !== "ready" || busy || ((cinematic || designed) && !approvedMaxCostUsd)}>
        {busy ? <LoaderCircle className="spin" size={16} /> : <Clapperboard size={16} />} {cinematic || designed ? `Genera Reel · max ${costLabel ?? "—"}` : reelKind === "REEL_AVATAR" ? "Crea anteprima avatar" : "Avvia prova a secco"}
      </button>}
    </div>
    {selectedSource?.hook && <p className="reel-selected-source"><strong>Contenuto scelto</strong><span>{selectedSource.hook}</span></p>}
    {sourcesState === "loading" && <p className="field-help reel-feedback" role="status">Cerco i contenuti di questa attività…</p>}
    {sourcesState === "ready" && !sources.length && <p className="field-help reel-feedback">Salva un post, una storia o un carosello nelle Revisioni per usarlo come base del Reel.</p>}
    {sourcesState === "failed" && <div className="reel-config-state" role="alert">
      <span>Non ho potuto caricare i contenuti di questa attività.</span>
      <button type="button" className="secondary-button" onClick={() => void loadSources()}>Riprova</button>
    </div>}
    {local && <div className="reel-local-import">
      <div><h3>Carica il video che hai montato</h3><p className="field-help">Esporta il brief con testo, piano e brand senza costi di generazione. {localStorageMissing ? "Per caricare un MP4, l’archivio video va configurato." : "Quando il montaggio è pronto sul PC, carica qui l’MP4 per mandarlo in Revisione."}</p></div>
      <label>File del Reel
        <input key={`${profileId}:${sourceId}`} aria-label="File MP4 del Reel" type="file" accept=".mp4,video/mp4" disabled={busy || !sourceId || localStorageMissing}
          onChange={event => { setReelFile(event.target.files?.[0] ?? null); setLocalNotice(null); }} />
      </label>
      <button className="secondary-button" type="button" onClick={() => void addLocalReel()} disabled={busy || !sourceId || !reelFile || localStorageMissing}>
        {busy ? "Elaborazione…" : "Carica MP4 in Revisione"}
      </button>
      {localNotice && <p role="status">{localNotice} <NavLink to="/app/approvazioni">Apri Revisioni</NavLink></p>}
    </div>}
    {cinematic && <p className="field-help reel-feedback">L’animazione segue lo stile del brand anche nei prossimi Reel. Il tetto include animazioni, voce e sceneggiatura.</p>}
    {designed && <>
      {engine?.designNarrator === "SARA" && <p className="field-help reel-feedback">Voce predefinita · Sara</p>}
      <label className="field-help reel-feedback">
        <input type="checkbox" checked={useVoiceComparison} onChange={(event) => setCompareSara(event.target.checked)} disabled={busy || engine?.designRealtimeAvailable === false}/>
        Prova la voce italiana Cedar e confrontala con Sara in Revisione.
      </label>
    </>}
    {enqueueNotice && <p className="reel-request-confirmed" role="status">{enqueueNotice}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}

    <div className="reel-job-list">
      <div className="reel-job-list-head"><h3>Ultimi Reel</h3><button className="secondary-button" type="button" onClick={() => {
        void refresh().catch(() => setError("Non ho potuto aggiornare gli ultimi Reel. Riprova."));
        void loadSources();
      }}><RefreshCcw size={13} aria-hidden="true" /> Aggiorna</button></div>
      {!jobs.length && <p className="field-help">Nessun Reel ancora creato per questa attività.</p>}
      {jobs.map((job) => <article className={`reel-job reel-job-${job.state.toLowerCase()}`} key={job.id}>
        <header>
          <strong>{job.kind === "REEL_AVATAR" ? (job.dry_run ? "Avatar · anteprima simulata · " : "Avatar · ") : job.cinematic ? "Cinematografico · " : ""}{job.dry_run && job.kind !== "REEL_AVATAR" && !(job.title ?? "").startsWith("Prova a secco") ? "Prova a secco · " : ""}{job.title || job.hook || "Reel"}</strong>
          <span className="reel-job-state">{STATE_LABEL[job.state]}</span>
        </header>
        {(job.state === "QUEUED" || job.state === "RUNNING") && <div className="reel-progress" role="progressbar" aria-valuemin={0} aria-valuemax={job.steps_total} aria-valuenow={job.steps_completed} aria-label="Avanzamento Reel">
          <div className="reel-progress-bar"><span style={{ width: `${(job.steps_completed / job.steps_total) * 100}%` }} /></div>
          <small>Step {Math.min(job.steps_completed + 1, job.steps_total)} di {job.steps_total} · {STEP_LABEL[job.step] ?? job.step}</small>
        </div>}
        {job.voice_trial && <p>{job.design_narrator === "CORAL" ? "Prova Coral e Sara" : "Prova OpenAI Realtime e Sara"}</p>}
        {(job.state === "FAILED" || job.state === "BLOCKED") && <p className="manual-warning">{errorMessage(job.last_error_code)}</p>}
        {job.video_url && <ReelVideo className="reel-player" profileId={profileId} src={job.video_url} poster={job.cover_url} />}
        <footer>
          <small>{new Date(job.created_at).toLocaleString("it-IT", { dateStyle: "short", timeStyle: "short" })}{job.duration_seconds ? ` · ${job.duration_seconds.toFixed(1)} s` : ""} · {job.design_mode ? "API OpenAI" : job.cinematic ? "costo stimato" : "costo"} {job.cost_usd.toFixed(job.design_mode ? 4 : 2)} $</small>
          {job.state === "READY_FOR_REVIEW" && <NavLink className="secondary-button" to="/app/approvazioni">Rivedi e approva</NavLink>}
          {job.audio_level_repair_available && <button type="button" className="secondary-button" disabled={busy || !engine?.ready} onClick={() => void recoverJob(job.id, "audio-level")}>Regola il volume e riprendi</button>}
          {job.voice_trial_available && <button type="button" className="secondary-button" disabled={busy || !engine?.ready} onClick={() => void startVoiceTrial(job.id)}>Prova OpenAI Realtime · max 0,12 USD</button>}
          {job.coral_trial_available && <button type="button" className="secondary-button" disabled={busy || !engine?.ready} onClick={() => void startVoiceTrial(job.id, true)}>Prova Coral sullo stesso Reel · max 0,16 USD</button>}
          {((job.state === "QUEUED" && job.steps_completed > 0) || job.render_lease_expired) &&
            <button type="button" className="secondary-button" disabled={busy || !engine?.ready} onClick={() => void recoverJob(job.id, "resume")}>Continua elaborazione</button>}
          {job.state === "FAILED" && job.cinematic && (/^REEL_SARA_HTTP_(401|403|404)$/.test(job.last_error_code ?? "") ||
            (job.last_error_code === "REEL_VOICE_TOO_LONG" && !job.voice_timing_retry_exhausted)) &&
            <button type="button" className="secondary-button" disabled={busy || !engine?.ready} onClick={() => void recoverJob(job.id, "voice")}>{job.last_error_code === "REEL_VOICE_TOO_LONG" ? "Riprova con voce più breve" : "Riprendi con voce alternativa"}</button>}
          {job.voice_trial_fit_available && <button type="button" className="secondary-button" disabled={busy || !engine?.ready} onClick={() => void recoverJob(job.id, "voice-audio")}>Adatta la traccia Realtime già generata</button>}
          {job.state === "FAILED" && job.design_mode && !job.voice_trial_fit_available && !job.voice_timing_retry_exhausted && (/^REEL_VOICE_(TOO_LONG|TOO_SHORT|PAUSE_TOO_LONG)$/.test(job.last_error_code ?? "") || ((job.voice_trial || job.design_narrator === "ITALIAN") && job.last_error_code === "REEL_VOICE_SCRIPT_MISMATCH")) &&
            <button type="button" className="secondary-button" disabled={busy || !engine?.ready} onClick={() => void recoverJob(job.id, "voice")}>{job.last_error_code === "REEL_VOICE_SCRIPT_MISMATCH" ? "Riprova lo stesso copione" : job.design_narrator === "ITALIAN" || job.design_narrator === "CORAL" ? "Adatta il ritmo della voce" : "Adatta la voce a 30 secondi"}</button>}
          {job.state === "FAILED" && job.cinematic && /^(REEL_WAVESPEED_HTTP_429|REEL_CINEMATIC_MEDIA_HOST_UNTRUSTED)$/.test(job.last_error_code ?? "") && !job.clip_retry_exhausted &&
            <button type="button" className="secondary-button" disabled={busy || !engine?.ready} onClick={() => void recoverJob(job.id, "clips")}>Riprendi le clip</button>}
          {job.state === "FAILED" && job.step === "DONE" && job.last_error_code === "REEL_SARA_REQUIRED" &&
            <button type="button" className="secondary-button" disabled={busy || !engine?.ready} onClick={() => void recoverJob(job.id, "review")}>Completa il salvataggio in Revisione</button>}
        </footer>
      </article>)}
    </div>
  </section>;
}
