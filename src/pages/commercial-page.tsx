import { useEffect, useState, type FormEvent } from "react";
import { ArrowDown, ArrowRight, CalendarDays, Check, CheckCircle2, FileText, Globe2, Layers3, Send } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { authenticatedApiToken } from "../lib/auth-token";
import { isPlanKey, monthlyPrice, plans, type MonthlyPrices } from "../features/billing/plans";
import { clearPurchase, selectPurchase } from "../features/billing/purchase-intent";
import "./commercial-page.css";

type Catalog = { mode: "test" | "live" | null; prices: MonthlyPrices };
type Subscription = { active: boolean; canManage: boolean; existingWorkspace: boolean; plan: string | null; requestedQuote: boolean; offerCents: number | null };
const emptyCatalog: Catalog = { mode: null, prices: {} };

function useCatalog() {
  const [catalog, setCatalog] = useState(emptyCatalog);
  useEffect(() => {
    const request = new AbortController();
    void fetch("/api/billing?action=catalog", { signal: request.signal })
      .then(async (response) => { if (response.ok) setCatalog(await response.json() as Catalog); })
      .catch(() => undefined);
    return () => request.abort();
  }, []);
  return catalog;
}

export function CommercialPage() {
  const catalog = useCatalog();
  useEffect(() => {
    const previous = document.title;
    document.title = "Piano Social | Pianifica, rivedi e organizza i tuoi contenuti";
    return () => { document.title = previous; };
  }, []);
  return <main className="commercial-page">
    <header className="commercial-header commercial-frame">
      <a className="commercial-logo" href="#inizio"><span><Send size={20} aria-hidden="true" /></span>Piano Social</a>
      <nav aria-label="Navigazione del servizio"><a href="#come-funziona">Come funziona</a><a href="#piani">Piani</a><Link to="/login" onClick={clearPurchase}>Accedi</Link></nav>
    </header>
    <section className="commercial-hero commercial-frame" id="inizio">
      <div>
        <h1>Un piano per i social.<br /><em>Spazio per la tua voce.</em></h1>
        <p>Collega il sito e i tuoi social, definisci cosa vuoi raccontare e prepara un piano editoriale con l’AI. Rivedi le bozze e organizza le uscite dal calendario.</p>
        <a className="commercial-button" href="#piani">Confronta i piani <ArrowDown size={17} aria-hidden="true" /></a>
      </div>
      <figure className="commercial-example" aria-label="Esempio illustrativo di un flusso editoriale">
        <figcaption>Esempio di piano editoriale</figcaption>
        <div className="commercial-example-heading"><div><span>Studio di architettura</span><strong>La prossima settimana</strong></div><CalendarDays size={23} aria-hidden="true" /></div>
        <ul>
          <li><span><FileText size={17} aria-hidden="true" /></span><div><strong>Dal primo schizzo al progetto</strong><small>LinkedIn · Post</small></div><small>Bozza</small></li>
          <li><span><Layers3 size={17} aria-hidden="true" /></span><div><strong>Una stanza, tre materiali</strong><small>Instagram · Carosello</small></div><small>In revisione</small></li>
          <li><span><CalendarDays size={17} aria-hidden="true" /></span><div><strong>Visita allo studio</strong><small>Facebook · Post</small></div><small>In calendario</small></li>
        </ul>
      </figure>
    </section>
    <section className="commercial-process commercial-frame" id="come-funziona">
      <h2>Dal tuo sito al calendario.</h2>
      <div className="commercial-steps">
        <article><Globe2 aria-hidden="true" /><h3>Configura il profilo</h3><p>Aggiungi il tuo sito, il brand e gli account social compatibili. Ogni attività ha il suo spazio.</p></article>
        <article><FileText aria-hidden="true" /><h3>Rivedi le proposte</h3><p>Parti dai temi del piano editoriale, prepara testi e immagini e controlla ogni contenuto in Revisione.</p></article>
        <article><CalendarDays aria-hidden="true" /><h3>Organizza le uscite</h3><p>Metti i contenuti approvati in calendario e consulta i risultati quando il canale restituisce le metriche.</p></article>
      </div>
    </section>
    <section className="commercial-pricing commercial-frame" id="piani">
      <h2>Tre piani mensili.</h2>
      <p>Ogni piano include brand, piano editoriale, revisione e calendario. Le generazioni indicate sono mensili per attività.</p>
      {catalog.mode === "test" && <p className="commercial-preview-note">Ambiente di prova Stripe. I checkout non addebitano denaro.</p>}
      <div className="commercial-plans">
        {plans.map((plan) => {
          const price = catalog.prices[plan.key];
          return <article className={plan.key === "crescita" ? "commercial-plan commercial-plan-featured" : "commercial-plan"} key={plan.key}>
            <h3>{plan.name}</h3><p>{plan.description}</p>
            <div className="commercial-price">{price ? <><strong>{monthlyPrice(price)}</strong><span>al mese</span></> : <strong className="commercial-price-pending">Prezzo in definizione</strong>}</div>
            <ul>
              <li><Check size={16} aria-hidden="true" />{plan.profiles === 1 ? "1 attività" : `Fino a ${plan.profiles} attività`}</li>
              <li><Check size={16} aria-hidden="true" />{plan.texts} generazioni di testo</li>
              <li><Check size={16} aria-hidden="true" />{plan.images} generazioni di immagini</li>
            </ul>
            {price ? <Link className="commercial-button" to={`/abbonamento?piano=${plan.key}`} onClick={() => selectPurchase(plan.key)}>Scegli {plan.name} <ArrowRight size={16} aria-hidden="true" /></Link>
              : <span className="commercial-plan-status">Apertura abbonamenti in preparazione</span>}
          </article>;
        })}
      </div>
      <aside className="commercial-custom"><div><h3>Su misura</h3><p>Raccontaci quanti brand gestisci e quali servizi ti servono per ricevere un preventivo personalizzato.</p></div><Link className="commercial-button" to="/abbonamento?piano=su-misura" onClick={() => selectPurchase("su-misura")}>Richiedi un preventivo <ArrowRight size={16} aria-hidden="true" /></Link></aside>
    </section>
    <footer className="commercial-footer commercial-frame"><strong>Piano Social</strong><nav aria-label="Informazioni legali"><Link to="/privacy">Privacy</Link><Link to="/termini">Termini</Link><Link to="/login" onClick={clearPurchase}>Accedi</Link></nav></footer>
  </main>;
}

