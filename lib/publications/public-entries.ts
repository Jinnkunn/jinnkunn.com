import "server-only";

import type { PageEntry } from "@jinnkunn/content-core/pages";

import { publicationsDisplayedOnPage } from "@/lib/components/parse";
import { readComponentSource } from "@/lib/components/source";
import { listPages, readPage } from "@/lib/pages/store";
import { isPagePreview } from "@/lib/posts/preview-context";
import { getProtectedRoutes } from "@/lib/protected-routes";
import { findProtectedMatch } from "@/lib/routes/strategy";
import { findPublicationByTitle } from "@/lib/seo/publication-page";
import type { IdentifiedPublication } from "@/lib/shared/publication-identity";
import { paperPages, type PaperPage } from "./paper-pages";

/** The papers everyone can see on /publications, so other pages may repeat them. */
export async function loadPublicPublications(): Promise<IdentifiedPublication[]> {
  if (findProtectedMatch("/publications", getProtectedRoutes())) return [];
  const [page, component] = await Promise.all([readPage("publications"), readComponentSource("publications")]);
  if (!page || page.entry.draft) return [];
  return publicationsDisplayedOnPage(page.source, component);
}

/** The page of every paper that everyone can see on /publications. */
export async function loadPaperPages(): Promise<PaperPage<PageEntry>[]> {
  const [papers, pages] = await Promise.all([loadPublicPublications(), listPages()]);
  const rules = getProtectedRoutes();
  return paperPages(papers, pages.map(({ entry }) => entry), (route) => !findProtectedMatch(route, rules));
}

/** Where the papers of a list have their pages, by entry ID. */
export async function loadPaperRoutes(listed: IdentifiedPublication[]): Promise<Map<string, string>> {
  // A preview can show papers that are not public yet. Its links cannot be followed.
  const pages = isPagePreview() ? paperPages(listed, [], () => true) : await loadPaperPages();
  return new Map(pages.map(({ paper, route }) => [paper.entryId, route]));
}

/** The listed paper that a page under /publications/ presents. */
export async function loadPagePublication(
  page: Pick<PageEntry, "slug" | "title">,
): Promise<IdentifiedPublication | undefined> {
  if (!page.slug.startsWith("publications/")) return undefined;
  return findPublicationByTitle(await loadPublicPublications(), page.title);
}
