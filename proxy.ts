import { applyExperiments, type Options } from "@optimizely/edge-delivery";
import { HTMLRewriter } from "htmlrewriter";
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";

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

  const accept = request.headers.get("accept")?.toLowerCase() ?? "";
  return accept.includes("text/html");
}

function hasVmapCookie(request: NextRequest): boolean {
  const cookieHeader = request.headers.get("cookie") ?? "";
  return cookieHeader.includes(VMAP_COOKIE_MARKER);
}

function getPreflightOptions(control: Response): Options {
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

/**
 * Extract `name=value` pairs from Set-Cookie headers, suitable for
 * merging into an outgoing `cookie` request header.
 */
function extractCookiePairs(headers: Headers): string {
  const setCookies = getSetCookieHeaders(headers);
  const pairs: string[] = [];

  for (const header of setCookies) {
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

/**
 * Assign-only proxy.
 *
 * On first visit (no VMAP cookie), runs a preflight decision call against
 * a dummy HTML document to force Optimizely to evaluate audiences and
 * assign a variation. The resulting assignment cookies are:
 *
 *   1. Forwarded upstream via request headers so the page render can read
 *      them immediately (first-request variation rendering).
 *   2. Set on the outgoing response so the browser persists them for
 *      subsequent requests.
 *
 * On repeat visits, the visitor already has VMAP cookies and the proxy
 * passes the request through with no additional work.
 *
 * This proxy does NOT fetch the rendered page or transform the response
 * HTML. Variation rendering is handled entirely by the app's page-layer
 * contract (see lib/optimizely/ and app/page.tsx).
 */
export async function proxy(request: NextRequest): Promise<Response> {
  if (!shouldHandleRequest(request)) {
    return NextResponse.next();
  }

  // Repeat visit: cookies already present, pass through.
  if (hasVmapCookie(request)) {
    return NextResponse.next();
  }

  // First visit: run preflight to get assignment cookies.
  const dummyControl = new Response(DUMMY_HTML, {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
  withSetCookieCompat(dummyControl.headers);

  const preflight = await applyExperiments(
    request,
    SDK_CONTEXT,
    getPreflightOptions(dummyControl),
  );

  const decisionCookiePairs = extractCookiePairs(preflight.headers);

  if (!decisionCookiePairs) {
    // No assignment produced (e.g. no active experiments). Pass through.
    return NextResponse.next();
  }

  // Forward assignment cookies upstream so the page render sees them
  // on this same request.
  const existingCookies = request.headers.get("cookie") ?? "";
  const mergedCookieHeader = mergeCookies(existingCookies, decisionCookiePairs);

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("cookie", mergedCookieHeader);

  const response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });

  // Set assignment cookies on the outgoing response so the browser
  // persists them for subsequent requests.
  const setCookieHeaders = getSetCookieHeaders(preflight.headers);

  for (const setCookie of setCookieHeaders) {
    response.headers.append("set-cookie", setCookie);
  }

  return response;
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
