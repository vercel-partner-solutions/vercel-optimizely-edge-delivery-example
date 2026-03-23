import "server-only";

import type { CopyFieldContract, DecisionContext } from "./types";
import { getAssignedVariationId } from "./resolver";

type OptimizelyDatafile = {
  config?: {
    layers?: Array<{
      experiments?: Array<{
        id?: string;
        variations?: Array<{
          id?: string;
          actions?: Array<{
            changes?: Array<{
              type?: string;
              selector?: string;
              attributes?: Record<string, unknown>;
            }>;
          }>;
        }>;
      }>;
    }>;
  };
};

type CacheEntry = {
  expiresAt: number;
  datafile: OptimizelyDatafile | null;
};

let datafileCache: CacheEntry | null = null;

function getDatafileUrl() {
  const snippetId = process.env.OPTLY_SNIPPET_ID?.trim();

  if (!snippetId) {
    return null;
  }

  const accountId = process.env.OPTLY_ACCOUNT_ID?.trim();
  const host = process.env.OPTLY_ENV?.trim() === "dev"
    ? "optimizely-staging.s3.us-east-1.amazonaws.com"
    : "cdn.optimizely.com";

  if (accountId) {
    return `https://${host}/public/${accountId}/s/${snippetId}/web_sdk_v0.json`;
  }

  return `https://${host}/js/web_sdk_v0_${snippetId}.json`;
}

async function getDatafile(): Promise<OptimizelyDatafile | null> {
  const now = Date.now();

  if (datafileCache && datafileCache.expiresAt > now) {
    return datafileCache.datafile;
  }

  const url = getDatafileUrl();

  if (!url) {
    return null;
  }

  const ttlMs = Number(process.env.OPTLY_DATAFILE_TTL_MS ?? "30000");

  try {
    const res = await fetch(url, { cache: "no-store" });

    if (!res.ok) {
      datafileCache = { expiresAt: now + ttlMs, datafile: null };
      return null;
    }

    const datafile = (await res.json()) as OptimizelyDatafile;
    datafileCache = { expiresAt: now + ttlMs, datafile };
    return datafile;
  } catch {
    datafileCache = { expiresAt: now + ttlMs, datafile: null };
    return null;
  }
}

function findVariationCopy(
  datafile: OptimizelyDatafile,
  field: CopyFieldContract,
  variationId: string,
): string | null {
  const layers = datafile.config?.layers ?? [];

  for (const layer of layers) {
    const experiment = (layer.experiments ?? []).find(
      (exp) => exp.id === field.experimentId,
    );

    if (!experiment) {
      continue;
    }

    const variation = (experiment.variations ?? []).find(
      (item) => item.id === variationId,
    );

    if (!variation) {
      return null;
    }

    for (const action of variation.actions ?? []) {
      for (const change of action.changes ?? []) {
        if (change.type !== "attribute") {
          continue;
        }

        if (!change.selector || !field.selectors.includes(change.selector)) {
          continue;
        }

        const html = change.attributes?.html;

        if (typeof html === "string" && html.length > 0) {
          return html;
        }
      }
    }
  }

  return null;
}

export async function resolveCopyField(
  context: DecisionContext,
  field: CopyFieldContract,
): Promise<string> {
  const variationId = getAssignedVariationId(context, field.experimentId);

  if (!variationId) {
    return field.defaultValue;
  }

  const datafile = await getDatafile();

  if (!datafile) {
    return field.defaultValue;
  }

  const resolved = findVariationCopy(datafile, field, variationId);
  return resolved ?? field.defaultValue;
}
