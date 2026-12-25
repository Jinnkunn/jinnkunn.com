import "server-only";

import generatedContentRoutes from "@/content/generated/content-routes.json";
import { getProtectedRoutes } from "@/lib/protected-routes";
import { getRoutesManifest, type RouteManifestItem } from "@/lib/routes-manifest";
import {
  buildParentByPageIdMap,
  lookupPageIdForPath,
  pickProtectedRule,
} from "@/lib/routes/strategy";
import { getSiteConfig } from "@/lib/site-config";
import {
  normalizeSitemapAutoExclude,
  shouldAutoExcludeFromSitemap,
  type SitemapAutoExcludeConfig,
} from "@/lib/shared/sitemap-policy";
import { HIERARCHY_TRAVERSAL_LIMIT } from "@/lib/shared/hierarchy";
import type { ProtectedRoute } from "@/lib/shared/protected-route";
import { canonicalizeRoutePath, compactId, normalizeRoutePath } from "@/lib/shared/route-utils";
import { parseSitemapExcludeEntries } from "@/lib/shared/sitemap-excludes";
import { readContentJson } from "@/lib/server/content-json";

export type SitemapNode = {
  routePath: string;
  title: string;
  parentRoutePath: string;
};

export type SitemapTreeRow = {
  routePath: string;
  title: string;
  parentRoutePath: string;
  depth: number;
};

export type SitemapSnapshot = {
  nodes: Map<string, SitemapNode>;
  routeMtimeMs: Map<string, number>;
  routeTitles: Map<string, string>;
};

type SitemapExclusionContext = {
  routesMap: Record<string, unknown>;
  parentByPageId: Record<string, string>;
  protectedRules: ProtectedRoute[];
  manualPathPrefixes: string[];
  manualPageIds: Set<string>;
  autoExclude: SitemapAutoExcludeConfig;
};

const EXCLUDED_EXACT = new Set<string>(["/auth", "/site-admin", "/blog/list", "/list"]);
const EXCLUDED_PREFIXES = ["/_next", "/api/", "/site-admin/", "/auth/", "/blog/list/", "/list/"];
const EXTRA_ROUTES = ["/blog", "/calendar", "/sitemap"];

/** A public page. `lastmodMs` is 0 when nothing says when it last changed. */
export type SitemapPage = {
  routePath: string;
  title: string;
  lastmodMs: number;
};

/**
 * What a sitemap is made from: the public pages, and the settings that leave
 * some of them out. The build has one copy, compiled into the Worker. Every
 * publication has its own (`lib/server/published-sitemap.ts`).
 */
export type SitemapSource = {
  /** Neither drafts nor pages behind a password. */
  pages: SitemapPage[];
  protectedRules: ProtectedRoute[];
  /** `content.sitemapExcludes` of the site settings. */
  sitemapExcludes: unknown;
  /** `content.sitemapAutoExclude` of the site settings. */
  sitemapAutoExclude: unknown;
};

// Build-time facts for every `content/pages/**.mdx` + `content/posts/**.mdx`
// file, written by `scripts/build/prebuild.mjs`. Read from JSON — never from
// the MDX itself: wrangler only bundles `content/**/*.json` as Data modules, so
// an `fs.readFileSync` of an .mdx always fails on the Worker and used to be
// swallowed, which silently collapsed the production sitemap to 4 URLs.
type GeneratedContentRoute = {
  routePath: string;
  kind: string;
  title: string;
  draft: boolean;
  protected: boolean;
  lastmod: string | null;
};

type RouteSources = {
  routeMtimeMs: Map<string, number>;
  routeTitles: Map<string, string>;
};

function isPublicSitemapRoute(routePath: string): boolean {
  const p = normalizeRoutePath(routePath || "/") || "/";
  if (/^\/[0-9a-f]{32}$/i.test(p)) return false;
  if (EXCLUDED_EXACT.has(p)) return false;
  for (const prefix of EXCLUDED_PREFIXES) {
    if (p.startsWith(prefix)) return false;
  }
  return true;
}

function displayTitleFromRoute(routePath: string): string {
  if (routePath === "/") return "Home";
  const seg = routePath.split("/").filter(Boolean).at(-1) || "";
  const decoded = decodeURIComponent(seg);
  const name = decoded.replace(/[-_]+/g, " ").trim() || decoded || "Untitled";
  return name.charAt(0).toUpperCase() + name.slice(1);
}

