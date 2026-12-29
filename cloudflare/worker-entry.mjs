import openNextWorker from "../.open-next/worker.js";
import {
  isStagingStaticShellAuthorized,
  parseCookieHeader,
} from "./staging-static-auth.mjs";
import {
  isStaticProtectionSatisfied,
  pickStaticProtectedRule,
} from "./static-shell-protection.mjs";
import { handleMobileSummaryRequest } from "./mobile-summary-direct.mjs";
import { runOwnerAlerts } from "./owner-alerts.mjs";
import { CV_PATH, SITE_CONFIG_SOURCE, cvUrlFromSiteConfig } from "../lib/shared/cv-link.ts";
import { PUBLICATION_BASELINE_PATH } from "../lib/shared/publication-snapshot.mjs";
import { privatePasswordShellPath, sharePictureAssetPath, workerOverlayKey, STATIC_POLICY_PATH } from "../lib/shared/static-release.ts";
import { withBaselineSecurityHeaders } from "../lib/shared/security-headers.mjs";
import { micrositeAt, micrositeRoutes } from "../lib/shared/microsites.ts";
import { micrositeFileResponse } from "./microsite-files.mjs";
import { PUBLIC_ASSET_CACHE } from "../lib/shared/static-asset-cache.mjs";
import {
  EDGE_CACHED_FEED_PATHS,
  PUBLISHED_FEED_PATHS,
  edgeFeedCacheKey,
  isApiPath,
  isEdgeCacheableFeedResponse,
  isInternalStaticAssetPath,
  isNotModified,
  isOpenOnStaging,
  isRscRequest,
  normalizePathname,
  shouldBypassStatic,
} from "./worker-entry-guards.mjs";

function staticAssetPathForRoute(pathname) {
  const p = normalizePathname(pathname);
  if (p === "/") return ["/__static/index.html", "/__static/index", "/__static/"];
  return [`/__static${p}.html`, `/__static${p}/index.html`, `/__static${p}`];
}

function isRedirectStatus(status) {
  return status === 301 || status === 302 || status === 307 || status === 308;
}

function cloneStaticRequest(original, targetUrl, method = original.method) {
  return new Request(targetUrl.toString(), {
    method,
    headers: original.headers,
    redirect: "manual",
  });
}

let staticProtectionPolicyPromise = null;
let staticProtectionPolicyLoadedAt = 0;
let staticOverlayManifest = null;
let staticOverlayManifestLoadedAt = 0;
const STATIC_OVERLAY_MANIFEST_TTL_MS = 5_000;
const RSC_VARY = "RSC, Next-Router-Prefetch, Next-Router-State-Tree";

function stagingGateEnabled(env) {
  return String(env?.STAGING_GATE || "") === "1";
}

// Whether a request to staging comes with the session of a site admin.
function signedInToStaging(request, env) {
  return isStagingStaticShellAuthorized(request, env).catch(() => false);
}

// What staging gives a visitor who is not signed in, at an address that is not
// open: nothing of the site. A script reads the status, and a browser is taken
// to the sign-in and back, as the Next.js middleware does for a page.
function refuseSignedOut(request) {
  const url = new URL(request.url);
  const headers = { "cache-control": "private, no-store" };
  if (isApiPath(url.pathname)) return new Response(null, { status: 401, headers });
  const signIn = new URL("/api/auth/signin", url);
  signIn.searchParams.set("callbackUrl", `${normalizePathname(url.pathname)}${url.search}`);
  return new Response(null, { status: 302, headers: { ...headers, location: signIn.toString() } });
}

function staticOverlayEnabled(env) {
  return String(env?.STATIC_SHELL_OVERLAY || "") === "1";
}

function staticOverlayDb(env) {
  const db = env?.SITE_ADMIN_DB;
  return db && typeof db.prepare === "function" ? db : null;
}

