import { useState } from "react";
import { CalendarDays, Check, ChevronRight, Facebook, Instagram, Linkedin, MapPin, Pencil, RotateCcw } from "lucide-react";

const demoStoryImage = "/piano-social/studio-marea.webp";
const demoStoryAlt = "Stanza color avorio con arco, scrivania in legno e luce che attraversa il pavimento";

const demoSlides = [
  { image: demoStoryImage, alt: demoStoryAlt, title: "Progettare con la luce", detail: "Osserva la stanza nelle ore in cui la vivi." },
  { image: "/piano-social/studio-marea-dettaglio.webp", alt: "Luce radente su una scrivania in legno e un pavimento in pietra", title: "Legno, pietra e ombra", detail: "Metti la scrivania di lato alla finestra per ridurre i riflessi sullo schermo." },
  { image: null, alt: "", title: "Prima di spostare i mobili", detail: "Fotografa la stanza al mattino e al pomeriggio. Segna dove cade la luce: quelle due foto sono il tuo punto di partenza." },
] as const;

const demoChannels = [
  {
    name: "Instagram",
    day: "Lun",
    slot: "Lunedì, 12:30",
    topic: "La luce nello spazio",
    format: "Carosello",
    intent: "Mostrare",
    title: "La luce ridisegna la stanza.",
    draft: "Alle quattro il sole disegna una diagonale sul pavimento. Abbiamo lasciato libero il passaggio e messo la scrivania di lato, così chi lavora ha luce naturale senza riflessi diretti sullo schermo.\n\nPrima di spostare i mobili, fotografa la stanza al mattino e ripeti la foto al pomeriggio. Confronta dove cade la luce nelle ore in cui la usi davvero.\n\nSalva il carosello per quando riorganizzi il tuo spazio.",
    icon: Instagram,
  },
  {
    name: "LinkedIn",
    day: "Mer",
    slot: "Mercoledì, 09:00",
    topic: "Una scelta di progetto",
    format: "Racconto professionale",
    intent: "Spiegare una scelta",
    title: "Prima della pianta guardiamo come entra la luce.",
    draft: "In questo progetto avevamo disegnato la scrivania di fronte all’arco. Al sopralluogo delle quattro abbiamo visto dove sarebbe finita la luce ogni pomeriggio: dritta sullo schermo.\n\nL’abbiamo ruotata e lasciato libero il percorso verso il cortile. La stanza conserva la luce e chi lavora può usare lo schermo senza chiudere le tende.\n\nDa allora, prima di bloccare una pianta, chiediamo a chi userà lo spazio di farcelo vedere nell’ora in cui ci passa più tempo.",
    icon: Linkedin,
  },
  {
    name: "Facebook",
    day: "Ven",
    slot: "Venerdì, 10:30",
    topic: "Una domanda alla community",
    format: "Post per la community",
    intent: "Aprire un dialogo",
    title: "Come useresti questo angolo?",
    draft: "Al mattino è la scrivania di casa. Dopo il lavoro basta spostare la sedia verso l’arco e diventa un posto dove leggere prima di cena. Il piano libero accanto alla finestra serve proprio a questo: cambiare attività senza dover cambiare stanza.\n\nRaccontaci come usi il tuo angolo di casa.",
    icon: Facebook,
  },
  {
    name: "Google Business Profile",
    day: "Sab",
    slot: "Sabato, 10:00",
    topic: "Consulenza per interni",
    format: "Aggiornamento attività",
    intent: "Presentare un servizio",
    title: "Ripensare una stanza prima di iniziare i lavori",
    draft: "Se la tua stanza è luminosa ma poco comoda da usare, partiamo da una consulenza. Guardiamo come entra la luce, dove serve spazio per muoversi e quali arredi vale la pena tenere. Ti proponiamo una disposizione da valutare prima di acquistare mobili o iniziare i lavori.\n\nContatta Studio Marea per fissare un primo incontro.",
    icon: MapPin,
  },
] as const;

export function CommercialWeekPreview() {
  const [active, setActive] = useState(1);
  const channel = demoChannels[active];

  return <section className="commercial-week" aria-labelledby="commercial-week-title">
    <header className="commercial-week-heading">
      <div>
        <p>Studio Marea · Esempio di piano editoriale</p>
        <h2 id="commercial-week-title">Piano della settimana</h2>
      </div>
      <CalendarDays size={23} aria-hidden="true" />
    </header>
    <div className="commercial-week-list" role="group" aria-label="Contenuti della settimana">
      {demoChannels.map(({ name, day, topic, icon: Icon }, index) => <button
        key={name} type="button" aria-pressed={active === index} aria-controls="commercial-week-preview"
        onClick={() => setActive(index)}
      >
        <span className="commercial-week-day">{day}</span>
        <span className="commercial-week-topic"><strong>{topic}</strong><span><Icon size={13} aria-hidden="true" /> {name}</span></span>
        <ChevronRight size={17} aria-hidden="true" />
      </button>)}
    </div>
    <article className="commercial-week-preview" id="commercial-week-preview" aria-label="Contenuto completo selezionato" aria-live="polite">
      <div className="commercial-week-preview-heading"><span>{channel.name} · {channel.format}</span><span>{channel.slot}</span></div>
      <div className="commercial-week-post">
        <h3>{channel.title}</h3>
        <p>{channel.draft}</p>
      </div>
    </article>
  </section>;
}