function parseGeneratedContentRoutes(raw: unknown): {
  routes: GeneratedContentRoute[];
  skipped: number;
} {
  if (!Array.isArray(raw)) return { routes: [], skipped: 0 };
  const routes: GeneratedContentRoute[] = [];
  let skipped = 0;
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      skipped += 1;
      continue;
    }
    const row = item as Record<string, unknown>;
    const routePath = canonicalizeRoutePath(String(row.routePath || ""));
    if (!routePath) {
      skipped += 1;
      continue;
    }
    const lastmod = typeof row.lastmod === "string" && row.lastmod.trim() ? row.lastmod.trim() : null;
    routes.push({
      routePath,
      kind: String(row.kind || ""),
      title: String(row.title || ""),
      draft: Boolean(row.draft),
      protected: Boolean(row.protected),
      lastmod,
    });
  }
  return { routes, skipped };
}

function readGeneratedContentRoutes(): GeneratedContentRoute[] {
  // A local override (content/local, content/filesystem) wins so dev servers
  // and the site-admin preview see unpublished edits; otherwise fall back to
  // the JSON baked into the bundle.
  const override = readContentJson("content-routes.json");
  const { routes, skipped } = parseGeneratedContentRoutes(override ?? generatedContentRoutes);

  // Never fail silently: an empty or malformed index is exactly how the
  // production sitemap lost every page and post.
  if (skipped > 0) {
    console.warn(`[sitemap] content-routes.json: skipped ${skipped} malformed entr${skipped === 1 ? "y" : "ies"}`);
  }
  if (routes.length === 0) {
    console.warn(
      "[sitemap] content-routes.json produced 0 routes; the sitemap will only contain static routes. " +
        "Re-run `node scripts/build/prebuild.mjs`.",
    );
  }
  return routes;
}

/** Every address that this build has a page for, protected pages included. */
export function builtRoutePaths(): string[] {
  const pages = readGeneratedContentRoutes().filter((row) => !row.draft).map((row) => row.routePath);
  return [...new Set(["/", ...EXTRA_ROUTES, ...pages])];
}

function contentRouteLastmodMs(lastmod: string | null): number {
  if (!lastmod) return 0;
  const ms = Date.parse(lastmod);
  return Number.isFinite(ms) ? ms : 0;
}

function collectContentRoutes(): SitemapPage[] {
  const out = new Map<string, SitemapPage>();
  for (const row of readGeneratedContentRoutes()) {
    if (row.draft) continue;
    // A password-gated route returns the unlock form to a crawler, so listing it
    // just advertises the gate and the URL. Keep it out of the sitemap.
    if (row.protected) continue;
    if (out.has(row.routePath)) continue;
    out.set(row.routePath, {
      routePath: row.routePath,
      title: row.title,
      lastmodMs: contentRouteLastmodMs(row.lastmod),
    });
  }
  return Array.from(out.values());
}

function candidateScore(item: RouteManifestItem, canonicalRoute: string): number {
  let score = 0;
  const raw = normalizeRoutePath(item.routePath || "/") || "/";
  if (raw === canonicalRoute) score += 20;
  if (item.kind === "page") score += 10;
  if (item.kind === "database") score += 5;
  if (item.title.trim()) score += 1;
  return score;
}

function pickManifestByCanonicalRoute(items: RouteManifestItem[]): Map<string, RouteManifestItem> {
  const out = new Map<string, RouteManifestItem>();
  for (const item of items) {
    const canonicalRoute = canonicalizeRoutePath(item.routePath);
    if (!canonicalRoute) continue;
    if (!isPublicSitemapRoute(canonicalRoute)) continue;
    const prev = out.get(canonicalRoute);
    if (!prev || candidateScore(item, canonicalRoute) > candidateScore(prev, canonicalRoute)) {
      out.set(canonicalRoute, item);
    }
  }
  return out;
}

function resolveParentRoutePath(
  routePath: string,
  hintedParentRoute: string,
  allRoutes: Set<string>,
): string {
  if (routePath === "/") return "";
  const hinted = canonicalizeRoutePath(hintedParentRoute);
  if (hinted && hinted !== routePath && allRoutes.has(hinted)) return hinted;

  const segs = routePath.split("/").filter(Boolean);
  for (let i = segs.length - 1; i >= 1; i--) {
    const prefix = `/${segs.slice(0, i).join("/")}`;
    if (allRoutes.has(prefix)) return prefix;
  }
  return allRoutes.has("/") ? "/" : "";
}