async function loadStaticOverlayManifest(env) {
  if (!staticOverlayEnabled(env)) return null;
  const db = staticOverlayDb(env);
  if (!db) return null;
  const now = Date.now();
  if (
    staticOverlayManifest &&
    now - staticOverlayManifestLoadedAt < STATIC_OVERLAY_MANIFEST_TTL_MS
  ) {
    return staticOverlayManifest;
  }
  try {
    const result = await db
      .prepare("SELECT asset_path FROM static_shell_overlays")
      .all();
    const rows = Array.isArray(result?.results) ? result.results : [];
    staticOverlayManifest = new Set(
      rows
        .map((row) => String(row?.asset_path || ""))
        .filter(
          (assetPath) =>
            assetPath.startsWith("/__static/") ||
            assetPath.startsWith("/_next/static/"),
        ),
    );
    staticOverlayManifestLoadedAt = now;
    return staticOverlayManifest;
  } catch {
    staticOverlayManifest = new Set();
    staticOverlayManifestLoadedAt = now;
    return staticOverlayManifest;
  }
}

async function fetchStaticOverlay(env, assetPath) {
  const manifest = await loadStaticOverlayManifest(env);
  if (!manifest || !manifest.has(assetPath)) return null;
  const db = staticOverlayDb(env);
  if (!db) return null;
  try {
    const row = await db
      .prepare(
        `SELECT body, content_type, content_sha, updated_at
           FROM static_shell_overlays
          WHERE asset_path = ?
          LIMIT 1`,
      )
      .bind(assetPath)
      .first();
    if (!row || typeof row.body !== "string") return null;
    return row;
  } catch {
    return null;
  }
}

async function loadStaticProtectionPolicy(request, env) {
  const now = Date.now();
  if (
    !staticProtectionPolicyPromise ||
    now - staticProtectionPolicyLoadedAt >= STATIC_OVERLAY_MANIFEST_TTL_MS
  ) {
    staticProtectionPolicyLoadedAt = now;
    staticProtectionPolicyPromise = (async () => {
      const overlay = await fetchStaticOverlay(
        env,
        "/__static/protected-routes-policy.json",
      );
      if (overlay?.body) {
        try {
          return JSON.parse(overlay.body);
        } catch {
          // Fall through to bundled ASSETS.
        }
      }
      return loadBundledProtectionPolicy(request, env);
    })();
  }
  return staticProtectionPolicyPromise;
}

async function loadBundledProtectionPolicy(request, env) {
  const policyUrl = new URL(STATIC_POLICY_PATH, request.url);
  const res = await env.ASSETS.fetch(cloneStaticRequest(request, policyUrl, "GET"));
  return res?.ok ? res.json().catch(() => null) : null;
}

function resolveProtectedRouteSecret(env) {
  return (
    env?.SITE_PROTECTED_ROUTE_SECRET ||
    env?.NEXTAUTH_SECRET ||
    env?.AUTH_SECRET ||
    ""
  );
}

async function shouldDeferProtectedRouteToOpenNext(request, env, pathname) {
  const policy = await loadStaticProtectionPolicy(request, env);
  if (!policy) return true;
  const rule = pickStaticProtectedRule(pathname, policy);
  if (!rule) return false;
  return !(await isStaticProtectionSatisfied(
    rule,
    request.headers.get("cookie") || "",
    parseCookieHeader,
    resolveProtectedRouteSecret(env),
  ));
}

async function fetchStaticAssetWithRedirects(request, env, assetPath) {
  const originUrl = new URL(request.url);
  originUrl.pathname = assetPath;
  // Static shell asset keys do not include route query params such as ?theme=light.
  originUrl.search = "";

  let currentUrl = originUrl;
  let response = await env.ASSETS.fetch(cloneStaticRequest(request, currentUrl, "GET"));

  for (let i = 0; i < 2 && response && isRedirectStatus(response.status); i += 1) {
    const location = response.headers.get("location");
    if (!location) break;
    currentUrl = new URL(location, currentUrl);
    response = await env.ASSETS.fetch(cloneStaticRequest(request, currentUrl, "GET"));
  }
  return response;
}

