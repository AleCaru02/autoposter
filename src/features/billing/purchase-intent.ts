import { isPlanKey } from "./plans";

const KEY = "piano-social-purchase";

export function purchasePath() {
  const plan = sessionStorage.getItem(KEY);
  return isPlanKey(plan) || plan === "su-misura" ? `/abbonamento?piano=${plan}` : null;
}

export function selectPurchase(plan: string) {
  if (isPlanKey(plan) || plan === "su-misura") sessionStorage.setItem(KEY, plan);
}

export function clearPurchase() {
  sessionStorage.removeItem(KEY);
}
