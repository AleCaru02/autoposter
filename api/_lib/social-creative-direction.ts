import type { TypographyPlacement } from "./deterministic-text-layout.js";

/**
 * Post Automatici social creative direction, adapted from publicly available
 * image-prompt, design-and-templates, brand-profile and hook/caption-writing
 * skills. Guidance is expressed as application rules, not an external provider.
 *
 * Source skills (MIT where noted): https://github.com/social-media-skills/skills
 * Image generation remains exclusively OpenAI Images 2 via existing router.
 */

export type CreativeTemplate = "ECONOMICS_CONTRAST" | "PROCESS_PROOF" | "CAROUSEL_STEP" | "STORY_HERO" | "EDITORIAL_HERO";

export function selectCreativeTemplate(input: { format: string; visualBrief: string; caption?: string | null }): CreativeTemplate {
  if (input.format === "STORY") return "STORY_HERO";
  if (input.format === "CAROUSEL") return "CAROUSEL_STEP";
  const text = `${input.visualBrief} ${input.caption ?? ""}`.toLocaleLowerCase("it-IT");
  const economicTopic = /tariff|prezz|cost[oi]|margine|ricav|guadagn|redditivit|fatturat|investiment|budget/.test(text);
  const materialComparison = /margine|redditivit|guadagn|netto|commission|spes[ae]|costi?|confront|contrasto|differenz|non è|non basta|solo la tariffa/.test(text);
  // A plain retail price is NOT a trade-off cover. This must remain useful
  // for unrelated brands such as e-commerce, beauty and local retail.
  if (economicTopic && materialComparison) return "ECONOMICS_CONTRAST";
  if (/gestione|processo|procedura|check.in|organizza|prenotazion|pulizi|lavoro|metodo|servizio/.test(text)) return "PROCESS_PROOF";
  return "EDITORIAL_HERO";
}

/**
 * The same placement controls both the photographic brief and the text renderer.
 */
export function editorialPlacementForContent(input: {format: string; visualBrief: string; caption?: string | null; slide?: { position: number; purpose: string } | null}): TypographyPlacement {
  if (input.format === "CAROUSEL" && input.slide && input.slide.position > 1) {
    const role = carouselSlideRole(input.slide.position, input.slide.purpose);
    if (role === "PROOF" || role === "CLOSING" || input.slide.position % 2 === 0) return "EDITORIAL_PROOF";
  }
  const template = selectCreativeTemplate(input);
  // Economic trade-offs need a visual argument, not merely a photograph
  // with its caption beneath it. Never apply the split to carousel/stories.
  if (input.format === "POST" && template === "ECONOMICS_CONTRAST") return "EDITORIAL_SPLIT";
  return input.format === "STORY" ? "BOTTOM_GRADIENT" : "TOP_GRADIENT";
}

const templateDirections: Record<CreativeTemplate, string> = {
  ECONOMICS_CONTRAST:
    "Una composizione editoriale fotografica unitaria che mostri la tensione concreta tra prezzo visibile e lavoro/costi dietro il risultato. Il contrasto emerge dalla scena, dalla profondità e dalla scelta del soggetto; non creare grafici, cifre, etichette o due foto affiancate. La scena deve essere pertinente al settore descritto nel brief.",
  PROCESS_PROOF:
    "Rendi visibile un passaggio operativo concreto e pertinente, con un soggetto principale e un dettaglio che spieghi il processo. Evita la solita scrivania con laptop, quaderno e chiavi se non sono davvero necessari all'idea.",
  CAROUSEL_STEP:
    "Questa slide racconta un solo passaggio. Mantieni palette, materiali e luce della serie. Cambia scala, composizione o relazione fra gli elementi in base alla funzione della slide; evita la stessa inquadratura ripetuta e i collage.",
  STORY_HERO:
    "Crea una scena verticale che si legga al primo colpo: un'azione in corso, un dettaglio ravvicinato o una prospettiva che porti l'occhio verso il centro. Proteggi il soggetto e la CTA dai controlli social; le parti estreme dell'immagine devono poter essere coperte.",
  EDITORIAL_HERO:
    "Il soggetto fotografico deve far intuire la tesi prima di leggere il titolo. Usa un gesto, una traccia del processo o un contrasto osservabile. Scegli un punto di vista e una fonte di luce precisi, materiali credibili e uno sfondo con funzione narrativa.",
};

function carouselSlideRole(position: number, purpose: string) {
  if (position === 1) return "COVER";
  if (/\b(?:cta|chiusur\w*|conclus\w*|prossimo passo|invito all.?azione)\b/i.test(purpose)) return "CLOSING";
  if (/\b(?:prov\w*|esemp\w*|dimostr\w*|confront\w*|dettagli\w*|prima e dopo)\b/i.test(purpose)) return "PROOF";
  return "DEVELOPMENT";
}

