// Pure request-path guards shared by the Worker entrypoint and its tests.
// Kept out of worker-entry.mjs so tests can import them without pulling in
// `../.open-next/worker.js`, which only exists after a Cloudflare build.

const BYPASS_PREFIXES = [
  "/api/", "/site-admin", "/auth", "/_next/", "/assets/", "/styles/",
  "/fonts/", "/web_image/", "/notion-assets/", "/cdn-cgi/", "/.well-known/",
];

export function shouldBypassStatic(pathname) {
  if (!pathname) return true;
  if (pathname === "/blog/list" || pathname.startsWith("/blog/list/")) return true;
  if (/^\/[0-9a-f]{32}$/i.test(pathname)) return true;
  if (BYPASS_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(prefix))) return true;
  return (pathname.split("/").pop() || "").includes(".");
}

export function normalizePathname(pathname) {
  const raw = String(pathname || "").trim();
  if (!raw || raw === "/") return "/";
  const withLeading = raw.startsWith("/") ? raw : `/${raw}`;
  return withLeading.replace(/\/+$/, "") || "/";
}

// `/__static/*` is the internal key space the Worker reads through
// `env.ASSETS.fetch()`. It must never be addressable from outside: serving it
// directly would hand out prerendered HTML for password-protected routes
// without ever running `shouldDeferProtectedRouteToOpenNext`.
export function isInternalStaticAssetPath(pathname) {
  const p = normalizePathname(pathname);
  return p === "/__static" || p.startsWith("/__static/");
}

// React Server Component payload requests share the page's pathname and are
// distinguished only by the `RSC` header / `_rsc` query param. Answering them
// with the prerendered HTML shell makes the router fall back to a hard
// navigation and makes every <Link> prefetch download a whole document, so
// these must always reach the OpenNext runtime.
export function isRscRequest(request) {
  if (!request) return false;
  const headers = request.headers;
  if (headers && typeof headers.get === "function") {
    if (headers.get("rsc")) return true;
    if (headers.get("next-router-prefetch")) return true;
    if (headers.get("next-router-state-tree")) return true;
  }
  try {
    return new URL(request.url).searchParams.has("_rsc");
  } catch {
    return false;
  }
}

// Machine-readable endpoints that feed readers and crawlers poll. They render
// the same bytes for every visitor and change only when a publication or a
// Worker version is activated, but each request otherwise ran the OpenNext
// runtime (~0.4 s for RSS) against the Workers Free CPU budget.
export const RSS_FEED_PATHS = Object.freeze(["/rss.xml", "/blog/rss.xml"]);

export const EDGE_CACHED_FEED_PATHS = Object.freeze([
  ...RSS_FEED_PATHS,
  "/sitemap.xml",
  "/sitemap-pages.xml",
  "/sitemap-blog.xml",
  "/sitemap-publications.xml",
  "/sitemap-teaching.xml",
  "/llms.txt",
]);

const PUBLICATION_SHA = /^[a-f0-9]{64}$/;
const WORKER_VERSION = /^[a-z0-9-]{1,80}$/i;

export function isEdgeCachedFeedRequest(request) {
  if (!request || String(request.method || "GET").toUpperCase() !== "GET") return false;
  if (isRscRequest(request)) return false;
  try {
    return EDGE_CACHED_FEED_PATHS.includes(new URL(request.url).pathname);
  } catch {
    return false;
  }
}

/**
 * Cache API key for a feed, or `null` when it must not be cached. The Worker
 * version and the active publication snapshot are part of the key, so a deploy
 * or a content publication switches to a new entry instead of serving the old
 * one until it expires. The query string is dropped so `?<random>` cannot
 * force a fresh render on every request.
 */
export function edgeFeedCacheKey(request, { workerVersion, publicationSha } = {}) {
  if (!isEdgeCachedFeedRequest(request)) return null;
  if (!WORKER_VERSION.test(String(workerVersion || ""))) return null;
  if (!PUBLICATION_SHA.test(String(publicationSha || ""))) return null;
  const url = new URL(request.url);
  return `${url.origin}/__edge-cache/feed/${workerVersion}/${publicationSha}${url.pathname}`;
}

/** Only a plain public 200, from the expected snapshot when supplied, is stored. */
export function isEdgeCacheableFeedResponse(response, publicationSha) {
  if (!response || response.status !== 200) return false;
  const headers = response.headers;
  if (!headers || typeof headers.get !== "function") return false;
  if (publicationSha && headers.get("x-publication-snapshot") !== publicationSha) return false;
  if (headers.get("set-cookie")) return false;
  if (String(headers.get("vary") || "").trim() === "*") return false;
  const cacheControl = String(headers.get("cache-control") || "").toLowerCase();
  if (!/\bpublic\b/.test(cacheControl)) return false;
  if (/\b(private|no-store|no-cache)\b/.test(cacheControl)) return false;
  const maxAge = /\bmax-age=(\d+)/.exec(cacheControl);
  return Boolean(maxAge && Number(maxAge[1]) > 0);
}

function opaqueTag(tag) {
  return String(tag || "").trim().replace(/^W\//, "");
}

/** HTTP-date for a millisecond timestamp, truncated to whole seconds. */
export function httpDate(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(Math.floor(n / 1000) * 1000).toUTCString();
}

/**
 * Conditional GET/HEAD check for a public HTML response (RFC 9110 §13.1).
 * `If-None-Match` decides alone when present (weak comparison, `*` matches);
 * otherwise `If-Modified-Since` must equal `lastModifiedMs` at one-second
 * precision. Exact match (nginx's default) rather than "not newer than": a
 * Worker rollback re-serves an older activation whose timestamp is earlier
 * than the copy the browser holds, and that copy references the newer
 * build's assets. The caller must only pass validators that change whenever
 * the response body can change.
 */
export function isNotModified(request, { etag, lastModifiedMs } = {}) {
  const method = String(request?.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") return false;
  const headers = request?.headers;
  if (!headers || typeof headers.get !== "function") return false;
  const ifNoneMatch = headers.get("if-none-match");
  if (ifNoneMatch !== null) {
    const current = opaqueTag(etag);
    if (!current || current === '""') return false;
    return ifNoneMatch.split(",").some((tag) => {
      const t = tag.trim();
      return t === "*" || opaqueTag(t) === current;
    });
  }
  const ifModifiedSince = Date.parse(String(headers.get("if-modified-since") || ""));
  const modified = Number(lastModifiedMs);
  if (!Number.isFinite(ifModifiedSince) || !Number.isFinite(modified) || modified <= 0) return false;
  return Math.floor(modified / 1000) * 1000 === ifModifiedSince;
}