function overlayShellResponse(request, overlay, protectedRoute) {
  const headers = {
    "cache-control": protectedRoute ? "private, no-store" : "public, max-age=0, must-revalidate",
    "x-static-shell": "1",
    "x-static-shell-path": overlay.asset_path,
    "x-static-overlay": "1",
    "x-publication-snapshot": overlay.publication_sha,
    vary: RSC_VARY,
  };
  if (!protectedRoute && overlay.content_sha) {
    const etag = `"${overlay.content_sha}"`;
    headers.etag = etag;
    if (isNotModified(request, { etag })) {
      return new Response(null, { status: 304, headers });
    }
  }
  return new Response(request.method === "HEAD" ? null : overlay.body, { headers: {
    "content-type": overlay.content_type || "text/html; charset=utf-8",
    ...headers,
  } });
}

function requireDocumentNavigation() {
  return new Response(null, { status: 409, headers: { "cache-control": "no-store", vary: RSC_VARY } });
}

function redirectToPasswordPrompt(request, ruleId) {
  const url = new URL(request.url);
  const next = url.pathname + url.search;
  url.pathname = "/auth";
  url.search = "";
  url.searchParams.set("next", next);
  url.searchParams.set("rid", ruleId);
  return new Response(null, { status: 302, headers: {
    location: url.toString(), "cache-control": "private, no-store", vary: RSC_VARY,
  } });
}

async function enforceVersionedRouteAccess(request, env, pathname, rule) {
  if (!rule) return null;
  if (rule.auth === "password") {
    // Do not hand a password challenge to a client router prefetch.
    if (isRscRequest(request)) return requireDocumentNavigation();
    const unlocked = await isStaticProtectionSatisfied(rule, request.headers.get("cookie") || "", parseCookieHeader, resolveProtectedRouteSecret(env));
    return unlocked ? null : redirectToPasswordPrompt(request, rule.id);
  }
  const bundled = await loadBundledProtectionPolicy(request, env);
  const bundledRule = bundled && pickStaticProtectedRule(pathname, bundled);
  if (bundledRule?.id === rule.id && bundledRule.auth === rule.auth && bundledRule.token === rule.token) return null;
  return new Response("This page requires access.", { status: 403, headers: { "cache-control": "private, no-store" } });
}

// `/cv` has no HTML of its own: it leads to the file chosen in the published
// settings. One statement reads that choice and the access rules from the same
// generation. Without a choice, `/cv` is an address like any other.
async function tryRedirectToCv(request, env, key) {
  const row = await staticOverlayDb(env).prepare(`SELECT policy.body AS policy,
    json_extract(baseline.body, ?) AS site_config
    FROM static_shell_overlay_active a
    JOIN static_shell_overlay_versions policy ON policy.snapshot_id = a.snapshot_id AND policy.asset_path = ?
    JOIN static_shell_overlay_versions baseline ON baseline.snapshot_id = a.snapshot_id AND baseline.asset_path = ?
    WHERE a.worker_version_id = ? LIMIT 1`)
    .bind(`$.sources."${SITE_CONFIG_SOURCE}"`, STATIC_POLICY_PATH, PUBLICATION_BASELINE_PATH, key).first();
  const cvUrl = cvUrlFromSiteConfig(row?.site_config);
  if (!cvUrl) return null;
  const policy = JSON.parse(row.policy);
  if (!Array.isArray(policy?.rules)) throw new Error("Active publication is unavailable.");
  const rule = pickStaticProtectedRule(CV_PATH, policy);
  const accessResponse = await enforceVersionedRouteAccess(request, env, CV_PATH, rule);
  // A GitHub rule still requires Next.js session checks.
  if (accessResponse || rule?.auth === "github") return accessResponse;
  if (isRscRequest(request)) return requireDocumentNavigation();
  return new Response(null, { status: 302, headers: {
    location: cvUrl, "cache-control": "no-store", vary: RSC_VARY,
  } });
}

