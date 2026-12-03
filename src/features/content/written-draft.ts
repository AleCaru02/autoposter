import type { GeneratedSocialContent, SocialFormat, SocialProvider } from "../../../api/_lib/openai-text";

export const WRITTEN_DRAFT_SUMMARY = "Bozza scritta direttamente nello Studio";

export function createWrittenDraft(input: { topic: string; providers: SocialProvider[]; format: SocialFormat }): GeneratedSocialContent {
  const topic = input.topic.trim();
  if (!topic) throw new Error("Indica il tema della bozza.");
  if (!input.providers.length) throw new Error("Scegli almeno un social.");
  if (input.format !== "POST" && input.providers.some(provider => provider !== "INSTAGRAM")) {
    throw new Error("Per una storia o un carosello scegli Instagram. Per LinkedIn e Google scegli Post.");
  }
  return {
    editorialTopic: topic,
    editorialAngle: topic,
    strategySummary: WRITTEN_DRAFT_SUMMARY,
    variants: [...new Set(input.providers)].map(provider => ({
      provider, format: input.format, eligible: true, hook: "", caption: "", cta: null,
      hashtags: [], visualBrief: "", altText: "", factualBasis: [],
      ...(input.format === "CAROUSEL" ? {
        carouselSlides: ["Apertura", "Sviluppo", "Esempio", "Chiusura"].map((purpose, index) => ({
          position: index + 1, purpose, headline: "", body: "", hierarchy: "Titolo e testo",
          visualBrief: "", altText: "",
        })),
      } : {}),
    })),
  };
}

export function writtenDraftProblem(content: GeneratedSocialContent): string | null {
  if (content.strategySummary !== WRITTEN_DRAFT_SUMMARY) return null;
  for (const variant of content.variants) {
    if (variant.format === "CAROUSEL") {
      const slides = variant.carouselSlides ?? [];
      if (slides.length < 4 || slides.length > 10 || slides.some(slide => !slide.headline.trim())) {
        return "Completa un titolo per ciascuna delle 4–10 slide.";
      }
    } else if (!variant.hook.trim() && !variant.caption.trim()) {
      return "Scrivi il testo per ciascun social selezionato.";
    }
  }
  return null;
}
