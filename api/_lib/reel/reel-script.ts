import { estimateTerraCostUsd } from "../openai-text.js";
import { openAiErrorDetail } from "./openai-access.js";
import { countWords, DEFAULT_REEL_DURATION, scriptTargets, SPOKEN_WORDS_PER_SECOND, type ReelDurationPolicy } from "./reel-duration.js";
import { REEL_MOTION_KINDS, validMotionDirection, type ReelMotionDirection } from "./reel-motion.js";
import { brandReelTreatment, REEL_VISUAL_DIRECTION, reelAccentWord, type ReelVisualTreatment } from "./reel-art-direction.js";
import { DESIGN_ICONS, validReelDesign, type ReelDesign } from "./reel-design.js";

/**
 * Reel scene planner. It does NOT invent a new message: it adapts an existing, already
 * written content variant (hook, caption, CTA) into a vertical video script whose length follows
 * the job duration policy (default 30–60 s).
 * A deterministic guard rejects numbers and social proof not present in the source.
 */
export const REEL_SCRIPT_MODEL = "gpt-5.6-terra";
/** Calibrated on real gpt-4o-mini-tts Italian narration (see reel-duration.ts). */
export const ITALIAN_WORDS_PER_SECOND = SPOKEN_WORDS_PER_SECOND;

export type ReelScene = { voiceover: string; visualBrief: string; motion?: ReelMotionDirection | null; accentWord?: string | null; design?: ReelDesign };
export type ReelCreativeDirection = {
  editorial: {
    objective: string | null;
    pillar: string | null;
    angle: string | null;
    intent: string | null;
    cta: string | null;
  };
  brand: {
    profileType: "BUSINESS" | "PERSONAL_BRAND";
    palette: string[];
    accent: string | null;
    fonts: string[];
    visualStyle: string | null;
  };
};
export type ReelScript = {
  title: string;
  hook: string;
  scenes: ReelScene[];
  continuity?: string;
  visualTreatment?: ReelVisualTreatment;
  direction?: ReelCreativeDirection;
  cta: string;
  caption: string;
  hashtags: string[];
  coverText: string;
};
export type ReelSource = {
  profileName: string;
  industry: string | null;
  tone: string | null;
  topic: string;
  hook: string | null;
  caption: string | null;
  cta: string | null;
  visualBrief: string | null;
  confirmedFacts?: string[];
  direction?: ReelCreativeDirection;
};

const SCRIPT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["title", "hook", "scenes", "cta", "caption", "hashtags", "coverText"],
  properties: {
    title: { type: "string" },
    hook: { type: "string" },
    scenes: {
      type: "array",
      minItems: 3,
      maxItems: 6,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["voiceover", "visualBrief"],
        properties: { voiceover: { type: "string" }, visualBrief: { type: "string" } },
      },
    },
    cta: { type: "string" },
    caption: { type: "string" },
    hashtags: { type: "array", maxItems: 5, items: { type: "string" } },
    coverText: { type: "string" },
  },
} as const;

const cinematicScene = SCRIPT_SCHEMA.properties.scenes;
const DESIGN_SCRIPT_SCHEMA = {
  ...SCRIPT_SCHEMA,
  properties: { ...SCRIPT_SCHEMA.properties, scenes: { ...cinematicScene, items: {
    ...cinematicScene.items, required: [...cinematicScene.items.required, "accentWord", "design"],
    properties: { ...cinematicScene.items.properties,
      accentWord: { type: ["string", "null"] },
      design: {
        type: "object", additionalProperties: false, required: ["title", "tiles"],
        properties: { title: { type: "string" }, tiles: {
          type: "array", minItems: 1, maxItems: 3, items: {
            type: "object", additionalProperties: false, required: ["label", "icon"],
            properties: { label: { type: "string" }, icon: { type: "string", enum: DESIGN_ICONS } },
          },
        } },
      },
    },
  } } },
} as const;
const CINEMATIC_SCRIPT_SCHEMA = {
  ...SCRIPT_SCHEMA,
  required: [...SCRIPT_SCHEMA.required, "continuity"],
  properties: {
    ...SCRIPT_SCHEMA.properties,
    continuity: { type: "string" },
    scenes: {
      ...cinematicScene,
      items: {
        ...cinematicScene.items,
        required: [...cinematicScene.items.required, "motion", "accentWord"],
        properties: {
          ...cinematicScene.items.properties,
          accentWord: { type: ["string", "null"] },
          motion: {
            anyOf: [{ type: "null" }, {
              type: "object",
              additionalProperties: false,
              required: ["kind", "at", "x", "y", "targetX", "targetY"],
              properties: {
                kind: { type: "string", enum: REEL_MOTION_KINDS },
                at: { type: "number", minimum: 0.15, maximum: 0.75 },
                x: { type: "number", minimum: 0.2, maximum: 0.8 },
                y: { type: "number", minimum: 0.2, maximum: 0.57 },
                targetX: { type: "number", minimum: 0.2, maximum: 0.8 },
                targetY: { type: "number", minimum: 0.2, maximum: 0.57 },
              },
            }],
          },
        },
      },
    },
  },
} as const;

