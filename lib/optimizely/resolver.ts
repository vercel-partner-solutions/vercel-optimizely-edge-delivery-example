import "server-only";

import type { DecisionContext } from "./types";

/**
 * Resolve the assigned variation ID for a specific experiment.
 */
export function getAssignedVariationId(
  context: DecisionContext,
  experimentId: string,
): string | null {
  const decision = context.decisions.find((d) => d.experimentId === experimentId);
  return decision?.variationId ?? null;
}
