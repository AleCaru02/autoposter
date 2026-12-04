export const REEL_VISUAL_TREATMENTS = ["INTERFACE", "CARTOON", "DIAGRAM"] as const;
export type ReelVisualTreatment = (typeof REEL_VISUAL_TREATMENTS)[number];

/** Reusable production techniques distilled from the private Reel references. */
export const REEL_VISUAL_DIRECTION = {
  INTERFACE: {
    planning: "INTERFACE per mostrare un processo digitale: cursore, selezione, cambio di stato e risultato. Mantieni la stessa interfaccia illustrata in tutte le scene; evita di attribuire al prodotto funzioni che la fonte non conferma.",
    video: "Illustrated product demo with a consistent dark or brand-colored UI. Show a clearly readable cursor or control, then a visible component changing state. Keep generated screens free of lettering, logos and invented metrics.",
  },
  CARTOON: {
    planning: "CARTOON per una storia o un confronto: personaggi illustrati originali, silhouette riconoscibili, pose e oggetti coerenti. Mostra la decisione, muovi il personaggio o l'oggetto e fai vedere il risultato nello stesso impianto visivo.",
    video: "Original 2D motion-design cartoon with clean silhouettes and coherent characters, costumes and props. Animate limbs and objects independently, stage contact convincingly, and keep the result visible. Use split framing when the brief compares two alternatives.",
  },
  DIAGRAM: {
    planning: "DIAGRAM per numeri, scelte o un processo: percorsi, flussi, icone, barre e stati che si costruiscono un passaggio alla volta. Ogni relazione deve essere vera anche a volume spento. Non delegare al video la generazione di parole, cifre o marchi.",
    video: "High-contrast vector-style motion graphics. Animate icons, outlines, paths or shapes to show a sequential change. Reveal each step by drawing, filling or connecting it. Keep shapes unlabeled. Show no invented data, axes, letters or numbers.",
  },
} satisfies Record<ReelVisualTreatment, { planning: string; video: string }>;

export function validVisualTreatment(value: unknown): value is ReelVisualTreatment {
  return REEL_VISUAL_TREATMENTS.some((treatment) => treatment === value);
}

/** Continuity comes from the saved brand style, never the individual post topic. */
export function brandReelTreatment(visualStyle?: string | null): ReelVisualTreatment {
  const style = visualStyle ?? "";
  if (/\b(?:cartoon|carton[ei]|fumett[oi]|character animation)\b/i.test(style)) return "CARTOON";
  if (/\b(?:interfaccia|interfacce|app demo|motion ui|interface animation)\b/i.test(style)) return "INTERFACE";
  if (/\b(?:infografica|infografiche|infographics?|diagramm[ai]|data storytelling)\b/i.test(style)) return "DIAGRAM";
  return "CARTOON";
}

export function reelWordKey(value: string) {
  return value.normalize("NFC").toLocaleLowerCase("it").replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
}

/** Accent only a literal word from this scene's narrated script. */
export function reelAccentWord(value: unknown, voiceover: string) {
  if (typeof value !== "string" || value.length > 24) return undefined;
  const key = reelWordKey(value);
  return key && voiceover.split(/\s+/u).some((word) => reelWordKey(word) === key) ? key : undefined;
}
