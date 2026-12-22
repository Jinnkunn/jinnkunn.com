import "server-only";

import type { SearchIndexItem } from "@/lib/search/api-model";
import { sectionForRoutePath } from "@/lib/shared/sitemap-policy";
import { loadPublishedSearch } from "./published-search";
import { collectSitemapSnapshot, listedSitemapRoutes, resolveLastmod } from "./sitemap-core";

function paperRoutes(publications: unknown): string[] {
  if (!Array.isArray(publications)) return [];
  return publications.map((paper) => paper?.route).filter((route) => typeof route === "string" && route);
}

/**
 * /publications and the page of every paper on it. Publishing content adds and
 * removes papers without a release, so they come from the active publication and
 * not from the routes compiled into the Worker. Only pages whose own date is
 * known have a `lastmod`.
 */
export async function loadPublicationsSitemap() {
  const published = await loadPublishedSearch();
  const index: SearchIndexItem[] = published.index;
  const { routeMtimeMs } = collectSitemapSnapshot();
  const routes = index
    .filter(({ routePath }) => sectionForRoutePath(routePath) === "publications")
    .flatMap(({ routePath, publications }) => [routePath, ...paperRoutes(publications)]);
  return {
    urls: listedSitemapRoutes(routes).map((routePath) => ({
      routePath,
      lastmod: resolveLastmod(routeMtimeMs.get(routePath), null),
    })),
    snapshotSha: String(published.snapshotSha),
  };
}
