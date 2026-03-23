import "server-only";

import type { ReadonlyRequestCookies } from "next/dist/server/web/spec-extension/adapters/request-cookies";
import type { DecisionContext, ExperimentDecision } from "./types";

/**
 * Cookie name prefixes used by Optimizely Edge Delivery.
 *
 * Sticky decision cookie format (from observed behavior):
 *   Name:  OPTY$$<visitorId>$$<projectId>$$VMAP
 *   Value: <layerId>_<experimentId>_<variationId>
 *
 * Multiple decisions are separated by `~` in the value.
 */
const VMAP_SUFFIX = "$$VMAP";
const COOKIE_SEPARATOR = "$$";
const DECISION_SEPARATOR = "~";
const DECISION_FIELD_SEPARATOR = "_";
const VISITOR_ID_COOKIE = "optimizelyEndUserId";

/**
 * Parse a single VMAP decision string like "4863794812289024_6092829953359872_6651513813073920"
 * into a structured ExperimentDecision.
 */
function parseDecisionString(raw: string): ExperimentDecision | null {
  const parts = raw.split(DECISION_FIELD_SEPARATOR);

  if (parts.length < 3) {
    return null;
  }

  const [layerId, experimentId, variationId] = parts;

  if (!layerId || !experimentId || !variationId) {
    return null;
  }

  return { layerId, experimentId, variationId };
}

/**
 * Parse all VMAP cookie(s) from the request cookie jar.
 *
 * Cookie name pattern: OPTY$$<visitorId>$$<projectId>$$VMAP
 * Cookie value pattern: <layerId>_<experimentId>_<variationId>[~<layerId>_<experimentId>_<variationId>...]
 */
function parseVmapCookies(
  cookieStore: ReadonlyRequestCookies,
): {
  visitorId: string | null;
  projectId: string | null;
  decisions: ExperimentDecision[];
} {
  const decisions: ExperimentDecision[] = [];
  let visitorId: string | null = null;
  let projectId: string | null = null;

  const allCookies = cookieStore.getAll();

  for (const cookie of allCookies) {
    if (!cookie.name.endsWith(VMAP_SUFFIX)) {
      continue;
    }

    // Parse name: OPTY$$<visitorId>$$<projectId>$$VMAP
    const nameParts = cookie.name.split(COOKIE_SEPARATOR);

    // Expect: ["OPTY", visitorId, projectId, "VMAP"]
    if (nameParts.length >= 4) {
      visitorId = nameParts[1] || visitorId;
      projectId = nameParts[2] || projectId;
    }

    if (!cookie.value) {
      continue;
    }

    // Parse value: may contain multiple decisions separated by ~
    const decisionStrings = cookie.value.split(DECISION_SEPARATOR);

    for (const decisionString of decisionStrings) {
      const decision = parseDecisionString(decisionString.trim());

      if (decision) {
        decisions.push(decision);
      }
    }
  }

  return { visitorId, projectId, decisions };
}

/**
 * Build the full DecisionContext from request cookies.
 *
 * Returns a "default_control" context with empty decisions
 * when no sticky cookie is present (first-ever visit).
 */
export function getDecisionContext(
  cookieStore: ReadonlyRequestCookies,
): DecisionContext {
  const visitorIdCookie = cookieStore.get(VISITOR_ID_COOKIE);
  const { visitorId: vmapVisitorId, projectId, decisions } =
    parseVmapCookies(cookieStore);

  const visitorId = visitorIdCookie?.value || vmapVisitorId;

  if (decisions.length === 0) {
    return {
      visitorId,
      projectId,
      decisions: [],
      source: "default_control",
    };
  }

  return {
    visitorId,
    projectId,
    decisions,
    source: "sticky_cookie",
  };
}
