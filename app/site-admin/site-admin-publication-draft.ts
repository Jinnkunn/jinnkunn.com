import { findPublicationByTitle, titleKey } from "../../lib/seo/publication-page.ts";
import { publicationCitation } from "../../lib/shared/publication-citation.ts";
import type { PaperId, PublicationLookup } from "../../lib/shared/publication-lookup.ts";
import { createComponentEntryId, type PublicationDraftEntry } from "./site-admin-structured-collection-model.ts";
import { PUBLICATION_ENTRY_FIELDS } from "./site-admin-structured-collection-schema.ts";

/** A paper that is being filled in and is not in the collection yet. */
export type NewPublication = {
  draft: PublicationDraftEntry;
  /** What the program put into the form. A field that differs is the owner's. */
  filled: PublicationDraftEntry;
  paper: PublicationLookup | null;
  /** Fields the last lookup left alone, and what it found for them. */
  kept: { label: string; found: string }[];
};

/** `chosenYear` comes from the year group the owner adds to, `defaultYear` is only a guess. */
export function newPublication({ chosenYear = "", defaultYear = "" }): NewPublication {
  const id = createComponentEntryId("publication");
  const year = defaultYear || new Date().getFullYear().toString();
  const filled = { id, title: "", year: chosenYear ? "" : year, url: "", labels: [] };
  return { draft: { ...filled, year: chosenYear || year }, filled, paper: null, kept: [] };
}

/** Puts a lookup into the form, except where the owner has entered something. */
export function applyLookup(
  current: NewPublication,
  found: PublicationLookup,
  items: PublicationDraftEntry[],
): NewPublication {
  const paper = combineLookups(current.paper, found);
  const filled = lookupEntry(current.draft.id, paper, items);
  const kept: NewPublication["kept"] = [];
  let draft = current.draft;
  for (const field of PUBLICATION_ENTRY_FIELDS) {
    const value = field.read(filled);
    if (field.read(draft) === value) continue;
    const shown = field.read(current.draft);
    // Typing a venue first makes the form write "Venue" as its type.
    const typed = shown !== field.read(current.filled) && !(field.key === "venueType" && shown === "Venue");
    if (!typed) {
      draft = field.readList && field.writeList
        ? field.writeList(draft, field.readList(filled))
        : field.write(draft, value);
    } else if (value) {
      // One line is enough to recognize an abstract in the notice that lists these.
      kept.push({ label: field.label, found: value.length > 120 ? `${value.slice(0, 120).trimEnd()}…` : value });
    }
  }
  return { draft, filled, paper, kept };
}

/** Looking up the DOI and the arXiv ID of one paper adds up. The published version describes it. */
function combineLookups(previous: PublicationLookup | null, found: PublicationLookup): PublicationLookup {
  if (!previous || titleKey(previous.title) !== titleKey(found.title)) return found;
  const [paper, other] = found.venueType === "Preprint" ? [previous, found] : [found, previous];
  return {
    ...paper,
    source: paper.source === other.source ? paper.source : "arXiv and Crossref",
    doiUrl: paper.doiUrl || other.doiUrl,
    arxivUrl: paper.arxivUrl || other.arxivUrl,
    abstract: paper.abstract || other.abstract,
  };
}

function lookupEntry(id: string, paper: PublicationLookup, items: PublicationDraftEntry[]): PublicationDraftEntry {
  const { title, authors, url, doiUrl, arxivUrl, abstract } = paper;
  const year = yearGroup(paper.year, items);
  // The citation of a paper under "2023 and Before" takes its year from the venue.
  const needsYear = year !== paper.year && paper.venue && paper.venueType !== "Preprint";
  const text = needsYear ? `${paper.venue}, ${paper.year}` : paper.venue;
  const self = ownName(authors, items);
  return {
    id, title, year, url, doiUrl, arxivUrl, abstract,
    labels: [],
    authorsRich: authors.map((name) => ({ name, isSelf: name === self })),
    venues: text ? [{ type: paper.venueType || "Venue", text }] : [],
  };
}

/** The list can keep older papers together under a heading such as "2023 and Before". */
function yearGroup(year: string, items: PublicationDraftEntry[]): string {
  const group = items.find((item) => {
    const last = /^(\d{4}) and Before$/.exec(item.year)?.[1];
    return last && year && year <= last;
  });
  return group?.year ?? year;
}

/** The name that existing entries highlight, unless the paper has it twice or not at all. */
function ownName(authors: string[], items: PublicationDraftEntry[]): string {
  const own = new Set(items.flatMap((item) => item.authorsRich ?? [])
    .filter((author) => author.isSelf).map((author) => author.name));
  const matches = authors.filter((name) => own.has(name));
  return matches.length === 1 ? matches[0] : "";
}

/** The entry that already has this DOI, arXiv ID or title. */
export function findDuplicatePublication(
  draft: PublicationDraftEntry,
  pasted: PaperId | null,
  items: PublicationDraftEntry[],
): PublicationDraftEntry | undefined {
  const { doi, arxivId } = publicationCitation(draft);
  const ids = new Set([doi, arxivId, pasted?.id ?? ""].filter(Boolean).map((id) => id.toLowerCase()));
  return items.find((item) => {
    const known = publicationCitation(item);
    return ids.has(known.doi.toLowerCase()) || ids.has(known.arxivId);
  }) ?? findPublicationByTitle(items, draft.title);
}
