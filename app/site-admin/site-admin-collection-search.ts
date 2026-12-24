import { markdownText } from "../../lib/shared/markdown-text.ts";
import { parseCollectionDraft, type CollectionDraft } from "./site-admin-collection-draft.ts";
import {
  componentItemMatches,
  type NewsDraftEntry,
  type PublicationDraftEntry,
  type TeachingDraftEntry,
  type WorksDraftEntry,
} from "./site-admin-structured-collection-model.ts";
import {
  NEWS_ENTRY_FIELDS,
  PUBLICATION_ENTRY_FIELDS,
  structuredCollectionSearchValues,
  TEACHING_ENTRY_FIELDS,
  WORKS_ENTRY_FIELDS,
  type StructuredCollectionFieldSchema,
} from "./site-admin-structured-collection-schema.ts";

/** What an entry is called, in its own list and in search results. */
export type CollectionEntryHeading = { title: string; detail: string; description?: string };

export type CollectionEntryMatch = CollectionEntryHeading & { id: string };

export function newsHeading(item: NewsDraftEntry): CollectionEntryHeading {
  return { title: markdownText(item.body) || "Untitled update", detail: item.date || "No date" };
}

export function teachingHeading(item: TeachingDraftEntry): CollectionEntryHeading {
  return {
    title: item.courseCode || item.courseName || item.term || "Untitled course",
    detail: item.term || item.period || "Course",
    description: [item.courseName, item.role].filter(Boolean).join(" · "),
  };
}

export function worksHeading(item: WorksDraftEntry): CollectionEntryHeading {
  return {
    title: item.role || item.affiliation || "Untitled work",
    detail: item.period || item.category,
    description: [item.affiliation, item.location].filter(Boolean).join(" · "),
  };
}

export function publicationHeading(item: PublicationDraftEntry): CollectionEntryHeading {
  return {
    title: item.title || "Untitled publication",
    detail: item.year || "Publication",
    description: (item.authors || item.authorsRich?.map((author) => author.name) || []).join(", "),
  };
}

function matching<T extends { id: string }>(
  search: string,
  items: T[],
  fields: readonly StructuredCollectionFieldSchema<T>[],
  heading: (item: T) => CollectionEntryHeading,
): CollectionEntryMatch[] {
  return items
    .filter((item) => componentItemMatches(search, structuredCollectionSearchValues(item, fields)))
    .map((item) => ({ ...heading(item), id: item.id }));
}

/** The entries of one saved collection that the search field of its own list would leave visible. */
export function findCollectionEntries(
  name: CollectionDraft["name"],
  source: string,
  search: string,
): CollectionEntryMatch[] {
  let draft: CollectionDraft;
  try {
    draft = parseCollectionDraft(name, source);
  } catch {
    // Such a source gets repaired in its own editor. The rest stays searchable.
    return [];
  }
  switch (draft.name) {
    case "news": return matching(search, draft.value.items.filter((item) => item.type === "entry"), NEWS_ENTRY_FIELDS, newsHeading);
    case "teaching": return matching(search, draft.value.items, TEACHING_ENTRY_FIELDS, teachingHeading);
    case "works": return matching(search, draft.value.items, WORKS_ENTRY_FIELDS, worksHeading);
    case "publications": return matching(search, draft.value.items, PUBLICATION_ENTRY_FIELDS, publicationHeading);
  }
}
