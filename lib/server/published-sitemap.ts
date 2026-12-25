import "server-only";

import compiledBaseline from "@/content/generated/publication-baseline.json";
import { parseProtectedRoutes } from "@/lib/protected-routes";
import type { SearchIndexItem } from "@/lib/search/api-model";
import { getOriginFromRequest } from "@/lib/server/http";
import { PAGE_ACCESS_SOURCE } from "@/lib/shared/protected-route";
import { PUBLICATION_BASELINE_PATH, readPublicationSearch } from "@/lib/shared/publication-snapshot";
import { readPublicationPageDates } from "@/lib/shared/publication-sitemap";
import { canonicalizeRoutePath } from "@/lib/shared/route-utils";
import type { SitemapSection } from "@/lib/shared/sitemap-policy";
import { normalizeSiteConfig } from "@/lib/site-config";
import { publicationStoreContext } from "./active-publication";
import { createD1Executor } from "./d1-executor";
import { bundledSitemapSource, type SitemapPage, type SitemapSource } from "./sitemap-core";
import { getSitemapSectionUrls, type SitemapUrl } from "./sitemap-routes";
import { renderSitemapUrlsetXml, sitemapXmlResponse } from "./sitemap-xml";
import { activeOverlayTable } from "../shared/static-release.ts";

const SITE_SETTINGS_SOURCE = "filesystem/site-config.json";

type BaselineRow = {
  sha: string;
  search: string | null;
  sitemap: string | null;
  site_settings: string | null;
  page_access: string | null;
};

const sourcePath = (file: string) => `$.sources.${JSON.stringify(file)}`;

/**
 * The pages of a publication. Its search index has every public one: the build
 * leaves drafts and pages behind a password out of it. A paper has a page of
 * its own that the index only names under /publications.
 */
function publishedPages(index: SearchIndexItem[], dates: Map<string, number> | null): SitemapPage[] {
  const pages: SitemapPage[] = [];
  const add = (route: unknown, title: unknown) => {
    const routePath = canonicalizeRoutePath(typeof route === "string" ? route : "");
    // A page whose date the publication does not store has none on record.
    if (routePath) pages.push({ routePath, title: String(title || ""), lastmodMs: dates?.get(routePath) ?? 0 });
  };
  for (const item of index) add(item.routePath, item.title);
  for (const { publications } of index) {
    if (!Array.isArray(publications)) continue;
    for (const paper of publications) if (paper?.route) add(paper.route, paper.title);
  }
  return pages;
}

function publishedSitemapSource(row: BaselineRow): { source: SitemapSource; snapshotSha: string } {
  const search = readPublicationSearch(
    { sha: row.sha, search: row.search ? JSON.parse(row.search) : null },
    { baseline: compiledBaseline, index: [], manifest: [] },
  );
  const dates = readPublicationPageDates(row.sitemap ? JSON.parse(row.sitemap) : null, search.snapshotSha);
  // The settings are part of what was published, like the pages they apply to.
  const settings = normalizeSiteConfig(JSON.parse(row.site_settings ?? "{}"));
  return {
    source: {
      pages: publishedPages(search.index, dates),
      protectedRules: parseProtectedRoutes(JSON.parse(row.page_access ?? "[]")),
      sitemapExcludes: settings.content?.sitemapExcludes,
      sitemapAutoExclude: settings.content?.sitemapAutoExclude,
    },
    snapshotSha: search.snapshotSha,
  };
}

/**
 * What the sitemaps are made from: the pages of the publication that this
 * Worker serves, their dates, and the settings that leave some of them out.
 *
 * Publishing content adds, removes and changes pages without a release, so the
 * list compiled into the Worker is only right until the next publication.
 *
 * Where the Worker serves publications and the active one cannot be read, this
 * throws, and the sitemap is an error. The compiled list is not used instead:
 * it may name pages that have since been unpublished or put behind a password.
 * A crawler that gets an error keeps the list it has and asks again later, but
 * it acts on a wrong list. Search and the public pages fail in the same way.
 *
 * Only where there is no publication store at all (local development,
 * `next start`) are the pages those of the build.
 */
export async function loadSitemapSource(
  context = publicationStoreContext(),
): Promise<{ source: SitemapSource; snapshotSha: string }> {
  if (context) {
    const { db, overlayKey } = context;
    let row: BaselineRow | undefined;
    try {
      // One row has the pages, their dates and the settings, so an answer never
      // mixes two publications.
      const result = await createD1Executor(db).execute({
        sql: `SELECT json_extract(body, '$.sha') AS sha, json_extract(body, '$.search') AS search,
            json_extract(body, '$.sitemap') AS sitemap, json_extract(body, ?) AS site_settings,
            json_extract(body, ?) AS page_access
          FROM ${activeOverlayTable(overlayKey)} WHERE asset_path = ?`,
        args: [sourcePath(SITE_SETTINGS_SOURCE), sourcePath(PAGE_ACCESS_SOURCE), PUBLICATION_BASELINE_PATH],
      });
      row = result.rows[0] as BaselineRow | undefined;
    } catch (error) {
      if (!String(error).includes("no such table")) throw error;
    }
    if (row) return publishedSitemapSource(row);
    if (overlayKey) throw new Error("Active published sitemap is unavailable.");
  }
  return { source: bundledSitemapSource(), snapshotSha: compiledBaseline.sha };
}

/** One of the four sitemaps, and the publication it lists. */
export async function loadSitemapSection(section: SitemapSection): Promise<{ urls: SitemapUrl[]; snapshotSha: string }> {
  const { source, snapshotSha } = await loadSitemapSource();
  return { urls: getSitemapSectionUrls(section, source), snapshotSha };
}

export async function sitemapSectionResponse(req: Request, section: SitemapSection): Promise<Response> {
  const { urls, snapshotSha } = await loadSitemapSection(section);
  const response = sitemapXmlResponse(renderSitemapUrlsetXml(getOriginFromRequest(req), urls));
  // The Worker keeps this answer only for the publication it was made from
  // (`PUBLISHED_FEED_PATHS` in cloudflare/worker-entry-guards.mjs).
  response.headers.set("x-publication-snapshot", snapshotSha);
  return response;
}