const billingErrors: Record<string, string> = {
  BILLING_UNAVAILABLE: "Il servizio di pagamento è in preparazione.",
  PLAN_UNAVAILABLE: "Il piano selezionato non è acquistabile al momento.",
  USE_BILLING_PORTAL: "Hai già un abbonamento associato a questo account. Gestiscilo dal portale Stripe.",
  WORKSPACE_ALREADY_EXISTS: "Questo account ha già uno spazio Autoposter. Usa un account dedicato al nuovo abbonamento.",
  CHECKOUT_ALREADY_OPEN: "Hai un checkout aperto per un altro piano. Riapri quel piano o riprova dopo la scadenza.",
  QUOTE_BRIEF_INVALID: "Descrivi la richiesta in almeno 20 caratteri.",
};

async function billingRequest<T>(action: string, payload?: object): Promise<T> {
  const token = await authenticatedApiToken();
  const response = await fetch(`/api/billing?action=${action}`, {
    method: payload ? "POST" : "GET",
    headers: { authorization: `Bearer ${token}`, ...(payload ? { "content-type": "application/json" } : {}) },
    body: payload ? JSON.stringify(payload) : undefined,
  });
  const result = await response.json() as T & { error?: string };
  if (!response.ok) throw new Error(billingErrors[result.error ?? ""] ?? "L’operazione non è riuscita. Riprova.");
  return result;
}

