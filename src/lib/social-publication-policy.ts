export const META_PUBLICATION_STATE = "pending_simulated" as const;

export function isMetaProvider(provider: string) {
  return provider === "INSTAGRAM" || provider === "FACEBOOK";
}
