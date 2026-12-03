import { useState } from "react";
import { CalendarDays, Check, ChevronRight, Facebook, Instagram, Linkedin, MapPin, Pencil, RotateCcw } from "lucide-react";
import { CommercialCampaignMedia } from "./commercial-campaign-media";

const demoStoryImage = "/piano-social/studio-marea.webp";
const demoStoryAlt = "Stanza color avorio con arco, scrivania in legno e luce che attraversa il pavimento";

const demoChannels = [
  {
    name: "Instagram",
    day: "Lun",
    slot: "Lunedì, 12:30",
    topic: "La stanza delle 16:00",
    format: "Carosello",
    intent: "Didascalia del post",
    title: "Alle quattro, lo schermo diventa uno specchio.",
    draft: "La scrivania stava bene esattamente lì. Poi ci siamo seduti alle 16:00. Nello schermo si vedeva tutto l’arco, compreso il cortile, e per leggere una mail serviva chiudere le tende.\n\nAbbiamo ruotato il piano e lasciato libero il passaggio. Dalla sedia la finestra è rimasta di lato e la luce ha continuato a entrare.\n\nSe stai progettando il tuo angolo di lavoro, prova tre foto dalla stessa sedia alle 9, alle 13 e alle 16. Salva il carosello e tienilo accanto alla pianta quando scegli dove mettere la scrivania.",
    icon: Instagram,
  },
  {
    name: "LinkedIn",
    day: "Mer",
    slot: "Mercoledì, 09:00",
    topic: "Una scelta di progetto",
    format: "Racconto professionale",
    intent: "Spiegare una scelta",
    title: "Alle 16:00 abbiamo cambiato la pianta.",
    draft: "La prima disposizione sembrava ovvia. Scrivania sull’asse dell’arco, vista sul cortile appena entravi. Poi, alle quattro, ci siamo seduti al posto di chi avrebbe lavorato lì. Nello schermo si rifletteva tutta la finestra.\n\nDue cose dovevano rimanere vere dopo la modifica. Poter leggere al computer senza tenere chiuse le tende e poter raggiungere il cortile senza passare dietro la sedia. Ruotando il piano abbiamo salvato entrambe.\n\nAdesso, prima di chiudere una pianta, ripetiamo la prova all’ora in cui chi userà la stanza ci passa più tempo. Una decisione sull’arredo si verifica dalla sedia.",
    icon: Linkedin,
  },
  {
    name: "Facebook",
    day: "Ven",
    slot: "Venerdì, 10:30",
    topic: "Una domanda alla community",
    format: "Post per la community",
    intent: "Aprire un dialogo",
    title: "A casa tua, a che ora sposti la sedia?",
    draft: "C’è chi la sposta per leggere vicino alla finestra e chi lo fa per sfuggire al riflesso sul computer. A Studio Marea ci è successo alle quattro. Abbiamo girato la scrivania di lato e recuperato il passaggio verso il cortile.\n\nProva a sederti nel tuo angolo di lavoro alla solita ora. Hai la finestra di fronte, alle spalle o di lato? Dicci quale delle tre e cosa succede allo schermo.",
    icon: Facebook,
  },
  {
    name: "Google Business Profile",
    day: "Sab",
    slot: "Sabato, 10:00",
    topic: "Consulenza per interni",
    format: "Aggiornamento attività",
    intent: "Presentare un servizio",
    title: "Una consulenza prima di comprare la scrivania",
    draft: "Porta due foto della stanza, una al mattino e una nel pomeriggio, e le misure approssimative della parete. Durante la consulenza valutiamo orientamento della scrivania, riflessi sullo schermo e ingombro della sedia. Ti porti via una proposta di disposizione da provare con i mobili che hai già.\n\nContatta Studio Marea per fissare un primo incontro.",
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
  const [channelIndex, setChannelIndex] = useState(0);
  const [drafts, setDrafts] = useState<Record<number, string>>({});
  const [stages, setStages] = useState<Partial<Record<number, "approved" | "scheduled">>>({});
  const [editing, setEditing] = useState(false);
  const channel = demoChannels[channelIndex];
  const draft = drafts[channelIndex] ?? channel.draft;
  const stage = stages[channelIndex];
  const status = stage === "scheduled" ? "In calendario" : stage === "approved" ? "Approvato" : Object.hasOwn(drafts, channelIndex) ? "Testo modificato" : "Testo completo";

  return <section className="commercial-story commercial-frame" id="prova" aria-labelledby="commercial-story-heading">
    <header className="commercial-story-heading">
      <h2 id="commercial-story-heading">I contenuti che ricevi.</h2>
      <p>Un sopralluogo alle 16:00 diventa un carosello prima e dopo, tre storie con sondaggio e un racconto su LinkedIn. Esplora la campagna e prova a rivedere e programmare un post.</p>
    </header>
    <div className="commercial-story-workspace">
      {channel.name === "Instagram" ? <CommercialCampaignMedia /> : channel.name === "LinkedIn" ? <aside className="commercial-story-source commercial-story-brief" aria-labelledby="commercial-story-brief-heading">
        <p>Studio Marea · Impostazioni editoriali</p>
        <h3 id="commercial-story-brief-heading">Come scrive lo studio</h3>
        <dl>
          <div><dt>Voce</dt><dd>Prima persona plurale, tono concreto e professionale.</dd></div>
          <div><dt>Da raccontare</dt><dd>Il dettaglio emerso al sopralluogo, la scelta che abbiamo cambiato e le due esigenze da preservare.</dd></div>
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
