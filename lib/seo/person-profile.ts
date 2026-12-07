import "server-only";

import { readPageSource } from "@/lib/pages/index";

import { extractProfileLinks } from "./profile-links";
import type { PersonProfile } from "./structured-data";

// Connect is the site's identity page; Publications lists scholarly profiles.
const PROFILE_SOURCE_PAGES = ["connect", "publications"] as const;

/** The owner's profile links as published on the site, for `Person.sameAs`. */
export async function loadPersonProfile(): Promise<PersonProfile> {
  const sources = await Promise.all(
    PROFILE_SOURCE_PAGES.map(async (slug) => (await readPageSource(slug))?.source ?? ""),
  );
  return { sameAs: extractProfileLinks(sources) };
}
