/**
 * Decision contract for Optimizely Web Experimentation.
 *
 * This is the single source of truth that both the proxy layer
 * and React server components use to agree on which variation
 * to render.
 */

/** A single experiment decision extracted from the sticky cookie. */
export interface ExperimentDecision {
  layerId: string;
  experimentId: string;
  variationId: string;
}

/** Full resolved decision context for the current request. */
export interface DecisionContext {
  visitorId: string | null;
  projectId: string | null;
  decisions: ExperimentDecision[];
  source: "sticky_cookie" | "default_control";
}

/**
 * Contract for a marketer-editable copy field.
 *
 * The field key is locked in code, but label values are resolved from Optimizely
 * change payloads at runtime using the assigned variation.
 */
export interface CopyFieldContract {
  key: string;
  experimentId: string;
  selectors: string[];
  defaultValue: string;
}
