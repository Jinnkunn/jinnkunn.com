import "server-only";

import {
  buildOrderedSitemapRows,
  collectSitemapSnapshot,
  latestLastmod,
  resolveLastmod,
  type SitemapSource,
  type SitemapTreeRow,
} from "@/lib/server/sitemap-core";
import {
  SITEMAP_SECTIONS,
  sectionForRoutePath,
  type SitemapSection,
} from "@/lib/shared/sitemap-policy";

export type SitemapRoute = SitemapTreeRow;

export const SITEMAP_SECTION_ORDER = SITEMAP_SECTIONS;

export const SITEMAP_SECTION_PATHS: Record<SitemapSection, string> = {
  pages: "/sitemap-pages.xml",
  blog: "/sitemap-blog.xml",
  publications: "/sitemap-publications.xml",
  teaching: "/sitemap-teaching.xml",
};

export type SitemapUrl = {
  routePath: string;
  section: SitemapSection;
  lastmod: string | null;
};

export type SitemapSectionDoc = {
  section: SitemapSection;
  path: string;
  urls: SitemapUrl[];
  lastmod: string | null;
};

export function getHierarchicalSitemapRoutes(): SitemapRoute[] {
  const snapshot = collectSitemapSnapshot();
  return buildOrderedSitemapRows(snapshot.nodes);
}

export function getHierarchicalSitemapRoutePaths(): string[] {
  return getHierarchicalSitemapRoutes().map((row) => row.routePath);
}

/**
 * Every listed page, in the order of the tree. Without a source these are the
 * pages of this build; `lib/server/published-sitemap.ts` passes those of the
 * active publication.
 */
export function getSitemapUrls(source?: SitemapSource): SitemapUrl[] {
  const snapshot = collectSitemapSnapshot(source);
  const ordered = buildOrderedSitemapRows(snapshot.nodes);
  return ordered.map((row) => ({
    routePath: row.routePath,
    section: sectionForRoutePath(row.routePath),
    lastmod: resolveLastmod(snapshot.routeMtimeMs.get(row.routePath)),
  }));
}

export function getSitemapSectionUrls(section: SitemapSection, source?: SitemapSource): SitemapUrl[] {
  return getSitemapUrls(source).filter((row) => row.section === section);
}

export function getSitemapSectionDocs(): SitemapSectionDoc[] {
  const all = getSitemapUrls();
  const bySection = new Map<SitemapSection, SitemapUrl[]>();
  for (const section of SITEMAP_SECTION_ORDER) bySection.set(section, []);
  for (const row of all) bySection.get(row.section)?.push(row);

  return SITEMAP_SECTION_ORDER.map((section) => {
    const urls = bySection.get(section) || [];
    return {
      section,
      path: SITEMAP_SECTION_PATHS[section],
      urls,
      lastmod: latestLastmod(urls.map((u) => u.lastmod)),
    };
  });
}
