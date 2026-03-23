import type { CopyFieldContract } from "./types";

/**
 * Contract-driven copy fields.
 *
 * Fields are locked in code for hydration safety, but copy values are not locked.
 * Marketers can change values in Optimizely and this app resolves those at runtime
 * from the assigned variation's payload.
 */

export const homepageCtaLabelField: CopyFieldContract = {
  key: "homepage.cta.primary.label",
  experimentId: "6092829953359872",
  // First selector is the preferred stable contract selector.
  // Second selector keeps backward compatibility with earlier experiments.
  selectors: [
    '[data-optly-field="homepage.cta.primary.label"]',
    ".border-black\\/\\[\\.08\\]",
  ],
  defaultValue: "Documentation",
};