export function CommercialStoryDemo() {
  const [slideIndex, setSlideIndex] = useState(0);
  const [channelIndex, setChannelIndex] = useState(0);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [stages, setStages] = useState<Partial<Record<number, "approved" | "scheduled">>>({});
  const [editing, setEditing] = useState(false);
  const channel = demoChannels[channelIndex];
  const slide = demoSlides[slideIndex];
  const draft = drafts[channelIndex] ?? channel.draft;
  const stage = stages[channelIndex];
  const status = stage === "scheduled" ? "In calendario" : stage === "approved" ? "Approvato" : Object.hasOwn(drafts, channelIndex) ? "Testo modificato" : "Testo completo";

  return <section className="commercial-story commercial-frame" id="prova" aria-labelledby="commercial-story-heading">
    <header className="commercial-story-heading">
      <h2 id="commercial-story-heading">I contenuti che ricevi.</h2>
      <p>Sfoglia il carosello di Studio Marea e leggi i post completi per ogni canale. Poi modifica un testo, approvalo e aggiungilo al calendario di prova.</p>
    </header>
    <div className="commercial-story-workspace">
      {channel.name === "Instagram" ? <div className="commercial-story-source">
        <figure id="commercial-story-carousel" className={slide.image ? undefined : "commercial-story-text-slide"} aria-label="Anteprima del carosello Studio Marea">
          {slide.image && <img src={slide.image} alt={slide.alt} width={1200} height={900} loading="lazy" decoding="async" />}
          <figcaption aria-live="polite" aria-atomic="true"><strong>{slide.title}</strong><span>{slide.detail}</span></figcaption>
        </figure>
        <div className="commercial-story-caption">
          <div><strong>Studio Marea</strong><span>Carosello di esempio</span></div>
          <div className="commercial-story-slides" role="group" aria-label="Sfoglia il carosello">
            {demoSlides.map(({ title }, index) => <button
              type="button" key={title} aria-label={title} aria-controls="commercial-story-carousel"
              aria-pressed={slideIndex === index} onClick={() => setSlideIndex(index)}
            >{index + 1}</button>)}
          </div>
        </div>
      </div> : channel.name === "LinkedIn" ? <aside className="commercial-story-source commercial-story-brief" aria-labelledby="commercial-story-brief-heading">
        <p>Studio Marea · Impostazioni editoriali</p>
        <h3 id="commercial-story-brief-heading">Come scrive lo studio</h3>
        <dl>
          <div><dt>Voce</dt><dd>Prima persona plurale, tono concreto e professionale.</dd></div>
          <div><dt>Da raccontare</dt><dd>Una scelta di progetto, il motivo e cosa cambia per chi usa lo spazio.</dd></div>
          <div><dt>Da tenere privato</dt><dd>Nome del cliente, indirizzo dell’immobile e budget del progetto.</dd></div>
        </dl>
      </aside> : <div className="commercial-story-source">
        <img src={demoStoryImage} alt={demoStoryAlt} width={1200} height={900} loading="lazy" decoding="async" />
        <div className="commercial-story-caption"><div><strong>Studio Marea</strong><span>Immagine per {channel.name}</span></div></div>
      </div>}
      <div className="commercial-story-editor">
        <div className="commercial-story-channels" role="group" aria-label="Canale del contenuto dimostrativo">
          {demoChannels.map(({ name, icon: Icon }, index) => <button
            type="button" key={name} aria-label={name} aria-pressed={channelIndex === index}
            onClick={() => { setChannelIndex(index); setEditing(false); }}
          ><Icon size={16} aria-hidden="true" /> {name === "Google Business Profile" ? "Google Business" : name}</button>)}
        </div>
        <article className="commercial-story-draft" key={channel.name} aria-label={`Esempio per ${channel.name}`}>
          <div className="commercial-story-meta"><span>{channel.format} · {channel.intent}</span><span className={stage ? "story-state approved" : "story-state"}>{status}</span></div>
          <h3>{channel.title}</h3>
          {editing ? <label className="commercial-story-field"><span>Testo del post</span><textarea autoFocus rows={7} value={draft} maxLength={1200} onChange={(event) => {
            setDrafts((current) => ({ ...current, [channelIndex]: event.target.value }));
            setStages((current) => ({ ...current, [channelIndex]: undefined }));
          }} /></label> : <p>{draft}</p>}
          <div className="commercial-story-actions">
            <button type="button" className="commercial-demo-edit" onClick={() => setEditing((current) => !current)} aria-expanded={editing}><Pencil size={15} aria-hidden="true" />{editing ? "Mostra anteprima" : "Modifica il post"}</button>
            <button className="commercial-button" type="button" disabled={stage === "scheduled" || !draft.trim()} onClick={() => {
              setStages((current) => ({ ...current, [channelIndex]: stage === "approved" ? "scheduled" : "approved" }));
              setEditing(false);
            }}>{stage ? <CalendarDays size={16} aria-hidden="true" /> : <Check size={16} aria-hidden="true" />}{stage === "scheduled" ? "In calendario nella demo" : stage === "approved" ? "Aggiungi al calendario di prova" : "Approva in demo"}</button>
            {(stage || Object.hasOwn(drafts, channelIndex)) && <button className="commercial-demo-edit commercial-demo-reset" type="button" onClick={() => {
              setDrafts((current) => {
                const next = { ...current };
                delete next[channelIndex];
                return next;
              });
              setStages((current) => ({ ...current, [channelIndex]: undefined }));
              setEditing(false);
            }}><RotateCcw size={15} aria-hidden="true" /> Ripristina</button>}
          </div>
          <p className="commercial-story-status" role="status">{stage === "scheduled" ? `${channel.slot} · ${channel.name} · Programmazione dimostrativa` : stage === "approved" ? "Post approvato. Puoi aggiungerlo al calendario di prova." : ""}</p>
        </article>
      </div>
    </div>
  </section>;
}