const slideDirections = {
  COVER: "Copertina: mostra un contrasto leggibile al primo colpo e fai intuire il tema dell'intera sequenza con una scena d'insieme.",
  PROOF: "Prova visiva: per un confronto mostra una tensione fisica concreta. Inquadra da vicino il dettaglio, il punto di contatto o il cambiamento osservabile che sostiene la tesi.",
  DEVELOPMENT: "Sviluppo: mostra un passaggio riconoscibile mentre avviene. Scegli un rapporto fra gli oggetti o un punto di vista diverso dalla copertina.",
  CLOSING: "Chiusura: mostra lo stato finale o il gesto che il lettore può ripetere. Lascia leggibile l'esito senza affidarlo a icone o testo decorativo.",
} as const;

const genericVisualIntents = new Set([
  "ordine", "professionalità", "professionalita", "eleganza", "qualità", "qualita", "fiducia",
  "lusso", "benessere", "raffinatezza", "innovazione", "attenzione ai dettagli", "cura dei dettagli",
]);

export function carouselSlideArtDirection(position: number, purpose: string) {
  return `Funzione della slide nella sequenza: ${purpose.slice(0, 160)}. ${slideDirections[carouselSlideRole(position, purpose)]} Mantieni luce, palette e materiali della serie. Cambia scala o punto di vista quando aggiunge informazioni.`;
}

export const editorialProofFraming = "La fotografia sarà visibile almeno nel 56% SUPERIORE del fotogramma, con una fascia tipografica separata sotto. Inquadra il gesto o la prova fra il 15% e il 50% dell'altezza, senza collocare oggetti essenziali nella parte inferiore. Genera solo la fotografia.";

export function socialCreativeDirection(input: {
  profileName: string;
  industry?: string | null;
  provider: string;
  format: string;
  visualBrief: string;
  caption?: string | null;
  placement?: TypographyPlacement;
}): string {
  const template = selectCreativeTemplate(input);
  return [
    "CREATIVE DIRECTION / POST AUTOMATICI — regole esecutive obbligatorie:",
    `Deliverable: un'immagine social ${input.format} per ${input.provider}; brand ${input.profileName}; settore ${input.industry || "dal profilo"}.`,
    `Template visuale: ${template}. ${templateDirections[template]}`,
    `Idea da visualizzare, non da riscrivere: ${input.visualBrief.trim().slice(0, 1200)}.`,
    "Il brief è un messaggio, NON una richiesta di una fotografia generica del settore. Il soggetto deve rendere visibile il motivo per cui il post merita attenzione.",
    "Un'unica scena coerente, un punto focale riconoscibile, un soggetto principale e non più di due dettagli narrativi; gerarchia da copertina editoriale leggibile a 320px su smartphone.",
    "L'immagine deve essere piena di contenuto visivo significativo: vietate aree enormi sfocate, vuote, monocolore o oggetti di riempimento. La parte inferiore deve contenere un soggetto riconoscibile, non solamente texture o arredo stock.",
    input.placement === "EDITORIAL_SPLIT"
      ? "COPERTINA MAGAZINE A DUE COLONNE: il renderer riserva il 55% SINISTRO a titolazione e identità del brand su fondo pieno scuro, e mostra solo il 45% DESTRO della fotografia. Crea il soggetto principale grande nella colonna DESTRA, completamente visibile e focalizzato tra il 58% e il 95% della larghezza originale. Deve esserci un gesto/contrasto materiale che giustifichi il messaggio, non una stanza generica. Non aggiungere testo, pannelli o griglie alla fotografia: saranno composti deterministicamente."
      : input.placement === "EDITORIAL_PROOF" ? editorialProofFraming
      : input.placement === "BOTTOM_GRADIENT"
        ? "Il copy deterministico sarà nella fascia INFERIORE: inquadra il soggetto nei primi 60% superiori, lascia la fascia inferiore sufficientemente pulita e priva di elementi essenziali. Non generare tu un pannello, un gradiente, testo o falsi placeholder."
        : "Il copy deterministico sarà nella fascia SUPERIORE compatta: inquadra il soggetto principale sotto la prima porzione di immagine. Non lasciare metà foto vuota; non generare tu un pannello, un gradiente, testo o falsi placeholder.",
    "Il renderer applicherà il testo reale separatamente: nessuna lettera, cifra, parola, logo, watermark, fake UI, badge o call to action generata nei pixel di sfondo.",
    "Coerenza brand: usare le informazioni già confermate, senza inventare luoghi, persone, prodotti, risultati e altri fatti aziendali.",
    "L'immagine non deve poter essere riciclata identica per un concorrente con un altro titolo. Se il soggetto è una chiave, un laptop, un caffè o un'agenda senza un significato essenziale, cambia concept prima di generare.",
    "Priorità: idea comprensibile > scena pertinente > inquadratura di livello editoriale > leggibilità mobile > estetica decorativa.",
  ].join("\n");
}

/**
 * Free deterministic review after the Media Manager but before the expensive
 * Images 2 request. A polished sentence about tariffs is not an art direction:
 * the composition must visually express the trade-off and protect the crop.
 */