// The picture that other sites show for a link belongs to the same publication
// as its page. Only public pages have one.
async function serveSharePicture(request, env, key, assetPath) {
  let picture;
  if (key) {
    picture = await staticOverlayDb(env).prepare(`SELECT v.body, v.content_sha FROM static_shell_overlay_active a
      LEFT JOIN static_shell_overlay_versions v ON v.snapshot_id = a.snapshot_id AND v.asset_path = ?
      WHERE a.worker_version_id = ? LIMIT 1`).bind(assetPath, key).first();
    if (!picture) throw new Error("Active publication is unavailable.");
  } else {
    const bundled = await fetchStaticAssetWithRedirects(request, env, assetPath);
    picture = { body: bundled?.ok ? await bundled.text() : null };
  }
  if (!picture.body) {
    // Old addresses stay in posts elsewhere, and a picture may not have been drawn.
    return new Response(null, { status: 302, headers: {
      location: new URL("/assets/profile.png", request.url).toString(), "cache-control": "no-store",
    } });
  }
  const headers = { "cache-control": PUBLIC_ASSET_CACHE };
  if (picture.content_sha) headers.etag = `"${picture.content_sha}"`;
  if (isNotModified(request, { etag: headers.etag })) return new Response(null, { status: 304, headers });
  const jpeg = Uint8Array.from(atob(JSON.parse(picture.body)), (char) => char.charCodeAt(0));
  return new Response(request.method === "HEAD" ? null : jpeg, { headers: { "content-type": "image/jpeg", ...headers } });
}

// The address where visitors find a page or post that has another address by
// now. Site Admin saves a rename before it is published, so until then that is
// still the earlier address. The table of renames is the one saved file that is
// read without a publication; every address of a page leads to its latest one.
async function findPublishedAddress(env, key, pathname, policy) {
  const isPost = pathname.startsWith("/blog/");
  const slug = pathname.replace(/^\/(?:blog\/|pages\/)?/, "");
  try {
    const db = staticOverlayDb(env);
    const file = await db.prepare("SELECT CAST(body AS TEXT) AS body FROM content_files WHERE rel_path = 'redirects.json'").first();
    const renames = JSON.parse(file?.body ?? "{}")[isPost ? "posts" : "pages"] ?? {};
    const latest = typeof renames[slug] === "string" ? renames[slug] : slug;
    for (const other of [latest, ...Object.keys(renames).filter((old) => renames[old] === latest)]) {
      if (other === slug) continue;
      const address = `${isPost ? "/blog/" : "/"}${other}`;
      // The publication has no HTML for a page behind GitHub sign-in.
      if (pickStaticProtectedRule(address, policy)?.auth === "github") return address;
      const published = await db.prepare(`SELECT 1 FROM static_shell_overlay_active a
        JOIN static_shell_overlay_versions v ON v.snapshot_id = a.snapshot_id AND v.asset_path IN (?, ?, ?, ?)
        WHERE a.worker_version_id = ? LIMIT 1`)
        .bind(...staticAssetPathForRoute(address), privatePasswordShellPath(address), key).first();
      if (published) return address;
    }
  } catch {
    // Without the table this is an address like any other.
  }
  return "";
}

function redirectToAddress(request, address) {
  const url = new URL(request.url);
  url.pathname = address;
  // Browsers ask again each time: a new page may be created at the old address.
  return new Response(null, { status: 308, headers: {
    location: url.toString(), "cache-control": "public, max-age=0, must-revalidate", vary: RSC_VARY,
  } });
}

