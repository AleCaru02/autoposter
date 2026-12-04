export const plans = [
  { key: "essenziale", name: "Essenziale", description: "Per dare continuità a un profilo.", priceCents: 3900, profiles: 1, posts: 8, carousels: 2, stories: 4, reels: 2, images: 22 },
  { key: "crescita", name: "Crescita", description: "Per seguire due attività con un calendario regolare.", priceCents: 8900, profiles: 2, posts: 12, carousels: 3, stories: 6, reels: 4, images: 33 },
  { key: "studio", name: "Studio", description: "Per chi segue più brand e vuole produrre video ogni settimana.", priceCents: 18900, profiles: 3, posts: 16, carousels: 4, stories: 8, reels: 10, images: 44 },
] as const;

export type PlanKey = typeof plans[number]["key"];
export type MonthlyPrices = Partial<Record<PlanKey, number>>;

export function isPlanKey(value: unknown): value is PlanKey {
  return plans.some((plan) => plan.key === value);
}

export function monthlyPrice(cents: number) {
  return new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR", maximumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100);
}
