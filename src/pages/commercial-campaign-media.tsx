import { useState } from "react";
import { Check, ChevronLeft, ChevronRight } from "lucide-react";
import "./commercial-campaign-media.css";

type Photo = { src: string; alt: string };
type Frame = {
  label: string;
  headline: string;
  text?: string;
  style: "cover" | "evidence" | "comparison" | "checklist" | "closing" | "poll";
  photo?: Photo;
};

const beforePhoto = {
  src: "/piano-social/studio-marea-prima.webp",
  alt: "La sagoma dell’arco si riflette nello schermo sulla scrivania",
};
const afterPhoto = {
  src: "/piano-social/studio-marea-dopo.webp",
  alt: "Scrivania ruotata rispetto all’arco, con il percorso verso il cortile libero",
};
const materialPhoto = {
  src: "/piano-social/studio-marea-dettaglio.webp",
  alt: "Un taglio di luce attraversa il pavimento accanto al piano in legno",
};

const carousel: readonly Frame[] = [
  { label: "La stanza delle 16:00", headline: "La stanza delle 16:00", text: "Alle quattro, lo schermo diventa uno specchio.", style: "cover", photo: beforePhoto },
  { label: "Il riflesso fuori pianta", headline: "Il riflesso fuori pianta", text: "Dalla sedia, l’arco si vede nello schermo. È il punto di vista da cui vale la pena verificare la disposizione.", style: "evidence", photo: beforePhoto },
  { label: "Una scrivania, due orientamenti", headline: "Una scrivania, due orientamenti", text: "Con la scrivania laterale, la luce attraversa la stanza e il passaggio verso il cortile resta libero.", style: "comparison" },
  { label: "La prova delle tre foto", headline: "La prova delle tre foto", text: "Fotografa la stanza dalla sedia, alla stessa altezza, in tre momenti diversi.", style: "checklist" },
  { label: "Prima di fissare la pianta", headline: "Prima di fissare la pianta", text: "Prova a leggere un documento al computer quando la luce è più forte. Verifica anche il percorso tra la sedia e la porta.", style: "closing", photo: materialPhoto },
];

const stories: readonly Frame[] = [
  { label: "Il sondaggio sul riflesso", headline: "Alle 16:00 succede anche a te?", text: "Ti siedi per lavorare e nello schermo vedi la finestra.", style: "poll", photo: beforePhoto },
  { label: "Il cambio di orientamento", headline: "Abbiamo ruotato la scrivania", text: "La finestra resta di lato. Adesso si può lavorare con la luce naturale.", style: "comparison" },
  { label: "La prova da fare oggi", headline: "Fai la prova oggi", text: "Siediti all’ora in cui lavori di solito. Se vedi la finestra nello schermo, prova a ruotare il piano prima di spostare gli altri arredi.", style: "closing", photo: afterPhoto },
];

const formats = [
  { label: "Carosello", frames: carousel },
  { label: "Storie", frames: stories },
] as const;

function CampaignPhoto({ photo }: { photo: Photo }) {
  return <img src={photo.src} alt={photo.alt} loading="lazy" decoding="async" />;
}

function CampaignComparison() {
  return <div className="campaign-comparison">
    <figure><CampaignPhoto photo={beforePhoto} /><figcaption>Prima · Finestra riflessa</figcaption></figure>
    <figure><CampaignPhoto photo={afterPhoto} /><figcaption>Dopo · Luce laterale</figcaption></figure>
  </div>;
}

function CampaignChecklist() {
  return <dl className="campaign-checklist">
    <div><dt>09:00</dt><dd>Da dove arriva la prima luce?</dd></div>
    <div><dt>13:00</dt><dd>Dove cade l’ombra sul piano?</dd></div>
    <div><dt>16:00</dt><dd>Si riflette la finestra sullo schermo?</dd></div>
  </dl>;
}

function CampaignPoll({ answer, onAnswer }: { answer: string | null; onAnswer: (answer: string) => void }) {
  return <div className="campaign-poll" role="group" aria-label="Rispondi alla storia dimostrativa">
    {["Sì, mi capita", "Ci faccio caso oggi"].map((option) => <button key={option} type="button" aria-pressed={answer === option} onClick={() => onAnswer(option)}>
      {option}{answer === option && <Check size={16} aria-hidden="true" />}
    </button>)}
  </div>;
}

export function CommercialCampaignMedia() {
  const [formatIndex, setFormatIndex] = useState(0);
  const [frameIndex, setFrameIndex] = useState(0);
  const [answer, setAnswer] = useState<string | null>(null);
  const format = formats[formatIndex];
  const frame = format.frames[frameIndex];

  return <section className="commercial-story-source commercial-campaign" aria-label="Campagna di Studio Marea">
    <div className="campaign-formats" role="group" aria-label="Formati della campagna">
      {formats.map(({ label }, index) => <button key={label} type="button" aria-pressed={formatIndex === index} aria-controls="commercial-story-carousel" onClick={() => {
        if (formatIndex === index) return;
        setFormatIndex(index);
        setFrameIndex(0);
      }}>{label}</button>)}
    </div>
    <div id="commercial-story-carousel" className={`campaign-art campaign-${frame.style}${formatIndex === 1 ? " campaign-story-frame" : ""}`}
      role="group" aria-label={`${format.label} ${frameIndex + 1} di ${format.frames.length}`}>
      {frame.photo && (frame.style === "cover" || frame.style === "poll") && <CampaignPhoto photo={frame.photo} />}
      <div className="campaign-art-content">
        <p className="campaign-signature">Studio Marea <span>Quaderno di progetto</span></p>
        <h3>{frame.headline}</h3>
        {frame.photo && (frame.style === "evidence" || frame.style === "closing") && <CampaignPhoto photo={frame.photo} />}
        {frame.style === "comparison" && <CampaignComparison />}
        {frame.style === "checklist" && <CampaignChecklist />}
        {frame.text && <p className="campaign-frame-text">{frame.text}</p>}
        {frame.style === "poll" && <CampaignPoll answer={answer} onAnswer={setAnswer} />}
      </div>
    </div>
    <div className="campaign-pagination" aria-label="Navigazione delle schermate">
      <button type="button" className="campaign-arrow" aria-label="Schermata precedente" disabled={frameIndex === 0} onClick={() => setFrameIndex(frameIndex - 1)}><ChevronLeft size={17} aria-hidden="true" /></button>
      <div className="commercial-story-slides" role="group" aria-label="Scegli una schermata">
        {format.frames.map(({ label }, index) => <button key={label} type="button" aria-label={label} aria-controls="commercial-story-carousel" aria-pressed={frameIndex === index}
          onClick={() => setFrameIndex(index)}>{index + 1}</button>)}
      </div>
      <button type="button" className="campaign-arrow" aria-label="Schermata successiva" disabled={frameIndex === format.frames.length - 1} onClick={() => setFrameIndex(frameIndex + 1)}><ChevronRight size={17} aria-hidden="true" /></button>
    </div>
    <p className="campaign-screen-status" aria-live="polite">{frameIndex + 1} di {format.frames.length} · {frame.label}</p>
  </section>;
}