async function tryServeVersionedShell(request, env, key, pathname) {
  if (shouldBypassStatic(pathname)) return null;
  if (pathname === CV_PATH) {
    const cvResponse = await tryRedirectToCv(request, env, key);
    if (cvResponse) return cvResponse;
  }
  const [html, index, raw] = staticAssetPathForRoute(pathname);
  const passwordAsset = privatePasswordShellPath(pathname);
  // One statement pins the policy and the route HTML to the same generation,
  // even if a publication activates during this request.
  const row = await staticOverlayDb(env).prepare(`SELECT route.asset_path, route.body, route.content_type, route.content_sha,
    policy.body AS policy, json_extract(status.body, '$.publicationSnapshotSha') AS publication_sha
    FROM static_shell_overlay_active a
    LEFT JOIN static_shell_overlay_versions policy ON policy.snapshot_id = a.snapshot_id AND policy.asset_path = ?
    LEFT JOIN static_shell_overlay_versions status ON status.snapshot_id = a.snapshot_id AND status.asset_path = '/__static/content-overlay-status.json'
    LEFT JOIN static_shell_overlay_versions route ON route.snapshot_id = a.snapshot_id AND route.asset_path IN (?, ?, ?, ?)
    WHERE a.worker_version_id = ? ORDER BY CASE route.asset_path WHEN ? THEN 0 WHEN ? THEN 1 WHEN ? THEN 2 ELSE 3 END LIMIT 1`)
    .bind(STATIC_POLICY_PATH, html, index, raw, passwordAsset, key, passwordAsset, html, index).first();
  const policy = row?.policy ? JSON.parse(row.policy) : null;
  if (!Array.isArray(policy?.rules) || !/^[a-f0-9]{64}$/.test(row.publication_sha)) throw new Error("Active publication is unavailable.");
  const rule = pickStaticProtectedRule(pathname, policy);
  if (row.asset_path === passwordAsset && rule?.auth !== "password") throw new Error("Protected publication is unavailable.");
  // Before the access check, because the other address asks for its own password.
  if (!row.asset_path && rule?.auth !== "github") {
    const address = await findPublishedAddress(env, key, pathname, policy);
    if (address) return isRscRequest(request) ? requireDocumentNavigation() : redirectToAddress(request, address);
  }
  const accessResponse = await enforceVersionedRouteAccess(request, env, pathname, rule);
  // A matching bundled GitHub rule still requires Next.js session checks.
  if (accessResponse || rule?.auth === "github") return accessResponse;
  if (!row.asset_path) {
    // An omitted document must not reappear from the older bundled build.
    for (const assetPath of [html, index, raw]) {
      if ((await fetchStaticAssetWithRedirects(request, env, assetPath))?.ok) {
        return new Response("Not Found", { status: 404, headers: { "cache-control": "no-store" } });
      }
    }
    return null;
  }
  // A publication holds HTML only, and the runtime cannot render these pages:
  // their sources are not in the bundle. A non-RSC response makes Next fall
  // back to a fresh document navigation.
  if (isRscRequest(request)) return requireDocumentNavigation();
  return overlayShellResponse(request, row, Boolean(rule));
}

async function tryServeStaticShell(request, env, pathname = normalizePathname(new URL(request.url).pathname)) {
  if (shouldBypassStatic(pathname)) return null;
  // An RSC payload request shares the page pathname; serving the HTML shell
  // here breaks client-side navigation.
  if (isRscRequest(request)) return null;
  if (await shouldDeferProtectedRouteToOpenNext(request, env, pathname)) return null;

  const assetPaths = staticAssetPathForRoute(pathname);
  for (const assetPath of assetPaths) {
    const overlay = await fetchStaticOverlay(env, assetPath);
    if (overlay?.body) {
      const headers = new Headers();
      headers.set(
        "content-type",
        String(overlay.content_type || "text/html; charset=utf-8"),
      );
      headers.set("cache-control", "public, max-age=0, must-revalidate");
      headers.set("etag", `"${String(overlay.content_sha || "")}"`);
      headers.set("x-static-shell", "1");
      headers.set("x-static-shell-path", assetPath);
      headers.set("x-static-overlay", "1");
      // The same URL yields HTML here and an RSC payload from OpenNext.
      headers.set("vary", RSC_VARY);
      if (overlay.content_sha && isNotModified(request, { etag: headers.get("etag") })) {
        headers.delete("content-type");
        return new Response(null, { status: 304, headers });
      }
      return new Response(request.method === "HEAD" ? null : overlay.body, {
        status: 200,
        headers,
      });
    }

    const res = await fetchStaticAssetWithRedirects(request, env, assetPath);
    // The client's validators are forwarded, so the asset server may answer
    // 304 for the shell it already holds. That is a hit, not a miss to hand
    // to OpenNext.
    if (res?.status === 304) {
      const headers = new Headers(res.headers);
      headers.set("x-static-shell", "1");
      headers.set("x-static-shell-path", assetPath);
      headers.set("vary", RSC_VARY);
      return new Response(null, { status: 304, headers });
    }
    if (!res || !res.ok) continue;

    const headers = new Headers(res.headers);
    headers.set("x-static-shell", "1");
    headers.set("x-static-shell-path", assetPath);
    headers.set("vary", RSC_VARY);
    return new Response(request.method === "HEAD" ? null : res.body, {
      status: res.status,
      statusText: res.statusText,
      headers,
    });
  }
  return null;
}