export function compareRoutePath(a: string, b: string): number {
  if (a === "/" && b !== "/") return -1;
  if (b === "/" && a !== "/") return 1;
  return a.localeCompare(b);
}

function normalizeIsoTimestamp(value: string): string | null {
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString();
}

/** A page with no date on record gets none: a made-up one teaches crawlers to ignore them all. */
export function resolveLastmod(mtimeMs: number | undefined): string | null {
  if (typeof mtimeMs === "number" && Number.isFinite(mtimeMs) && mtimeMs > 0) {
    return new Date(mtimeMs).toISOString();
  }
  return null;
}

export function latestLastmod(values: Array<string | null>): string | null {
  let latest: string | null = null;
  let latestMs = -1;
  for (const value of values) {
    if (!value) continue;
    const normalized = normalizeIsoTimestamp(value);
    if (!normalized) continue;
    const ms = Date.parse(normalized);
    if (ms > latestMs) {
      latestMs = ms;
      latest = normalized;
    }
  }
  return latest;
}

function buildRoutesMap(items: RouteManifestItem[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const it of items) {
    const p = normalizeRoutePath(it.routePath);
    if (!p) continue;
    out[p] = String(it.id || "");
  }
  return out;
}

function normalizeManualExcludePaths(paths: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of paths) {
    const p = canonicalizeRoutePath(raw);
    if (!p || seen.has(p)) continue;
    seen.add(p);
    out.push(p);
  }
  out.sort((a, b) => b.length - a.length);
  return out;
}

/** The pages and settings that this build was made from. */
export function bundledSitemapSource(): SitemapSource {
  const cfg = getSiteConfig();
  return {
    pages: collectContentRoutes(),
    protectedRules: getProtectedRoutes(),
    sitemapExcludes: cfg.content?.sitemapExcludes,
    sitemapAutoExclude: cfg.content?.sitemapAutoExclude,
  };
}

function createSitemapExclusionContext(items: RouteManifestItem[], source: SitemapSource): SitemapExclusionContext {
  const rawManual = parseSitemapExcludeEntries(source.sitemapExcludes || []);
  const manualPathPrefixes: string[] = [];
  const manualPageIds = new Set<string>();

  for (const entry of rawManual) {
    const id = compactId(entry);
    if (id) {
      manualPageIds.add(id);
      continue;
    }
    manualPathPrefixes.push(entry);
  }

  return {
    routesMap: buildRoutesMap(items),
    parentByPageId: buildParentByPageIdMap(items),
    protectedRules: source.protectedRules,
    manualPathPrefixes: normalizeManualExcludePaths(manualPathPrefixes),
    manualPageIds,
    autoExclude: normalizeSitemapAutoExclude(source.sitemapAutoExclude),
  };
}

function isPageDescendantOfAny(
  pageId: string,
  ancestors: Set<string>,
  parentByPageId: Record<string, string>,
): boolean {
  let cur = compactId(pageId);
  let guard = 0;
  while (cur && guard++ < HIERARCHY_TRAVERSAL_LIMIT) {
    if (ancestors.has(cur)) return true;
    cur = compactId(parentByPageId[cur] || "");
  }
  return false;
}

function isManuallyExcluded(routePath: string, ctx: SitemapExclusionContext): boolean {
  for (const prefix of ctx.manualPathPrefixes) {
    if (routePath === prefix || routePath.startsWith(`${prefix}/`)) return true;
  }
  if (!ctx.manualPageIds.size) return false;
  const pageId = lookupPageIdForPath(routePath, ctx.routesMap);
  if (!pageId) return false;
  return isPageDescendantOfAny(pageId, ctx.manualPageIds, ctx.parentByPageId);
}

function isProtectedExcluded(routePath: string, ctx: SitemapExclusionContext): boolean {
  if (!ctx.protectedRules.length) return false;
  return Boolean(pickProtectedRule(routePath, ctx.protectedRules, ctx.routesMap, ctx.parentByPageId));
}

function isExcludedFromSitemap(routePath: string, ctx: SitemapExclusionContext): boolean {
  if (isProtectedExcluded(routePath, ctx)) return true;
  if (isManuallyExcluded(routePath, ctx)) return true;
  if (shouldAutoExcludeFromSitemap(routePath, ctx.autoExclude)) return true;
  return false;
}

