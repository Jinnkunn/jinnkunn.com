import { canonicalizePublicRoute, normalizePathname } from "../routes/strategy.ts";
import { scoreSearchResult } from "./rank.ts";
import type { SearchItem, SearchMeta, SearchResponse } from "../shared/search-contract.ts";
import { isPublicationAnchor } from "../shared/publication-identity.ts";
import {
  bestPos,
  buildBreadcrumb,
  buildGroupCounts,
  buildSnippetByTerms,
  classifyType,
  dedupeByCanonicalRoute,
  groupLabelForTypeAndRoute,
  matchTypeKey,
  normalizeKindForTypeKey,
  readHeadings,
  safeLower,
  tokenizeSearchQuery,
  type SearchIndexItem,
  type SearchManifestItem,
  type TypeKey,
} from "./api-model.ts";

export type SearchTypeParam = "all" | "page" | "pages" | "blog" | "database" | "databases";

type SearchRunInput = {
  q: string;
  type: SearchTypeParam;
  offset: number;
  limit: number;
  scope: string;
  index: SearchIndexItem[];
  manifest: SearchManifestItem[];
  includeSnippets?: boolean;
};

function inScope(routePath: string, scope: string): boolean {
  if (!scope) return true;
  const p = canonicalizePublicRoute(routePath);
  return p === scope || p.startsWith(`${scope}/`);
}

function countByType<T extends { typeKey: TypeKey }>(items: T[]) {
  const counts = { all: items.length, pages: 0, blog: 0, databases: 0 };
  for (const item of items) counts[item.typeKey] += 1;
  return counts;
}

function buildMeta(
  allMatches: Array<{ typeKey: TypeKey; canon: string }>,
  filtered: Array<{ typeKey: TypeKey; canon: string; item: { title?: string } }>,
  offset: number,
  limit: number,
  query: string,
): SearchMeta {
  const groups = buildGroupCounts(filtered.map((m) => groupLabelForTypeAndRoute(m.typeKey, m.canon)));
  const exact = filtered.find((m) => safeLower(m.item.title).trim() === safeLower(query).trim());
  if (exact) {
    const preferred = groupLabelForTypeAndRoute(exact.typeKey, exact.canon);
    groups.sort((a, b) => Number(b.label === preferred) - Number(a.label === preferred));
  }
  return {
    total: allMatches.length,
    filteredTotal: filtered.length,
    counts: countByType(allMatches),
    groups,
    offset,
    limit,
    hasMore: offset + limit < filtered.length,
  };
}

function buildMaps(manifest: SearchManifestItem[]) {
  const byRoute = new Map<string, SearchManifestItem>();
  const byId = new Map<string, SearchManifestItem>();
  for (const item of manifest) {
    byRoute.set(normalizePathname(item.routePath), item);
    const id = String(item.id || "").replace(/-/g, "").toLowerCase();
    if (id) byId.set(id, item);
  }
  return { byRoute, byId };
}

type SearchCandidate = SearchIndexItem & { anchor?: string; route?: string; year?: string };

function expandPublicationHits(index: SearchIndexItem[]): SearchCandidate[] {
  return index.flatMap((item) => {
    if (item.routePath !== "/publications" || !Array.isArray(item.publications)) return [item];
    return [item, ...item.publications.flatMap((entry): SearchCandidate[] => {
      if (!isPublicationAnchor(entry?.anchor) || typeof entry.title !== "string" || !entry.title.trim()) return [];
      return [{ routePath: item.routePath, kind: item.kind, title: entry.title,
        anchor: entry.anchor, route: typeof entry.route === "string" ? entry.route : "",
        year: typeof entry.year === "string" ? entry.year : "",
        text: typeof entry.text === "string" ? entry.text : "" }];
    })];
  });
}