async function tryServeNextStaticAsset(request, env) {
  const url = new URL(request.url);
  const pathname = normalizePathname(url.pathname);
  if (!pathname.startsWith("/_next/static/")) return null;

  const key = workerOverlayKey(env);
  const overlay = key ? await staticOverlayDb(env).prepare(`SELECT v.body, v.content_type, v.content_sha
    FROM static_shell_overlay_active a JOIN static_shell_overlay_versions v
      ON v.snapshot_id IN (a.snapshot_id, a.previous_snapshot_id) AND v.asset_path = ?
    WHERE a.worker_version_id = ? ORDER BY v.snapshot_id = a.snapshot_id DESC LIMIT 1`).bind(pathname, key).first()
    : await fetchStaticOverlay(env, pathname);
  if (overlay?.body) {
    const headers = new Headers();
    headers.set(
      "content-type",
      String(overlay.content_type || "application/octet-stream"),
    );
    headers.set("cache-control", "public, max-age=31536000, immutable");
    headers.set("etag", `"${String(overlay.content_sha || "")}"`);
    headers.set("x-static-overlay", "1");
    headers.set("x-static-overlay-path", pathname);
    return new Response(request.method === "HEAD" ? null : overlay.body, {
      status: 200,
      headers,
    });
  }

  const assetUrl = new URL(request.url);
  assetUrl.search = "";
  const bundled = await env.ASSETS.fetch(
    cloneStaticRequest(request, assetUrl, request.method),
  );
  if (!bundled?.ok) return null;
  return bundled;
}

/**
 * Requests the Worker answers itself, without the OpenNext runtime: internal
 * key-space 404s, the direct mobile summary API, `/_next/static` assets, and
 * public pages served from the prerendered static shell or a D1 overlay.
 * Returns `null` to hand the request to OpenNext.
 */
