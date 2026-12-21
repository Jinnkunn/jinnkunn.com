import "server-only";

import type { PageEntry } from "@jinnkunn/content-core/pages";

import { publicationsDisplayedOnPage } from "@/lib/components/parse";
import { readComponentSource } from "@/lib/components/source";
import { readPage } from "@/lib/pages/store";
import { getProtectedRoutes } from "@/lib/protected-routes";
import { findProtectedMatch } from "@/lib/routes/strategy";
import { findPublicationByTitle } from "@/lib/seo/publication-page";
import type { IdentifiedPublication } from "@/lib/shared/publication-identity";

/** The papers everyone can see on /publications, so other pages may repeat them. */
export async function loadPublicPublications(): Promise<IdentifiedPublication[]> {
  if (findProtectedMatch("/publications", getProtectedRoutes())) return [];
  const [page, component] = await Promise.all([readPage("publications"), readComponentSource("publications")]);
  if (!page || page.entry.draft) return [];
  return publicationsDisplayedOnPage(page.source, component);
}

/** The listed paper that a page under /publications/ presents. */
export async function loadPagePublication(
  page: Pick<PageEntry, "slug" | "title">,
): Promise<IdentifiedPublication | undefined> {
  if (!page.slug.startsWith("publications/")) return undefined;
  return findPublicationByTitle(await loadPublicPublications(), page.title);
}
