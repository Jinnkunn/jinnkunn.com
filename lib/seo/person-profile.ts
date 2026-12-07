import "server-only";

import routesMap from "@/content/generated/routes.json";
import { parsePageFile } from "@/lib/pages/meta";
import { getProtectedRoutes, parseProtectedRoutes } from "@/lib/protected-routes";
import { getRoutesManifest } from "@/lib/routes-manifest";
import { buildParentByPageIdMap, pickProtectedRule } from "@/lib/routes/strategy.ts";
import { loadPublishedSources, publicationStoreContext } from "@/lib/server/active-publication";
import { PAGE_ACCESS_SOURCE } from "@/lib/shared/protected-route";

import { extractProfileLinks } from "./profile-links";
import type { PersonProfile } from "./structured-data";

// Connect is the site's identity page; Publications lists scholarly profiles.
const PROFILE_SOURCE_PAGES = ["connect", "publications"] as const;
const PROFILE_SOURCE_PATHS = PROFILE_SOURCE_PAGES.map((slug) => `pages/${slug}.mdx` as const);

/** The owner's profile links as published on the site, for `Person.sameAs`. */
export async function loadPersonProfile(): Promise<PersonProfile> {
  try {
    const { sources } = await loadPublishedSources(
      [...PROFILE_SOURCE_PATHS, PAGE_ACCESS_SOURCE],
      publicationStoreContext({ allowMissingRuntime: true }),
    );
    const accessSource = sources[PAGE_ACCESS_SOURCE];
    const rules = accessSource ? parseProtectedRoutes(JSON.parse(accessSource)) : getProtectedRoutes();
    const parentByPageId = buildParentByPageIdMap(getRoutesManifest());
    const publicSources = PROFILE_SOURCE_PAGES.map((slug) => {
      const source = sources[`pages/${slug}.mdx`];
      if (!source) return null;
      try {
        const { entry } = parsePageFile(slug, source);
        if (entry.draft || pickProtectedRule(entry.href, rules, routesMap, parentByPageId)) return null;
        return source;
      } catch {
        return null;
      }
    });
    return { sameAs: extractProfileLinks(publicSources) };
  } catch {
    // Profile metadata is optional when the published snapshot is unavailable.
    return {};
  }
}
