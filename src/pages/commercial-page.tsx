import { useEffect, useState, type FormEvent } from "react";
import { ArrowDown, ArrowRight, CalendarDays, Check, CheckCircle2, Facebook, FileText, Instagram, Linkedin, MapPin, Send } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";
import { authenticatedApiToken } from "../lib/auth-token";
import { isPlanKey, monthlyPrice, plans, type MonthlyPrices } from "../features/billing/plans";
import { clearPurchase, selectPurchase } from "../features/billing/purchase-intent";
import { CommercialStoryDemo, CommercialWeekPreview } from "./commercial-story-demo";
import "./commercial-page.css";

type Catalog = { mode: "test" | "live" | null; prices: MonthlyPrices };
type Subscription = { active: boolean; canManage: boolean; existingWorkspace: boolean; plan: string | null; requestedQuote: boolean; offerCents: number | null };
const emptyCatalog: Catalog = { mode: null, prices: {} };

const productSteps = [
  {
    label: "Piano editoriale",
    title: "Un brief diventa un piano.",
    description: "Indichi chi sei, chi vuoi raggiungere e i temi da trattare. Per Studio Marea, un sopralluogo alle 16:00 diventa un carosello prima e dopo, una storia con sondaggio e un racconto sul metodo di lavoro.",
    outcome: "Per ogni uscita trovi argomento, canale, formato e obiettivo.",
    image: "/piano-social/piano.webp",
    height: 818,
    alt: "Piano editoriale di Studio Marea in Autoposter con argomenti per Instagram, LinkedIn e Facebook",
    icon: FileText,
  },
  {
    label: "Revisione",
    title: "Rivedi il contenuto intero.",
    description: "Rileggi l’apertura, il testo, l’invito all’azione e il visual, quando previsto. Se un passaggio suona generico, puoi riscriverlo o chiedere una revisione.",
    outcome: "Approvi la versione che hai controllato.",
    image: "/piano-social/revisione.webp",
    height: 628,
    alt: "Post Facebook «A casa tua, a che ora sposti la sedia?» in Revisione con apertura, testo e invito all’azione",
    icon: CheckCircle2,
  },
  {
    label: "Calendario",
    title: "Dai una data ai contenuti approvati.",
    description: "Scegli giorno, orario e account dal calendario. Controlli lo stato di ogni uscita e, dopo la pubblicazione, leggi le metriche messe a disposizione dal canale.",
    outcome: "Sai che cosa deve uscire e quali contenuti richiedono attenzione.",
    image: "/piano-social/calendario.webp",
    height: 594,
    alt: "Il post Facebook «A casa tua, a che ora sposti la sedia?» nel calendario di Autoposter, programmato in simulazione",
    icon: CalendarDays,
  },
] as const;

const commonQuestions = [
  { title: "Posso usarlo se non ho un sito?", body: "Sì. Nel brief puoi descrivere cosa fai, riportare esempi di lavori, indicare il tono e scegliere i temi da raccontare. Quando colleghi un sito, puoi usare le sue informazioni per aggiungere servizi e progetti al piano." },
  { title: "Cosa ricevo per un singolo contenuto?", body: "Una proposta per il canale scelto con testo completo, invito all’azione quando utile e visual per i formati che lo prevedono. In Revisione puoi modificare la proposta e approvarla per il calendario." },
  { title: "Posso dare a LinkedIn una voce diversa?", body: "Sì. Nel brief indica cosa vuoi raccontare sul profilo personale, come vuoi scrivere e quali argomenti escludere. Prima di programmare un post puoi rileggerlo e modificarlo in Revisione." },
  { title: "Cosa succede dopo l’abbonamento?", body: "Dopo la conferma del pagamento puoi creare le attività incluse nel piano. Per ciascuna configuri sito, identità visiva e account social. Le connessioni e le funzioni di pubblicazione dipendono dalle autorizzazioni dei canali." },
  { title: "Dove vedo pubblicazioni e risultati?", body: "Nel calendario trovi le uscite programmate e il loro stato. In Analytics compaiono i risultati che la piattaforma restituisce per il formato e l’account collegato." },
  { title: "Come si gestisce il rinnovo?", body: "I piani prevedono un canone mensile. Quando gli abbonamenti saranno aperti, potrai gestire metodo di pagamento e cancellazione dal portale Stripe." },
] as const;