function collectRouteSources(ctx: SitemapExclusionContext, pages: SitemapPage[]): RouteSources {
  const routeMtimeMs = new Map<string, number>();
  const routeTitles = new Map<string, string>();
  const tryAdd = (rawRoute: string, mtimeMs = 0, title = "") => {
    const canonical = canonicalizeRoutePath(rawRoute);
    if (!canonical) return;
    if (!isPublicSitemapRoute(canonical)) return;
    if (isExcludedFromSitemap(canonical, ctx)) return;
    const prev = routeMtimeMs.get(canonical);
    if (typeof prev === "number") {
      routeMtimeMs.set(canonical, Math.max(prev, mtimeMs));
    } else {
      routeMtimeMs.set(canonical, mtimeMs);
    }
    const cleanTitle = String(title || "").trim();
    if (cleanTitle && !routeTitles.has(canonical)) routeTitles.set(canonical, cleanTitle);
  };

  // The list of posts changes when its newest post does.
  let newestPostMs = 0;
  for (const route of pages) {
    tryAdd(route.routePath, route.lastmodMs, route.title);
    if (route.routePath.startsWith("/blog/")) newestPostMs = Math.max(newestPostMs, route.lastmodMs);
  }
  for (const extraRoute of EXTRA_ROUTES) tryAdd(extraRoute);
  tryAdd("/blog", newestPostMs);
  tryAdd("/");
  return { routeMtimeMs, routeTitles };
}

/**
 * The pages a sitemap lists and how they nest. Without a source it is the list
 * of this build, which is right for a page that is itself built, like /sitemap.
 * A sitemap rendered for a request passes the source of the active publication.
 */
export function collectSitemapSnapshot(source: SitemapSource = bundledSitemapSource()): SitemapSnapshot {
  // Names the pages, nests them, and resolves the old rules that know a page by
  // its id. It is a file of the repository, the same in every build of a commit,
  // so a publication does not bring its own.
  const manifest = getRoutesManifest();
  const exclusionCtx = createSitemapExclusionContext(manifest, source);
  const { routeMtimeMs, routeTitles } = collectRouteSources(exclusionCtx, source.pages);
  const routes = new Set(routeMtimeMs.keys());
  const manifestByRoute = pickManifestByCanonicalRoute(manifest);
  const nodes = new Map<string, SitemapNode>();

  const sortedRoutes = Array.from(routes).sort(compareRoutePath);
  for (const routePath of sortedRoutes) {
    const matched = manifestByRoute.get(routePath);
    const title =
      routePath === "/"
        ? "Home"
        : (matched?.title?.trim() || routeTitles.get(routePath) || displayTitleFromRoute(routePath));
    const parentRoutePath = resolveParentRoutePath(
      routePath,
      matched?.parentRoutePath || "",
      routes,
    );
    nodes.set(routePath, { routePath, title, parentRoutePath });
  }

  return {
    nodes,
    routeMtimeMs,
    routeTitles,
  };
}

export function buildOrderedSitemapRows(nodes: Map<string, SitemapNode>): SitemapTreeRow[] {
  const childrenByParent = new Map<string, string[]>();
  for (const node of nodes.values()) {
    const parent = node.parentRoutePath || "";
    const arr = childrenByParent.get(parent) || [];
    arr.push(node.routePath);
    childrenByParent.set(parent, arr);
  }

  for (const [parent, childRoutes] of childrenByParent.entries()) {
    childRoutes.sort(compareRoutePath);
    childrenByParent.set(parent, childRoutes);
  }

  const ordered: SitemapTreeRow[] = [];
  const seen = new Set<string>();

  const walk = (routePath: string, depth: number) => {
    if (!routePath || seen.has(routePath)) return;
    const node = nodes.get(routePath);
    if (!node) return;
    seen.add(routePath);
    ordered.push({
      routePath: node.routePath,
      title: node.title,
      parentRoutePath: node.parentRoutePath,
      depth,
    });
    const children = childrenByParent.get(routePath) || [];
    for (const child of children) walk(child, depth + 1);
  };

  for (const root of childrenByParent.get("") || []) walk(root, 0);
  for (const routePath of Array.from(nodes.keys()).sort(compareRoutePath)) {
    if (!seen.has(routePath)) walk(routePath, 0);
  }

  return ordered;
}