export function buildSearchResponse(input: SearchRunInput): SearchResponse {
  const { q, type, offset, limit, scope, index, manifest, includeSnippets = true } = input;
  const ql = safeLower(q);
  const terms = tokenizeSearchQuery(q);
  const { byRoute, byId } = buildMaps(manifest);

  if (index.length) {
    const allMatches0 = expandPublicationHits(index)
      .filter((item) => {
        const canon = canonicalizePublicRoute(item.routePath);
        if (!inScope(canon, scope)) return false;
        const headings = readHeadings(item).join("\n");
        const hay = `${safeLower(item.title)}\n${item.anchor ? "" : safeLower(canon)}\n${safeLower(headings)}\n${safeLower(item.text)}`;
        if (terms.length <= 1) return hay.includes(ql);
        return terms.every((t) => hay.includes(t));
      })
      .map((item) => {
        const canon = canonicalizePublicRoute(item.routePath);
        const typeKey = classifyType(item.kind, canon);
        const titlePos = bestPos(safeLower(item.title), terms);
        const route = item.anchor ? "" : canon;
        const routePos = bestPos(safeLower(route), terms);
        const headingsArr = readHeadings(item);
        const headingsText = headingsArr.join("\n");
        const headingsHay = safeLower(headingsText);
        const headingPos = bestPos(headingsHay, terms);
        const bodyText = String(item.text || "");
        const bodyHay = safeLower(bodyText);
        const bodyPos = bestPos(bodyHay, terms);

        const homePenalty = canon === "/" && titlePos === -1 && routePos === -1 ? 250 : 0;
        const navBoost = byRoute.get(normalizePathname(item.routePath))?.navGroup ? 180 : 0;
        const exactTitle = safeLower(item.title).trim() === safeLower(q).trim();
        const exactRoute = safeLower(route).trim() === safeLower(q).trim();
        const exactBoost = exactTitle ? 1800 : exactRoute ? 900 : 0;
        const score =
          scoreSearchResult({
            title: item.title,
            route,
            text: `${item.anchor ? item.title : ""}\n${headingsText}\n${bodyText}`.trim(),
            query: q,
            navBoost,
          }) +
          homePenalty -
          exactBoost -
          // Headings are stronger signals than body text for navigational queries.
          (headingPos >= 0 ? Math.max(120, 340 - headingPos) : 0) -
          (headingPos >= 0 && bodyPos === -1 ? 120 : 0);
        const destination = item.route || (item.anchor ? `${canon}#${item.anchor}` : canon);
        return { item, score, canon, destination, typeKey, headingsArr, headingPos, bodyPos };
      })
      .sort(
        (a, b) =>
          a.score - b.score ||
          (a.headingPos === -1 ? 1 : 0) - (b.headingPos === -1 ? 1 : 0) ||
          (a.bodyPos === -1 ? 1 : 0) - (b.bodyPos === -1 ? 1 : 0) ||
          String(a.item.title || "").localeCompare(String(b.item.title || "")) ||
          a.canon.localeCompare(b.canon),
      );

    const allMatches = dedupeByCanonicalRoute(allMatches0);
    const filtered = allMatches.filter((m) => matchTypeKey(type, m.typeKey));

    const items: SearchItem[] = filtered
      .slice(offset, offset + limit)
      .map(({ item, canon, destination, typeKey, headingsArr, bodyPos }) => {
        const snippet = (() => {
          if (!includeSnippets) return "";
          const headings = headingsArr.join("\n");
          const body = String(item.text || "");
          const matchedHeading = headingsArr.find((h) => bestPos(safeLower(h), terms) >= 0) || "";
          const src =
            bodyPos >= 0
              ? body
              : matchedHeading
                ? `${matchedHeading}\n${body}`.trim()
                : `${headings}\n${body}`.trim();
          return buildSnippetByTerms(src, terms);
        })();

        const trail = buildBreadcrumb(item.routePath, byRoute, byId) || (canon === "/" ? "Home" : "");
        return {
          title: item.routePath === "/" ? "Home" : item.title || "Untitled",
          routePath: destination,
          kind: normalizeKindForTypeKey(typeKey),
          ...(snippet ? { snippet } : {}),
          breadcrumb: item.anchor ? [trail || "Publications", item.year].filter(Boolean).join(" / ") : trail,
        };
      });

    return {
      items,
      meta: buildMeta(allMatches, filtered, offset, limit, q),
    } satisfies SearchResponse;
  }

  const allMatches = manifest
    .filter((item) => {
      const canon = canonicalizePublicRoute(item.routePath);
      if (!inScope(canon, scope)) return false;
      const hay = `${safeLower(item.title)}\n${safeLower(canon)}\n${safeLower(item.id)}`;
      if (terms.length <= 1) return hay.includes(ql);
      return terms.every((t) => hay.includes(t));
    })
    .map((item) => {
      const canon = canonicalizePublicRoute(item.routePath);
      const typeKey = classifyType(item.kind, canon);
      const titlePos = bestPos(safeLower(item.title), terms);
      const routePos = bestPos(safeLower(canon), terms);
      const score =
        (titlePos === -1 ? 50 : titlePos) +
        (routePos === -1 ? 80 : routePos + 10) +
        Math.min(200, canon.length / 8);
      return { item, score, canon, typeKey };
    })
    .sort(
      (a, b) =>
        a.score - b.score ||
        String(a.item.title || "").localeCompare(String(b.item.title || "")) ||
        a.canon.localeCompare(b.canon),
    );

  const filtered = allMatches.filter((m) => matchTypeKey(type, m.typeKey));
  const items: SearchItem[] = filtered.slice(offset, offset + limit).map(({ item, canon, typeKey }) => ({
    title: item.routePath === "/" ? "Home" : item.title || "Untitled",
    routePath: canon,
    kind: normalizeKindForTypeKey(typeKey),
    breadcrumb: buildBreadcrumb(item.routePath, byRoute, byId) || (item.routePath === "/" ? "Home" : ""),
  }));

  return {
    items,
    meta: buildMeta(allMatches, filtered, offset, limit, q),
  } satisfies SearchResponse;
}
