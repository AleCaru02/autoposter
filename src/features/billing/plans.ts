export const plans = [
  { key: "essenziale", name: "Essenziale", description: "Per dare continuità a un profilo.", profiles: 1, texts: 30, images: 10 },
  { key: "crescita", name: "Crescita", description: "Per seguire più attività e pubblicare con regolarità.", profiles: 3, texts: 90, images: 40 },
  { key: "studio", name: "Studio", description: "Per chi gestisce più brand e ha bisogno di più spazio.", profiles: 8, texts: 200, images: 100 },
] as const;

export type PlanKey = typeof plans[number]["key"];
export type MonthlyPrices = Partial<Record<PlanKey, number>>;

export function isPlanKey(value: unknown): value is PlanKey {
  return plans.some((plan) => plan.key === value);
}

export function monthlyPrice(cents: number) {
  return new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR", maximumFractionDigits: cents % 100 ? 2 : 0 }).format(cents / 100);
}
