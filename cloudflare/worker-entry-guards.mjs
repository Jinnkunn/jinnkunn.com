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

// With `STAGING_GATE=1` the staging site is private, so that what is published
// there stays unseen until it is published on production. A visitor who is not
// signed in reaches these addresses only: the sign-in itself, the admin API
// (each route checks its own caller, and the apps send a token, not a cookie),
// the password form, the deploy hook, and the files that browsers and crawlers
// ask for without cookies. Everything else is refused, whatever it would serve.
const STAGING_OPEN_PREFIXES = ["/api/auth/", "/api/site-admin/"];
const STAGING_OPEN_PATHS = new Set([
  "/api/site-auth",
  "/api/deploy",
  "/robots.txt",
  "/favicon.ico",
  "/apple-touch-icon.png",
  "/apple-touch-icon-precomposed.png",
  "/site.webmanifest",
  "/manifest.json",
  "/browserconfig.xml",
  "/safari-pinned-tab.svg",
]);

export function isApiPath(pathname) {
  const p = normalizePathname(pathname);
  return p === "/api" || p.startsWith("/api/");
}

/**
 * Whether staging answers this address without a sign-in. `pathname` is the
 * one `new URL()` gives, where `..` segments are resolved already, also when
 * they came as `%2e%2e`.
 */
export function isOpenOnStaging(pathname) {
  const raw = String(pathname || "");
  // Next.js decodes an address before it picks the route, so `/%61pi/search`
  // is the search. An open address needs no encoded dot, slash, backslash or
  // percent sign, and one of those could name a route outside its prefix.
  if (/%(?:2e|2f|5c|25)/i.test(raw) || raw.includes("\\") || raw.includes("//")) return false;
  const p = normalizePathname(raw);
  return STAGING_OPEN_PATHS.has(p) || STAGING_OPEN_PREFIXES.some((prefix) => p.startsWith(prefix));
}

// React Server Component payload requests share the page's pathname and are
// distinguished only by the `RSC` header / `_rsc` query param. Answering them
// with the prerendered HTML shell would make every <Link> prefetch download a
// whole document. A page of the active publication answers with a short 409,
// everything else reaches the OpenNext runtime.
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
// runtime (~0.4 s for RSS).

/** Rendered from the active publication, which the response names in a header. */
export const PUBLISHED_FEED_PATHS = Object.freeze([
  "/rss.xml",
  "/blog/rss.xml",
  "/sitemap-pages.xml",
  "/sitemap-blog.xml",
  "/sitemap-publications.xml",
  "/sitemap-teaching.xml",
]);

export const EDGE_CACHED_FEED_PATHS = Object.freeze([
  ...PUBLISHED_FEED_PATHS,
  "/sitemap.xml",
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

/**
 * Use the content ETag for conditional HTML GET/HEAD requests. Two different
 * publications can share a timestamp at HTTP-date's one-second precision.
 */
export function isNotModified(request, { etag } = {}) {
  const method = String(request?.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") return false;
  const headers = request?.headers;
  if (!headers || typeof headers.get !== "function") return false;
  const ifNoneMatch = headers.get("if-none-match")?.trim();
  const current = opaqueTag(etag);
  if (!ifNoneMatch || !current || current === '""') return false;
  const tags = ifNoneMatch.match(/(?:W\/)?"[^"]*"/g) ?? [];
  return ifNoneMatch === "*" || tags.some((tag) => opaqueTag(tag) === current);
}