export function PurchasePage() {
  const [params] = useSearchParams();
  const selected = params.get("piano");
  const plan = plans.find((item) => item.key === selected);
  const returning = params.get("esito") === "ritorno";
  const custom = selected === "su-misura";
  const catalog = useCatalog();
  const [subscription, setSubscription] = useState<Subscription | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [brief, setBrief] = useState("");
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    clearPurchase();
    let active = true;
    let timer: number | undefined;
    const refresh = () => void billingRequest<Subscription>("status")
      .then((result) => {
        if (!active) return;
        setSubscription(result);
        if (result.active) {
          window.clearInterval(timer);
          if (returning) setError("");
        }
      })
      .catch(() => { if (active && returning) setError("Impossibile verificare il pagamento. Riprova tra poco."); });
    refresh();
    if (returning) timer = window.setInterval(refresh, 4000);
    return () => { active = false; window.clearInterval(timer); };
  }, [returning]);

  async function submit(action: "checkout" | "portal" | "quote", payload: object) {
    setBusy(true);
    setError("");
    try {
      const { url, saved } = await billingRequest<{ url?: string; saved?: boolean }>(action, payload);
      if (url) window.location.assign(url);
      if (saved) setSaved(true);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "L’operazione non è riuscita.");
    } finally { setBusy(false); }
  }

  const price = isPlanKey(selected) ? catalog.prices[selected] : undefined;
  return <main className="commercial-purchase">
    <section className="commercial-purchase-card">
      <Link to="/servizio#piani" className="commercial-back">← Torna ai piani</Link>
      <h1>{custom ? "Preventivo su misura" : plan?.name ?? "Il tuo abbonamento"}</h1>
      {custom ? subscription?.offerCents && !subscription.canManage && !subscription.existingWorkspace
        ? <><p>Il tuo preventivo è di {monthlyPrice(subscription.offerCents)} al mese.</p><button className="commercial-button" disabled={busy} onClick={() => void submit("checkout", { plan: "su-misura" })}>Accetta e continua su Stripe <ArrowRight size={16} aria-hidden="true" /></button></>
        : saved || subscription?.requestedQuote ? <p className="save-success" role="status"><CheckCircle2 size={17} aria-hidden="true" /> Richiesta salvata. Il preventivo comparirà qui dopo la revisione.</p>
        : <form className="auth-form" onSubmit={(event: FormEvent) => { event.preventDefault(); void submit("quote", { brief }); }}>
          <label>Di cosa hai bisogno?<textarea minLength={20} maxLength={2000} required rows={6} value={brief} onChange={(event) => setBrief(event.target.value)} placeholder="Numero di attività, canali, frequenza e supporto desiderato" /></label>
          <button className="commercial-button" disabled={busy} type="submit">{busy ? "Salvataggio…" : "Invia richiesta"}</button>
        </form>
        : <>
          {subscription?.active ? <><p className="save-success">Abbonamento attivo. Puoi creare il profilo e collegare sito e social.</p><Link className="commercial-button" to="/onboarding">Configura il profilo <ArrowRight size={16} aria-hidden="true" /></Link></>
            : returning ? <p role="status">Attendo la conferma di Stripe. Il profilo sarà disponibile dopo la verifica del pagamento.</p>
              : plan && price && !subscription?.existingWorkspace && !subscription?.canManage
                ? <><p>{monthlyPrice(price)} al mese. Pagamento ricorrente gestito da Stripe.</p><button className="commercial-button" disabled={busy} onClick={() => void submit("checkout", { plan: plan.key })}>{busy ? "Apertura…" : "Continua su Stripe"} <ArrowRight size={16} aria-hidden="true" /></button></>
                : <p>{subscription?.existingWorkspace ? "Questo account ha già uno spazio Autoposter." : "Consulta i piani per scegliere il tuo abbonamento."}</p>}
          {subscription?.canManage && <button className="secondary-button commercial-portal" disabled={busy} onClick={() => void submit("portal", {})}>Gestisci abbonamento</button>}
        </>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </section>
  </main>;
}
