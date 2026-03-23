import { applyExperiments, type Options } from "@optimizely/edge-delivery";
import { HTMLRewriter } from "htmlrewriter";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

const BYPASS_HEADER = "x-optly-proxy-bypass";
const VMAP_COOKIE_MARKER = "$$VMAP";

const DUMMY_HTML = "<!DOCTYPE html><html><head></head><body></body></html>";

type CompatHeaders = Headers & {
  getSetCookie?: () => string[];
  getAll?: (name: string) => string[];
};

const SDK_CONTEXT = {
  waitUntil: (_promise: Promise<unknown>) => {
    void _promise;
  },
  passThroughOnException: () => {},
  props: {},
} as Parameters<typeof applyExperiments>[1];

/**
 * @optimizely/edge-delivery expects Cloudflare-style `headers.getAll('set-cookie')`.
 *
 * Next.js / Vercel use standard Web Headers where `getAll` is not available,
 * but `getSetCookie()` is available in Node runtime. We add a local adapter
 * on the specific headers instance we pass to the SDK.
 */
function withSetCookieCompat(headers: Headers): Headers {
  const compat = headers as CompatHeaders;

  if (typeof compat.getAll === "function") {
    return headers;
  }

  try {
    compat.getAll = (name: string) => {
      if (name.toLowerCase() === "set-cookie") {
        if (typeof compat.getSetCookie === "function") {
          return compat.getSetCookie();
        }

        const value = headers.get(name);
        return value ? [value] : [];
      }

      const value = headers.get(name);
      return value ? [value] : [];
    };
  } catch {
    // Ignore if runtime prevents extension.
  }

  return headers;
}

function getRequiredSnippetId() {
  const snippetId = process.env.OPTLY_SNIPPET_ID?.trim();

  if (!snippetId) {
    throw new Error("Missing required env var OPTLY_SNIPPET_ID");
  }

  return snippetId;
}

function getOptionalAccountId() {
  const raw = process.env.OPTLY_ACCOUNT_ID?.trim();

  if (!raw) {
    return undefined;
  }

  const parsed = Number(raw);

  if (!Number.isFinite(parsed)) {
    throw new Error("OPTLY_ACCOUNT_ID must be a number if set");
  }

  return parsed;
}

function shouldHandleRequest(request: NextRequest) {
  if (request.method !== "GET") {
    return false;
  }

  if (request.headers.get(BYPASS_HEADER) === "1") {
    return false;
  }

  const accept = request.headers.get("accept")?.toLowerCase() ?? "";
  return accept.includes("text/html");
}

function hasVmapCookie(request: NextRequest): boolean {
  const cookieHeader = request.headers.get("cookie") ?? "";
  return cookieHeader.includes(VMAP_COOKIE_MARKER);
}

function getOptions(control: Response): Options {
  const env = process.env.OPTLY_ENV?.trim() === "dev" ? "dev" : "prod";
  const fallback = process.env.OPTLY_FALLBACK?.trim() || "error";
  const logLevel = process.env.OPTLY_LOG_LEVEL?.trim() || "info";
  const position =
    process.env.OPTLY_POSITION?.trim() === "top" ? "top" : "bottom";
  const useEdgeDeliverySnippet =
    process.env.OPTLY_USE_EDGE_DELIVERY_SNIPPET?.trim() === "true";

  return {
    accountId: getOptionalAccountId(),
    snippetId: getRequiredSnippetId(),
    environment: env,
    fallback,
    isProd: env === "prod",
    position,
    useEdgeDeliverySnippet,
    control,
    rewriter: new HTMLRewriter() as unknown as Options["rewriter"],
    logLevel: logLevel as Options["logLevel"],
  };
}

function getSetCookieHeaders(headers: Headers): string[] {
  const compat = headers as CompatHeaders;

  if (typeof compat.getSetCookie === "function") {
    return compat.getSetCookie();
  }

  const raw = headers.get("set-cookie");
  return raw ? [raw] : [];
}

function extractCookiePairs(headers: Headers): string {
  const setCookies = getSetCookieHeaders(headers);
  const pairs: string[] = [];

  for (const header of setCookies) {
    // Set-Cookie format: name=value; attributes...
    const nameValue = header.split(";")[0]?.trim();

    if (nameValue) {
      pairs.push(nameValue);
    }
  }

  return pairs.join("; ");
}

function mergeCookies(existing: string, additional: string): string {
  if (!existing) return additional;
  if (!additional) return existing;
  return `${existing}; ${additional}`;
}

export async function proxy(request: NextRequest): Promise<Response> {
  if (!shouldHandleRequest(request)) {
    return NextResponse.next();
  }

  const isFirstVisit = !hasVmapCookie(request);
  let decisionCookies = "";

  if (isFirstVisit) {
    const dummyControl = new Response(DUMMY_HTML, {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8" },
    });
    withSetCookieCompat(dummyControl.headers);

    const preflight = await applyExperiments(
      request,
      SDK_CONTEXT,
      getOptions(dummyControl),
    );
    decisionCookies = extractCookiePairs(preflight.headers);
  }

  const existingCookies = request.headers.get("cookie") ?? "";
  const mergedCookieHeader = isFirstVisit
    ? mergeCookies(existingCookies, decisionCookies)
    : existingCookies;

  const controlHeaders = new Headers(request.headers);
  controlHeaders.set(BYPASS_HEADER, "1");
  controlHeaders.set("accept-encoding", "identity");
  if (mergedCookieHeader) {
    controlHeaders.set("cookie", mergedCookieHeader);
  }

  const controlRequest = new Request(request.url, {
    method: "GET",
    headers: controlHeaders,
    redirect: "manual",
  });

  const controlResponse = await fetch(controlRequest);
  withSetCookieCompat(controlResponse.headers);
  const control = controlResponse;

  const enrichedHeaders = new Headers(request.headers);

  if (isFirstVisit) {
    enrichedHeaders.set("cookie", mergedCookieHeader);
  }

  const enrichedRequest = new Request(request.url, {
    method: request.method,
    headers: enrichedHeaders,
  });

  const transformed = await applyExperiments(
    enrichedRequest,
    SDK_CONTEXT,
    getOptions(control),
  );

  const headers = new Headers(transformed.headers);
  headers.delete("content-encoding");
  headers.delete("content-length");
  headers.delete("etag");

  return new Response(transformed.body, {
    status: transformed.status,
    statusText: transformed.statusText,
    headers,
  });
}

export const config = {
  matcher: [
    {
      source:
        "/((?!api|_next/static|_next/image|_next/data|favicon.ico|robots.txt|sitemap.xml).*)",
      missing: [
        { type: "header", key: "next-router-prefetch" },
        { type: "header", key: "purpose", value: "prefetch" },
      ],
    },
  ],
};