async function respondAtEdge(request, env) {
  if (new URL(request.url).pathname.startsWith("/__admin/")) return new Response("Not found", { status: 404 });
  const method = String(request.method || "GET").toUpperCase();
  const url = new URL(request.url);
  const overlayKey = workerOverlayKey(env);
  // Reject direct hits on the internal shell key space before anything else.
  // `[assets] run_worker_first = ["/__static/*"]` in wrangler.toml routes these
  // here instead of letting the asset server answer them.
  if (isInternalStaticAssetPath(url.pathname)) {
    return new Response("Not Found", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  // Staging keeps content private until it is published on production. The
  // Next.js middleware asks for the sign-in on pages only: it lets `/api/*`,
  // the sitemaps and `/auth` through. A list of addresses to refuse would not
  // hold either, because Next.js decodes an address before it picks the route.
  // So the sign-in is decided here, for every address and before anything is
  // read, and only the addresses of `isOpenOnStaging` answer without it.
  const signedIn = stagingGateEnabled(env) && (await signedInToStaging(request, env));
  if (stagingGateEnabled(env) && !signedIn && !isOpenOnStaging(url.pathname)) return refuseSignedOut(request);
  const pathname = normalizePathname(url.pathname);
  const microsite = micrositeRoutes.get(pathname);
  if (!microsite && micrositeAt(pathname)) {
    return new Response(null, { status: 404, headers: { "cache-control": "no-store" } });
  }
  const authorization = String(request.headers.get("authorization") || "").trim();
  if (
    normalizePathname(url.pathname) === "/api/site-admin/mobile/summary" &&
    /^Bearer\s+\S+/i.test(authorization)
  ) {
    return handleMobileSummaryRequest(request, env);
  }
  // A page is only read. None takes a form: the password form posts to
  // /api/site-auth. Next.js refuses other methods on a page that has a route of
  // its own, but renders a page of a [slug] route again. Rendering MDX needs
  // `new Function`, which a Worker forbids, so that request ended in a 500.
  if (method !== "GET" && method !== "HEAD" && (microsite || !shouldBypassStatic(pathname))) {
    return new Response("Method Not Allowed", {
      status: 405,
      headers: { allow: "GET, HEAD", "cache-control": "no-store", "content-type": "text/plain; charset=utf-8" },
    });
  }
  if (
    (method === "GET" || method === "HEAD") &&
    normalizePathname(url.pathname).startsWith("/_next/static/")
  ) {
    const staticAsset = await tryServeNextStaticAsset(request, env);
    if (staticAsset) return staticAsset;
  }
  // On staging only a signed-in visitor gets a page or a picture of the
  // publication. None of the addresses that stay open is a page.
  if (method === "GET" || method === "HEAD") {
    try {
      if (!stagingGateEnabled(env) || signedIn) {
        const sharePicture = sharePictureAssetPath(url.pathname);
        if (sharePicture) return await serveSharePicture(request, env, overlayKey, sharePicture);
        // Assets inherit the page's access rules and disappear with it. A
        // validator or Range for a video must never be applied to the HTML.
        const file = microsite && microsite.kind !== "page" ? microsite : null;
        const pageRequest = file ? new Request(request.url, {
          method: "HEAD", headers: { cookie: request.headers.get("cookie") || "" },
        }) : request;
        const page = file?.page ?? pathname;
        const staticRes = overlayKey
          ? await tryServeVersionedShell(pageRequest, env, overlayKey, page)
          : await tryServeStaticShell(pageRequest, env, page);
        if (file) {
          if (!staticRes) return new Response(null, { status: 404 });
          if (staticRes.status !== 200) return staticRes;
          const asset = await micrositeFileResponse(request, env, file);
          if (stagingGateEnabled(env) || staticRes.headers.get("cache-control")?.includes("private")) {
            asset.headers.set("cache-control", "private, no-store");
          }
          return asset;
        }
        if (staticRes) return staticRes;
      }
    } catch {
      if (overlayKey) return new Response("Publication temporarily unavailable", { status: 503, headers: { "cache-control": "no-store" } });
      // Fall through to OpenNext runtime.
    }
  }
  return null;
}

// Feed routes skip the static HTML shell. Resolve the active access policy
// before consulting the shared cache, including for uncached methods.
async function feedPublicationFor(request, env) {
  const pathname = normalizePathname(new URL(request.url).pathname);
  if (!EDGE_CACHED_FEED_PATHS.includes(pathname)) return null;
  const workerVersion = workerOverlayKey(env);
  if (!workerVersion) return null;
  // On staging only a signed-in visitor gets this far, see `respondAtEdge`.
  const stagingGate = stagingGateEnabled(env);
  try {
    const row = await staticOverlayDb(env).prepare(`SELECT policy.body AS policy,
        json_extract(status.body, '$.publicationSnapshotSha') AS publication_sha
      FROM static_shell_overlay_active a
      JOIN static_shell_overlay_versions policy ON policy.snapshot_id = a.snapshot_id AND policy.asset_path = ?
      JOIN static_shell_overlay_versions status
        ON status.snapshot_id = a.snapshot_id AND status.asset_path = '/__static/content-overlay-status.json'
      WHERE a.worker_version_id = ? LIMIT 1`).bind(STATIC_POLICY_PATH, workerVersion).first();
    const policy = row?.policy ? JSON.parse(row.policy) : null;
    if (!Array.isArray(policy?.rules) || !/^[a-f0-9]{64}$/.test(row?.publication_sha)) {
      throw new Error("Active publication is unavailable.");
    }
    const rule = pickStaticProtectedRule(pathname, policy);
    const response = await enforceVersionedRouteAccess(request, env, pathname, rule);
    if (response) return { response };
    if (rule || stagingGate) return { requiresPrivateResponse: true };

    // A rule in the deployed middleware may still require authentication.
    const bundled = await loadBundledProtectionPolicy(request, env);
    if (!Array.isArray(bundled?.rules) || pickStaticProtectedRule(pathname, bundled)) {
      return { requiresPrivateResponse: true };
    }
    return {
      cacheKey: edgeFeedCacheKey(request, { workerVersion, publicationSha: row.publication_sha }),
      snapshotSha: PUBLISHED_FEED_PATHS.includes(pathname) ? row.publication_sha : undefined,
    };
  } catch {
    return { response: new Response("Publication temporarily unavailable", {
      status: 503, headers: { "cache-control": "no-store" },
    }) };
  }
}

async function renderWithOpenNext(request, env, ctx) {
  const feed = await feedPublicationFor(request, env);
  if (feed?.response) return withBaselineSecurityHeaders(feed.response);
  const feedKey = feed?.cacheKey;
  const cache = feedKey ? globalThis.caches?.default : null;
  const cacheRequest = cache ? new Request(feedKey, { method: "GET" }) : null;
  if (cache) {
    const hit = await cache.match(cacheRequest).catch(() => null);
    if (hit) {
      const response = new Response(hit.body, hit);
      response.headers.set("x-edge-cache", "HIT");
      return response;
    }
  }
  const rendered = await openNextWorker.fetch(request, env, ctx);
  // An open address of staging with no route behind it gets the site's "Page
  // not found" page, which shows the menu and the published announcement.
  if (
    rendered.status === 404 && stagingGateEnabled(env) &&
    /^text\/html\b/i.test(rendered.headers.get("content-type") || "") &&
    !(await signedInToStaging(request, env))
  ) {
    rendered.body?.cancel().catch(() => {});
    return withBaselineSecurityHeaders(new Response(null, { status: 404, headers: { "cache-control": "private, no-store" } }));
  }
  if (feed?.requiresPrivateResponse) {
    const response = new Response(rendered.body, rendered);
    response.headers.set("cache-control", "private, no-store");
    return response;
  }
  // A publication may activate while OpenNext renders a feed. Cache the
  // response only when it was rendered from the generation in the key.
  if (!cache || !isEdgeCacheableFeedResponse(rendered, feed.snapshotSha)) return rendered;
  const response = new Response(rendered.body, rendered);
  response.headers.set("x-edge-cache", "MISS");
  ctx?.waitUntil?.(cache.put(cacheRequest, response.clone()).catch(() => {}));
  return response;
}

async function answer(request, env, ctx) {
  const edgeResponse = await respondAtEdge(request, env);
  if (
    edgeResponse?.status === 404 &&
    (request.method === "GET" || request.method === "HEAD") &&
    micrositeAt(normalizePathname(new URL(request.url).pathname))
  ) {
    // Use the same Next entry as any missing page. Resolve it internally so
    // a trailing slash doesn't redirect and an unknown path can never select
    // a bundled route. The staging gate has already checked the original URL.
    edgeResponse.body?.cancel().catch(() => {});
    const missing = new Request(new URL("/_not-found", request.url), {
      method: request.method,
      headers: { cookie: request.headers.get("cookie") || "" },
    });
    return renderWithOpenNext(missing, env, ctx);
  }
  // Responses built here never pass through next.config.mjs `headers()`, and
  // overlay HTML does not come from the asset server's `_headers` either, so
  // production public pages shipped with no HSTS/nosniff/Referrer-Policy/
  // X-Frame-Options/Permissions-Policy. Every edge response leaves through
  // this one exit, which adds whichever baseline headers are missing.
  if (edgeResponse) return withBaselineSecurityHeaders(edgeResponse);
  return renderWithOpenNext(request, env, ctx);
}

const worker = {
  async fetch(request, env, ctx) {
    const response = await answer(request, env, ctx);
    const microsite = micrositeRoutes.get(normalizePathname(new URL(request.url).pathname));
    if (!stagingGateEnabled(env) && !microsite?.unlisted) return response;
    // Search engines found the staging address and kept its sign-in page.
    const unlisted = new Response(response.body, response);
    unlisted.headers.set("x-robots-tag", "noindex, nofollow");
    if (microsite?.unlisted && microsite.kind === "page" && (response.ok || response.status === 304)) {
      // Keep the reviewed document intact. Cloudflare otherwise injects its
      // analytics beacon and prefetches download links as page navigations.
      if (stagingGateEnabled(env)) unlisted.headers.set("cache-control", "private, no-store");
      unlisted.headers.append("cache-control", "no-transform");
      // An explicit empty ruleset ({}) overrides Speed Brain without a fetch.
      unlisted.headers.set("speculation-rules", '"data:application/speculationrules+json,%7B%7D"');
    }
    return unlisted;
  },

  // Only production has a schedule, see [env.production.triggers] in wrangler.toml.
  async scheduled(_controller, env) {
    await runOwnerAlerts(env);
  },
};

export default worker;
