import { useState } from "react";
import { ArrowUpRight, CalendarDays, Check, ChevronRight, Facebook, Instagram, Linkedin, Pencil, RotateCcw } from "lucide-react";

const demoStoryImage = "/piano-social/studio-marea.webp";
const demoStoryAlt = "Stanza color avorio con arco, scrivania in legno e luce che attraversa il pavimento";

const demoSlides = [
  { image: demoStoryImage, alt: demoStoryAlt, title: "Progettare con la luce" },
  { image: "/piano-social/studio-marea-dettaglio.webp", alt: "Luce radente su una scrivania in legno e un pavimento in pietra", title: "Legno, pietra e ombra" },
] as const;

const demoChannels = [
  {
    name: "Instagram",
    day: "Lun",
    topic: "La luce nello spazio",
    format: "Carosello",
    intent: "Mostrare",
    title: "La luce ridisegna la stanza.",
    draft: "Alle quattro il sole attraversa l’arco e arriva fino alla scrivania. Abbiamo lasciato libero il passaggio perché quel taglio di luce fa parte del progetto, come il legno e la pietra.",
    icon: Instagram,
  },
  {
    name: "LinkedIn",
    day: "Mer",
    topic: "Una scelta di progetto",
    format: "Racconto professionale",
    intent: "Spiegare una scelta",
    title: "Prima della pianta guardiamo come entra la luce.",
    draft: "Quando abbiamo studiato questa stanza, la prima domanda era in quali ore sarebbe stata usata. Abbiamo spostato la scrivania per sfruttare la luce del pomeriggio. È una scelta piccola sulla pianta, ma si sente tutti i giorni.",
    icon: Linkedin,
  },
  {
    name: "Facebook",
    day: "Ven",
    topic: "Una domanda alla community",
    format: "Post per la community",
    intent: "Aprire un dialogo",
    title: "Come useresti questo angolo?",
    draft: "Lo abbiamo pensato per lavorare di giorno e leggere nel tardo pomeriggio. La luce cambia, ma l’angolo funziona in entrambi i momenti. A casa tua c’è un punto che cambia uso durante la giornata?",
    icon: Facebook,
  },
] as const;

export function CommercialWeekPreview() {
  const [active, setActive] = useState(0);
  const channel = demoChannels[active];

  return <section className="commercial-week" aria-labelledby="commercial-week-title">
    <header className="commercial-week-heading">
      <div>
        <p>Studio Marea · Piano dimostrativo</p>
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
    <div className="commercial-week-preview" id="commercial-week-preview" aria-live="polite">
      {channel.name === "Instagram" && <img src={demoStoryImage} alt={demoStoryAlt} width={1200} height={900} />}
      <div>
        <div className="commercial-week-preview-heading"><span>{channel.format}</span><span>Da rivedere</span></div>
        <p>{channel.title}</p>
      </div>
    </div>
  </section>;
}

export function CommercialStoryDemo() {
  const [slideIndex, setSlideIndex] = useState(0);
  const [channelIndex, setChannelIndex] = useState(0);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [approved, setApproved] = useState<number[]>([]);
  const [editing, setEditing] = useState(false);
  const channel = demoChannels[channelIndex];
  const slide = demoSlides[slideIndex];
  const draft = drafts[channelIndex] ?? channel.draft;
  const isApproved = approved.includes(channelIndex);

  return <section className="commercial-story commercial-frame" id="prova" aria-labelledby="commercial-story-heading">
    <header className="commercial-story-heading">
      <h2 id="commercial-story-heading">Una storia.<br />Tre modi di raccontarla.</h2>
      <p>Parti dalla stessa idea e guarda come cambia sui diversi canali. Puoi riscrivere il testo e approvarlo nella demo, senza collegare i tuoi account.</p>
    </header>
    <div className="commercial-story-workspace">
      <div className="commercial-story-source">
        <figure id="commercial-story-carousel" aria-label="Anteprima del carosello Studio Marea">
          <img src={slide.image} alt={slide.alt} width={1200} height={900} loading="lazy" decoding="async" />
          <figcaption aria-live="polite" aria-atomic="true">{slide.title}</figcaption>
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
      </div>
      <div className="commercial-story-editor">
        <div className="commercial-story-channels" role="group" aria-label="Canale della bozza dimostrativa">
          {demoChannels.map(({ name, icon: Icon }, index) => <button
            type="button" key={name} aria-pressed={channelIndex === index}
            onClick={() => { setChannelIndex(index); setEditing(false); }}
          ><Icon size={16} aria-hidden="true" /> {name}</button>)}
        </div>
        <article className="commercial-story-draft" key={channel.name} aria-label={`Esempio per ${channel.name}`}>
          <div className="commercial-story-meta"><span>{channel.format} · {channel.intent}</span><span className={isApproved ? "story-state approved" : "story-state"}>{isApproved ? "Approvata" : "Bozza"}</span></div>
          <h3>{channel.title}</h3>
          {editing ? <label className="commercial-story-field"><span>Testo della bozza</span><textarea autoFocus rows={5} value={draft} maxLength={520} onChange={(event) => {
            setDrafts((current) => ({ ...current, [channelIndex]: event.target.value }));
            setApproved((current) => current.filter((index) => index !== channelIndex));
          }} /></label> : <p>{draft}</p>}
          <div className="commercial-story-actions">
            <button type="button" className="commercial-demo-edit" onClick={() => setEditing((current) => !current)} aria-expanded={editing}><Pencil size={15} aria-hidden="true" />{editing ? "Mostra anteprima" : "Modifica la bozza"}</button>
            <button className="commercial-button" type="button" disabled={isApproved || !draft.trim()} onClick={() => {
              setApproved((current) => [...current, channelIndex]);
              setEditing(false);
            }}>{isApproved ? <Check size={16} aria-hidden="true" /> : <ArrowUpRight size={16} aria-hidden="true" />}{isApproved ? "Approvata in demo" : "Approva in demo"}</button>
            {(isApproved || Object.hasOwn(drafts, channelIndex)) && <button className="commercial-demo-edit commercial-demo-reset" type="button" onClick={() => {
              setDrafts((current) => {
                const next = { ...current };
                delete next[channelIndex];
                return next;
              });
              setApproved((current) => current.filter((index) => index !== channelIndex));
              setEditing(false);
            }}><RotateCcw size={15} aria-hidden="true" /> Ripristina</button>}
          </div>
          <p className="commercial-story-status" role="status">{isApproved ? "Bozza approvata. Il risultato rimane nella demo." : ""}</p>
        </article>
      </div>
    </div>
  </section>;
}