function outputText(body: Record<string, unknown>) {
  if (typeof body.output_text === "string") return body.output_text;
  const output = Array.isArray(body.output) ? body.output : [];
  for (const item of output) {
    const content = item && typeof item === "object" && Array.isArray((item as Record<string, unknown>).content) ? (item as Record<string, unknown>).content as Array<Record<string, unknown>> : [];
    for (const part of content) if (part.type === "output_text" && typeof part.text === "string") return part.text;
  }
  return "";
}

export function narrationText(script: Pick<ReelScript, "scenes">) {
  return script.scenes.map((scene) => scene.voiceover.trim()).join(" ");
}

export function estimatedNarrationSeconds(script: Pick<ReelScript, "scenes">) {
  return countWords(narrationText(script)) / ITALIAN_WORDS_PER_SECOND;
}

/** Errors that a single corrective rewrite of the script can fix (length and pacing only). */
export const REEL_SCRIPT_LENGTH_ERRORS = ["REEL_SCRIPT_TOO_LONG", "REEL_SCRIPT_TOO_SHORT", "REEL_SCRIPT_SCENES_INVALID"] as const;

const SOCIAL_PROOF = /\b(?:recension[ei]|testimonian(?:za|ze)|caso studio|casi studio|case study|\d\s*stelle|un(?:a)? (?:nostr[oa]|mi[oa]) client[ei]|i nostri clienti|abbiamo aiutato|ci ha scritto|mi ha scritto|clienti soddisfatti)\b/gi;

/** Deterministic anti-fabrication guard: every number and social-proof reference must exist in the source. */
export function unsupportedScriptClaims(script: ReelScript, source: ReelSource) {
  const sourceText = [source.topic, source.hook, source.caption, source.cta, ...(source.confirmedFacts ?? [])].filter(Boolean).join(" ").toLowerCase();
  const designText = script.scenes.filter(scene => validReelDesign(scene.design))
    .flatMap(scene => [scene.design!.title, ...scene.design!.tiles.map(tile => tile.label)]);
  const scriptText = [script.hook, narrationText(script), script.cta, script.caption, script.coverText, ...designText].join(" ");
  const issues: string[] = [];
  for (const number of scriptText.match(/\d+(?:[.,]\d+)?/g) ?? []) {
    if (!sourceText.includes(number.toLowerCase())) issues.push(`NUMBER_NOT_IN_SOURCE:${number}`);
  }
  for (const proof of scriptText.match(SOCIAL_PROOF) ?? []) {
    if (!sourceText.includes(proof.toLowerCase())) issues.push(`SOCIAL_PROOF_NOT_IN_SOURCE:${proof}`);
  }
  return [...new Set(issues)];
}

