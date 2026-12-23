import { clipDescription } from "../../packages/content-core/src/mdx-description.ts";
import type { PublicationStructuredEntry } from "../../packages/content-core/src/publications.ts";
import { publicationCitation } from "../shared/publication-citation.ts";

export function titleKey(title: string): string {
  return title.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** A paper's page and its list entry are edited separately and share only the
 * title, so differences in case, spacing and punctuation are ignored. */
export function findPublicationByTitle<T extends PublicationStructuredEntry>(
  entries: T[],
  title: string,
): T | undefined {
  const key = titleKey(title);
  return key ? entries.find((entry) => titleKey(entry.title) === key) : undefined;
}

/** For search results and link previews: how the abstract begins, or without
 * one "J. Chen, X. Yu. Findings of ACL, 2026." */
export function publicationDescription(entry: PublicationStructuredEntry): string {
  const abstract = entry.abstract?.replace(/\s+/g, " ").trim();
  if (abstract) return clipDescription(abstract);
  const { authors, venue, year } = publicationCitation(entry);
  return [authors.join(", "), [venue?.name, year].filter(Boolean).join(", ")]
    .filter(Boolean)
    .map((part) => part.replace(/\.?$/, "."))
    .join(" ");
}

/** The meta tags Google Scholar indexes a paper by. Anything the entry does not state is left out.
 * https://scholar.google.com/intl/en/scholar/inclusion.html#indexing */
export function citationMetaTags(entry: PublicationStructuredEntry): Record<string, string | string[]> {
  const { title, authors, year, venue, doi, arxivId } = publicationCitation(entry);
  const [firstPage = "", lastPage = ""] = venue?.pages.split("--") ?? [];
  const tags: Record<string, string | string[]> = {
    citation_title: title,
    citation_author: authors,
    citation_publication_date: year,
    citation_conference_title: venue?.kind === "conference" ? venue.name : "",
    citation_journal_title: venue?.kind === "journal" ? venue.name : "",
    citation_volume: venue?.volume ?? "",
    citation_issue: venue?.number ?? "",
    citation_firstpage: firstPage,
    citation_lastpage: lastPage,
    citation_doi: doi,
    citation_arxiv_id: arxivId,
  };
  return Object.fromEntries(Object.entries(tags).filter(([, value]) => value.length > 0));
}