export function creativeConceptIssues(input: {
  placement: TypographyPlacement;
  visualIntent: string; composition: string; subject: string; imagePrompt: string;
}): string[] {
  const issues: string[] = [];
  if (input.placement !== "EDITORIAL_SPLIT") {
    const intent = input.visualIntent.trim().toLocaleLowerCase("it-IT").replace(/[.!?]+$/, "")
      .replace(/^(?:trasmettere|comunicare|evocare|esprimere|mostrare|dare un senso di)\s+/, "");
    if (intent.split(/\s*,\s*|\s+e\s+/).every((part) => genericVisualIntents.has(part))) {
      issues.push("EDITORIAL_CONCEPT_NOT_PROVEN");
    }
    return issues;
  }
  const mechanism = [input.visualIntent,input.composition,input.subject].join(" ").toLocaleLowerCase("it-IT");
  const composition = input.composition.toLocaleLowerCase("it-IT");
  if (!/(tariff|prezz|costi?|ricav|margine|guadagn|profitt|fatturat|spes[ae])/.test(mechanism)
     || !/(confront|contrasto|differenz|scarto|dietro|relazion|rispetto|bilanci|due (?:piani|elementi|lati)|vs\.?\b)/.test(mechanism))
    issues.push("EDITORIAL_CONCEPT_NOT_PROVEN");
  if (!/(destr|right|colonna|45%|58%|60%|x\s*=\s*0[.,]6)/.test(composition))
    issues.push("EDITORIAL_SUBJECT_CROP_UNSAFE");
  if (input.imagePrompt.trim().length < 450)
    issues.push("EDITORIAL_PROMPT_TOO_GENERIC");
  return issues;
}

export function socialCopySkillPrompt(): string {
  return [
    "SKILL SOCIAL COPY — Brand profile / Hook Writer / Caption Writer:",
    "Prima di scrivere, usa esclusivamente il brand e il pubblico del profilo attivo; non mescolare attività diverse.",
    "Strategia editoriale: individua una decisione reale del lettore, quale informazione gli manca e cosa potrà fare una volta letto il contenuto. Parti da un dettaglio supportato dalle fonti del profilo o da un esempio dichiaratamente illustrativo.",
    "Copywriting: sviluppa l'apertura con una conseguenza concreta, una dimostrazione, un passaggio replicabile o un criterio di scelta. Sostituisci vantaggi generici come qualità, cura e professionalità con elementi che il lettore possa riconoscere o verificare.",
    "Individua un'unica idea utile e una promessa che il corpo del post mantenga. Evita titoli clickbait o generici, numeri inventati e claim senza prove.",
    "Scrivi mentalmente 3 aperture con meccanismi diversi (domanda concreta, contrasto fondato, errore riconoscibile) e seleziona quella più naturale, specifica e verificabile. Non restituire le bozze scartate.",
    "Il hook della caption deve avere senso da solo e creare interesse; deve completare il visual, non ripetere semplicemente il testo stampato sull'immagine.",
    "Per ogni variante POST o STORY, il campo visualBrief DEVE iniziare con Titolo in grafica: «testo...» (massimo 62 caratteri e 12 parole, frase naturale e autonoma). Dopo il titolo descrivi soggetto, scena, prospettiva e rapporto visivo con il messaggio. Il titolo non deve essere la caption né un paragrafo.",
    "Per post/carousel/story, genera copy con una sola CTA pertinente all'obiettivo, tono umano, niente riempitivi tipici AI, frasi tronche o struttura da brochure generica.",
    "POST: mostra una scena o un contrasto che fa capire la tesi. Il titolo apre la domanda; la caption porta un esempio utile o indica cosa fare.",
    "STORY: una sola idea, apertura immediata, titolo di massimo 7 parole e invito coerente. Se proponi un gesto interattivo, non disegnare pulsanti o sticker nel brief.",
    "CAROUSEL: progetta prima il percorso completo. Dai a ogni slide un compito nuovo e un breve visualBrief con soggetto, distanza, luce e punto focale. Mantieni palette e materiali, alterna scala e composizione fra copertina, spiegazione, esempio e chiusura.",
    "Sulle slide usa titoli entro 12 parole e 72 caratteri e testi di supporto entro 180 caratteri. Sviluppa le spiegazioni più lunghe nella caption. Riscrivi per sintesi senza troncare le frasi.",
    "Direzione artistica: associa ogni visualBrief a ciò che il lettore deve capire prima di leggere la caption. Descrivi il dettaglio visibile che sostiene la tesi e dove collocarlo. Per un carosello fai avanzare il racconto da una slide alla successiva invece di cambiare soltanto il titolo.",
    "Il visualBrief deve dire quale idea mostrare con soggetto, scena, prospettiva e relazione narrativa; vietato 'ambiente elegante/luminoso + scrivania/chiavi/laptop' come unico concept.",
    "Cambia struttura e lunghezza secondo Instagram, Facebook, LinkedIn e Google Business Profile; non copiare il medesimo testo su tutti i canali.",
    "Un contenuto che fallisce i controlli deve restare in revisione: l'AI non approva né pubblica.",
  ].join("\n");
}