export function validateReelScript(script: ReelScript, source: ReelSource, policy: Pick<ReelDurationPolicy, "minSeconds" | "maxSeconds"> = DEFAULT_REEL_DURATION, exactScenes?: number, designed = false) {
  const errors: string[] = [];
  const targets = scriptTargets(policy);
  if (script.scenes.length < (exactScenes ?? targets.minScenes) || script.scenes.length > (exactScenes ?? targets.maxScenes)) errors.push("REEL_SCRIPT_SCENES_INVALID");
  if (script.scenes.some((scene) => scene.voiceover.trim().length < 12 || scene.voiceover.length > 260)) errors.push("REEL_SCRIPT_VOICEOVER_LENGTH");
  if (script.scenes.some((scene) => scene.visualBrief.trim().length < 30)) errors.push("REEL_SCRIPT_VISUAL_BRIEF_WEAK");
  const shotBriefs = script.scenes.map((scene) => scene.visualBrief.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, "").replace(/\s+/gu, " ").trim());
  if (new Set(shotBriefs).size < shotBriefs.length) errors.push("REEL_SCRIPT_REPEATED_SHOT");
  if (designed && script.scenes.some(scene => !validReelDesign(scene.design))) errors.push("REEL_GRAPHIC_BRIEF_INVALID");
  if (!designed && exactScenes && script.scenes.filter((scene) => validMotionDirection(scene.motion)).length < 2)
    errors.push("REEL_SCRIPT_MOTION_MISSING");
  const words = countWords(narrationText(script));
  if (words > targets.maxWords) errors.push("REEL_SCRIPT_TOO_LONG");
  if (words < Math.floor(targets.minWords * 0.9)) errors.push("REEL_SCRIPT_TOO_SHORT");
  if (!script.hook.trim() || script.hook.length > 90) errors.push("REEL_SCRIPT_HOOK_INVALID");
  if (script.caption.length > 2200) errors.push("REEL_SCRIPT_CAPTION_TOO_LONG");
  const editorialCta = source.direction?.editorial.cta;
  if (editorialCta != null && script.cta.trim() !== editorialCta) errors.push("REEL_SCRIPT_EDITORIAL_CTA");
  errors.push(...unsupportedScriptClaims(script, source));
  return errors;
}

export type ScriptRequestOptions = { policy?: Pick<ReelDurationPolicy, "minSeconds" | "maxSeconds">; feedback?: string | null; cinematic?: boolean; designed?: boolean; exactScenes?: number; fixedDurationSeconds?: number; italianDirection?: boolean };

/** Length instructions sent to the model; the same numbers are enforced by validateReelScript. */
export function scriptLengthInstructions(policy: Pick<ReelDurationPolicy, "minSeconds" | "maxSeconds">, exactScenes?: number) {
  const targets = scriptTargets(policy);
  const shots = exactScenes ? `Usa esattamente ${exactScenes} scene. La prima occupa circa un quinto della durata e le altre hanno la stessa lunghezza. Distribuisci le parole allo stesso modo.` : `Usa da ${targets.minScenes} a ${targets.maxScenes} scene.`;
  return `Durata complessiva del Reel: ${policy.minSeconds}-${policy.maxSeconds} secondi. Il voiceover complessivo (somma di tutte le scene) deve avere tra ${targets.minWords} e ${targets.maxWords} parole: conta le parole prima di rispondere. ${shots}`;
}