const planExamples = {
  essenziale: "Per un professionista o un’attività che vuole seguire i propri canali da un solo calendario.",
  crescita: "Per chi segue più attività e vuole tenere separati tono, contenuti e approvazioni.",
  studio: "Per uno studio o un’agenzia che gestisce più clienti, ciascuno con il suo brand e calendario.",
} as const;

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
  const [activeStep, setActiveStep] = useState(0);
  const step = productSteps[activeStep];
  const hasPrices = Object.keys(catalog.prices).length > 0;
  useEffect(() => {
    const previous = document.title;
    document.title = "Piano Social | Pianifica, rivedi e organizza i tuoi contenuti";
    return () => { document.title = previous; };
  }, []);
  return <main className="commercial-page">
    <div className="commercial-intro">
      <header className="commercial-header commercial-frame">
        <a className="commercial-logo" href="#inizio"><span><Send size={20} aria-hidden="true" /></span>Piano Social</a>
        <nav aria-label="Navigazione del servizio"><a href="#prova">Esempi</a><a href="#come-funziona">Il prodotto</a><a href="#piani">Piani</a><Link className="commercial-login" to="/login" onClick={clearPurchase}>Accedi <ArrowRight size={14} aria-hidden="true" /></Link></nav>
      </header>
      <section className="commercial-hero commercial-frame" id="inizio" aria-labelledby="commercial-hero-title">
        <div className="commercial-hero-copy">
          <p className="commercial-hero-category">Piano editoriale e contenuti social</p>
          <h1 id="commercial-hero-title">La tua settimana <em>sui social.</em></h1>
          <p>Parti dal tuo sito o da un brief. Crea con l’AI un piano editoriale con testi completi e visual per i tuoi canali. Scegli cosa approvare e quando pubblicarlo.</p>
          <div className="commercial-hero-actions">
            <a className="commercial-button" href="#prova">Prova la demo <ArrowDown size={17} aria-hidden="true" /></a>
            <a href="#piani">Vedi i piani <ArrowRight size={16} aria-hidden="true" /></a>
          </div>
        </div>
        <CommercialWeekPreview />
      </section>
    </div>
    <div className="commercial-channels commercial-frame" aria-label="Canali supportati">
      <span>Canali supportati</span>
      <ul>
        <li><Instagram size={19} aria-hidden="true" /> Instagram</li>
        <li><Facebook size={19} aria-hidden="true" /> Facebook</li>
        <li><Linkedin size={19} aria-hidden="true" /> LinkedIn</li>
        <li><MapPin size={19} aria-hidden="true" /> Google Business Profile</li>
      </ul>
    </div>
    <CommercialStoryDemo />
    <section className="commercial-process commercial-frame" id="come-funziona" aria-labelledby="product-heading">
      <header className="commercial-section-head">
        <h2 id="product-heading">Dal brief al calendario.</h2>
        <p>Guarda come passi dal piano editoriale al post approvato nelle schermate di Autoposter.</p>
      </header>
      <div className="commercial-walkthrough">
        <div className="commercial-walkthrough-controls" role="group" aria-label="Scegli la schermata del prodotto">
          {productSteps.map(({ label, icon: Icon }, index) => <button key={label} type="button" aria-pressed={index === activeStep} aria-controls="commercial-product-preview" onClick={() => setActiveStep(index)}>
            <Icon size={18} aria-hidden="true" /> {label}
          </button>)}
        </div>
        <div className="commercial-demo" id="commercial-product-preview">
          <div className="commercial-demo-copy" aria-live="polite">
            <h3>{step.title}</h3>
            <p>{step.description}</p>
            <p className="commercial-demo-outcome">{step.outcome}</p>
          </div>
          <div className="commercial-demo-image">
            <img src={step.image} alt={step.alt} width={1147} height={step.height} loading="lazy" decoding="async" />
          </div>
        </div>
      </div>
    </section>
    <section className="commercial-fit commercial-frame" aria-labelledby="commercial-fit-heading">
      <h2 id="commercial-fit-heading">Il tuo lavoro, raccontato ai tuoi clienti.</h2>
      <div>
        <article><h3>Un’attività che vuole farsi trovare</h3><p>Usa i servizi del tuo sito per preparare un carosello che spiega come lavori e un aggiornamento Google che invita a contattarti.</p></article>
        <article><h3>Un professionista che vuole raccontarsi</h3><p>Prendi una scelta difficile, un progetto o una lezione imparata e costruisci un post LinkedIn in prima persona. Indichi nel brief quali temi e dettagli tenere privati.</p></article>
        <article><h3>Un team che segue più clienti</h3><p>Imposti per ciascun cliente il suo sito, brand e tono. Rivedi sempre il contenuto nel profilo a cui appartiene, prima di metterlo nel suo calendario.</p></article>
      </div>
    </section>
    <section className="commercial-pricing commercial-frame" id="piani">
      <h2>Tre piani mensili.</h2>
      <p>Scegli quante attività vuoi gestire. Per ciascuna hai brand, piano editoriale, revisione e calendario. Le generazioni indicate sono mensili per attività.</p>
      {catalog.mode === "test" && <p className="commercial-preview-note">Ambiente di prova Stripe. I checkout non addebitano denaro.</p>}
      {!hasPrices && <p className="commercial-preview-note">Gli abbonamenti sono in preparazione. Puoi già chiedere un preventivo.</p>}
      <div className="commercial-plans">
        {plans.map((plan) => {
          const price = catalog.prices[plan.key];
          return <article className={plan.key === "crescita" ? "commercial-plan commercial-plan-featured" : "commercial-plan"} key={plan.key}>
            <h3>{plan.name}</h3><p>{planExamples[plan.key]}</p>
            <div className="commercial-price">{price ? <><strong>{monthlyPrice(price)}</strong><span>al mese</span></> : <strong className="commercial-price-pending">Prezzo in definizione</strong>}</div>
            <ul>
              <li><Check size={16} aria-hidden="true" />{plan.profiles === 1 ? "1 attività" : `Fino a ${plan.profiles} attività`}</li>
              <li><Check size={16} aria-hidden="true" />{plan.texts} generazioni di testo</li>
              <li><Check size={16} aria-hidden="true" />{plan.images} generazioni di immagini</li>
            </ul>
            {price && <Link className="commercial-button" to={`/abbonamento?piano=${plan.key}`} onClick={() => selectPurchase(plan.key)}>Scegli {plan.name} <ArrowRight size={16} aria-hidden="true" /></Link>}
          </article>;
        })}
      </div>
      <aside className="commercial-custom"><div><h3>Su misura</h3><p>Indica quanti brand segui, su quali canali lavori e quanti contenuti ti servono al mese. Il preventivo parte da queste esigenze.</p></div><Link className="commercial-button" to="/abbonamento?piano=su-misura" onClick={() => selectPurchase("su-misura")}>Richiedi un preventivo <ArrowRight size={16} aria-hidden="true" /></Link></aside>
    </section>
    <section className="commercial-faq commercial-frame" aria-labelledby="commercial-faq-heading">
      <h2 id="commercial-faq-heading">Prima di iniziare.</h2>
      <div>{commonQuestions.map(({ title, body }) => <details key={title}><summary>{title}</summary><p>{body}</p></details>)}</div>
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