export function buildReelScriptPrompt(input: { source: ReelSource } & ScriptRequestOptions) {
  const policy = input.policy ?? DEFAULT_REEL_DURATION;
  const treatment = brandReelTreatment(input.source.direction?.brand.visualStyle);
  return {
    instructions: [
      `Sei un social media manager e video editor senior italiano. Trasformi un contenuto social GIÀ SCRITTO in uno script per un Reel verticale di ${policy.minSeconds}-${policy.maxSeconds} secondi.`,
      "Apri con un gesto, una domanda precisa o una situazione riconoscibile nei primi due secondi. Adatta il contenuto sorgente in un racconto con una svolta e una conclusione. Ogni voiceover è uno o due periodi brevi, scritti per essere detti a una persona.",
      "Rispetta tema, obiettivo, pilastro, taglio e intento editoriali del contenuto di partenza. Conserva la CTA editoriale esatta nel campo cta quando è indicata; se è una stringa vuota chiudi senza invito all'azione. Non sostituire l'argomento con un altro per inserire il marchio.",
      "Usa il nome del profilo nella sua forma esatta soltanto se pertinente al racconto. Non inventare nomi, clienti, loghi o persone che rappresentino il profilo. Applica la palette e lo stile del profilo quando il soggetto lo permette, con accenti leggibili nei dettagli e nel montaggio.",
      input.italianDirection ? "Scrivi da 70 a 75 parole di voce complessive in esattamente cinque scene. Usa periodi brevi, con parole italiane comuni. Scrivi in lettere eventuali numeri, evitando sigle e parole inglesi nel parlato. Conserva il significato della fonte." : scriptLengthInstructions(policy, input.exactScenes),
      input.fixedDurationSeconds ? `Il montaggio dura esattamente ${input.fixedDurationSeconds} secondi. Punta a una lettura naturale che lasci meno di un secondo al finale. Lascia il finale per un invito breve, accompagnato da un'azione che continua durante la pausa.` : "",
      input.designed ? [
        `Il Brand Kit fissa la regia per questa attività: ${REEL_VISUAL_DIRECTION[treatment].planning}`,
        "Regia per animazione vettoriale 9:16. design.title è il titolo in scena, massimo 42 caratteri. design.tiles contiene da 1 a 3 elementi che appariranno in sequenza mentre la voce li nomina. Ogni label è lunga al massimo 24 caratteri e descrive l'oggetto, l'azione o il passaggio concreto. Alterna un oggetto in primo piano e sequenze di azioni. visualBrief descrive cosa si muove e cosa deve risultare chiaro. accentWord è una singola parola pronunciata, oppure null.",
        input.italianDirection ? "Evita i puntini di sospensione. Una pausa breve può arrivare quando il gesto cambia, senza spezzare un concetto." : "Scrivi circa 70–77 parole totali, senza puntini di sospensione. Usa italianismi chiari al posto di sigle e parole inglesi quando non sono nomi di prodotto.",
      ].join("\n") : "",
      "Se la fonte è lunga, seleziona i punti più utili invece di comprimerli tutti: meglio meno concetti detti bene.",
      "Costruisci la progressione del montaggio con apertura, prova visiva e conseguenza. Ogni scena mostra un'informazione nuova. Mantieni gli elementi ricorrenti e fai avanzare gesto, inquadratura o stato dell'oggetto. Quando la voce spiega una scelta, il fotogramma mostra il dettaglio che la giustifica.",
      "Fai avanzare voce e immagini insieme. Apri su un fatto, una domanda o un contrasto immediatamente visibile. Posiziona le rivelazioni al momento in cui vengono pronunciate. Una scena può contenere più azioni concatenate, come selezione, risposta e conferma.",
      "Lingua: italiano contemporaneo parlato. Alterna frasi brevi e medie, usa virgole per il respiro e parole familiari. Scrivi i numeri e le sigle come si pronunciano. Evita ellissi, pause teatrali e sequenze difficili da articolare. Niente premesse da presentatore, slogan generici, indicazioni di recitazione, emoji o hashtag nel voiceover.",
      "Ogni visualBrief deve indicare come il gesto funziona nella realtà: orientamento e punto di contatto degli oggetti, anatomia, vestiti continui e posizione della mano prima e dopo l'azione. Se il gesto è complesso, mostrane un solo passaggio leggibile per scena.",
      "Regola critica: usa SOLO informazioni presenti nel contenuto sorgente. Non aggiungere numeri, prezzi, percentuali, risultati, recensioni, testimonianze, casi studio, nomi di clienti, esperienze personali o promesse non presenti nella fonte.",
      input.cinematic ? [
        `Il profilo usa sempre la stessa direzione visiva. ${REEL_VISUAL_DIRECTION[treatment].planning}`,
        "continuity: in massimo 320 caratteri fissa stile di disegno, palette, fondale, scala e forme ricorrenti. Il risultato di una ripresa prepara l'azione della successiva.",
        "accentWord: scegli una parola chiave già presente nella battuta di questa scena per evidenziarla nel sottotitolo, oppure null.",
      ].join("\n") : "",
      input.designed ? "" : input.cinematic
        ? "visualBrief: dirigi un'animazione verticale 9:16. Specifica stato iniziale, quale elemento si muove, cosa tocca o modifica, stato finale e raccordo. Inizia con azione visibile. Mostra la conseguenza abbastanza a lungo per leggerla. Tieni il soggetto lontano dai bordi e dallo spazio dei sottotitoli. Nessun volto riconoscibile, logo, scritta, watermark o numero dipinto nel video."
        : "visualBrief: dirigi una foto verticale 9:16 per scena. Alterna scala, punto di vista e soggetto, mantenendo la stessa luce e palette. Ogni immagine deve aggiungere un dettaglio al racconto. Nessun volto riconoscibile, logo o testo.",
      input.cinematic ? "motion: in due o tre scene scegli una reazione grafica disegnata in montaggio. TOUCH per una selezione, LINK per un flusso tra due punti, COMPARE per mettere in evidenza due alternative affiancate, CONFIRM per un cambio di stato riuscito. Usa null dove non serve. at indica la frazione di scena del gesto o della rivelazione. x/y e targetX/targetY sono coordinate normalizzate dall'alto a sinistra. Per TOUCH e CONFIRM ripeti x/y nei campi target. Per LINK e COMPARE indica due punti ben distinti; per COMPARE scegli lo stesso livello verticale. Indica nel visualBrief dove e quando si muovono gli elementi; i simboli saranno disegnati durante il montaggio." : "",
      "caption: caption Instagram per il Reel (max 1200 caratteri) coerente con lo script; hashtags: massimo 5, pertinenti, senza #. coverText: titolo di copertina di massimo 6 parole.",
      "Restituisci solo JSON conforme allo schema.",
      ...(input.feedback ? [`CORREZIONE RICHIESTA: ${input.feedback}`] : []),
    ].filter(Boolean).join("\n"),
    content: {
      brand: { name: input.source.profileName, industry: input.source.industry, tone: input.source.tone, ...input.source.direction?.brand },
      editorial: input.source.direction?.editorial,
      source: input.source,
    },
    schema: input.designed ? DESIGN_SCRIPT_SCHEMA : input.cinematic ? CINEMATIC_SCRIPT_SCHEMA : SCRIPT_SCHEMA,
  };
}

export async function generateReelScript(input: { apiKey: string; source: ReelSource; fetcher?: typeof fetch } & ScriptRequestOptions) {
  const fetcher = input.fetcher ?? fetch;
  const prompt = buildReelScriptPrompt(input);
  const response = await fetcher("https://api.openai.com/v1/responses", {
    method: "POST",
    headers: { authorization: `Bearer ${input.apiKey}`, "content-type": "application/json" },
    body: JSON.stringify({
      model: REEL_SCRIPT_MODEL,
      store: false,
      reasoning: { effort: "low" },
      instructions: prompt.instructions,
      input: JSON.stringify(prompt.content),
      text: { verbosity: "low", format: { type: "json_schema", name: "post_automatici_reel_script", strict: true, schema: prompt.schema } },
      max_output_tokens: input.cinematic || input.designed ? 2800 : 2200,
    }),
  });
  if (!response.ok) throw new Error(`OPENAI_REEL_SCRIPT_HTTP_${response.status}: ${await openAiErrorDetail(response)}`);
  const raw = await response.text();
  const body = JSON.parse(raw) as Record<string, unknown>;
  const text = outputText(body);
  if (!text) throw new Error("OPENAI_REEL_SCRIPT_EMPTY");
  const script = JSON.parse(text) as ReelScript;
  if (input.cinematic || input.designed) {
    script.visualTreatment = brandReelTreatment(input.source.direction?.brand.visualStyle);
    for (const scene of script.scenes) scene.accentWord = reelAccentWord(scene.accentWord, scene.voiceover) ?? null;
  }
  script.hashtags = script.hashtags.map((tag) => tag.replace(/^#/, "").trim()).filter(Boolean).slice(0, 5);
  const usage = body.usage && typeof body.usage === "object" ? body.usage as Record<string, unknown> : {};
  const inputTokens = Number(usage.input_tokens ?? 0) || 0;
  const outputTokens = Number(usage.output_tokens ?? 0) || 0;
  return { script, model: REEL_SCRIPT_MODEL, inputTokens, outputTokens, costUsd: estimateTerraCostUsd(inputTokens, outputTokens), responseId: typeof body.id === "string" ? body.id : null };
}
