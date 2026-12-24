import type {
  NewsDraftEntry,
  PublicationDraftEntry,
  TeachingDraftEntry,
  WorksDraftEntry,
} from "./site-admin-structured-collection-model";
import { formatMonthRangePeriod, parseMonthRangePeriod, type MonthRangeValue } from "../../lib/shared/month-range.ts";
import { withTeachingTerm } from "./site-admin-teaching-term.ts";

export type StructuredCollectionFieldOption = {
  label: string;
  value: string;
};

export type StructuredCollectionFieldSchema<T extends { id: string }> = {
  key: string;
  label: string;
  control?: "input" | "textarea" | "select" | "month-range" | "term" | "list" | "markdown" | "combobox";
  proseDensity?: "standard" | "compact";
  section?: string;
  /** Shares its row with another short field where the form is wide enough. */
  half?: boolean;
  /** The cursor waits here when an entry is opened. */
  startHere?: boolean;
  /** What one value of a list is called. */
  itemLabel?: string;
  readList?: (item: T) => string[];
  /** `from` holds the place each value had before, or null for a new one. */
  writeList?: (item: T, values: string[], from?: readonly (number | null)[]) => T;
  readRange?: (item: T) => MonthRangeValue;
  writeRange?: (item: T, range: MonthRangeValue) => T;
  inputType?: "text" | "date" | "url";
  /** Adds a button that chooses or uploads such a file. */
  media?: "pdf";
  placeholder?: string;
  wide?: boolean;
  options?:
    | readonly StructuredCollectionFieldOption[]
    | ((item: T) => readonly StructuredCollectionFieldOption[]);
  read: (item: T) => string;
  write: (item: T, value: string) => T;
};

function stringField<T extends { id: string }, K extends keyof T>(
  key: K,
  label: string,
  options: Omit<StructuredCollectionFieldSchema<T>, "key" | "label" | "read" | "write"> = {},
): StructuredCollectionFieldSchema<T> {
  return {
    key: String(key),
    label,
    ...options,
    read: (item) => String(item[key] ?? ""),
    write: (item, value) => ({ ...item, [key]: value }) as T,
  };
}

function commaList(value: string) {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

export function publicationAuthorNames(item: PublicationDraftEntry) {
  if (item.authors?.length) return item.authors;
  return (item.authorsRich || []).map((author) => author.name).filter(Boolean);
}

function writePublicationAuthors(item: PublicationDraftEntry, value: string) {
  const names = commaList(value);
  return writePublicationAuthorList(item, names);
}

/** Everything known about the authors, in the order of their names. */
function publicationAuthors(item: PublicationDraftEntry) {
  const known = item.authorsRich || [];
  return publicationAuthorNames(item).map((name, index) =>
    (known[index]?.name === name ? known[index] : known.find((author) => author.name === name))
      || { name, isSelf: false });
}

function writePublicationAuthorList(item: PublicationDraftEntry, names: string[], from?: readonly (number | null)[]) {
  const previous = publicationAuthors(item);
  return {
    ...item,
    authors: names,
    authorsRich: names.map((name, index) => {
      const place = from ? from[index] : previous.findIndex((author) => author.name === name);
      const author = previous[place ?? -1] || { name, isSelf: false };
      return author.name === name ? author : { ...author, name };
    }),
  };
}

function publicationSelfAuthor(item: PublicationDraftEntry) {
  return item.authorsRich?.find((author) => author.isSelf)?.name || "";
}

function writePublicationSelfAuthor(item: PublicationDraftEntry, selfAuthor: string) {
  const names = publicationAuthorNames(item);
  const existing = new Map((item.authorsRich || []).map((author) => [author.name, author]));
  return {
    ...item,
    authors: names,
    authorsRich: names.map((name) => ({ ...existing.get(name), name, isSelf: name === selfAuthor })),
  };
}

function primaryPublicationVenue(item: PublicationDraftEntry) {
  return (
    (item.venues || []).find(
      (venue) => !/^(doi|arxiv(?:\.org)?)$/i.test(String(venue.type || "").trim()),
    ) || null
  );
}

function writePrimaryPublicationVenue(
  item: PublicationDraftEntry,
  field: "text" | "type" | "url",
  value: string,
) {
  const venues = [...(item.venues || [])];
  const venueIndex = venues.findIndex(
    (venue) => !/^(doi|arxiv(?:\.org)?)$/i.test(String(venue.type || "").trim()),
  );
  const current =
    venueIndex >= 0 ? venues[venueIndex] : { type: "Venue", text: item.venue || "" };
  const next = { ...current, [field]: value };
  if (venueIndex >= 0) venues[venueIndex] = next;
  else venues.unshift(next);
  return { ...item, venue: next.text, venues };
}

function publicationListField(
  key: "labels" | "highlights" | "externalUrls",
  label: string,
  itemLabel: string,
): StructuredCollectionFieldSchema<PublicationDraftEntry> {
  return {
    key,
    label,
    itemLabel,
    section: key === "externalUrls" ? "Links" : "Venue",
    control: "list",
    half: key !== "externalUrls",
    readList: (item) => item[key] || [],
    writeList: (item, values) => ({ ...item, [key]: values }),
    read: (item) => (item[key] || []).join(", "),
    write: (item, value) => ({ ...item, [key]: commaList(value) }),
  };
}

export const NEWS_ENTRY_FIELDS: readonly StructuredCollectionFieldSchema<NewsDraftEntry>[] = [
  stringField<NewsDraftEntry, "date">("date", "Date", { inputType: "date", half: true }),
  stringField<NewsDraftEntry, "body">("body", "Body", {
    control: "markdown",
    proseDensity: "compact",
    wide: true,
    startHere: true,
  }),
];

export const TEACHING_ENTRY_FIELDS: readonly StructuredCollectionFieldSchema<TeachingDraftEntry>[] = [
  stringField<TeachingDraftEntry, "courseCode">("courseCode", "Course code", { half: true, startHere: true }),
  stringField<TeachingDraftEntry, "courseName">("courseName", "Course name", { half: true }),
  stringField<TeachingDraftEntry, "role">("role", "Role", {
    control: "combobox",
    options: ["Instructor", "Teaching Assistant", "Marker", "Guest Lecturer"].map((value) => ({ value, label: value })),
    half: true,
  }),
  stringField<TeachingDraftEntry, "courseUrl">("courseUrl", "Course URL", { inputType: "url", half: true }),
  { ...stringField<TeachingDraftEntry, "term">("term", "Term", { control: "term" }), write: withTeachingTerm },
  { ...periodField<TeachingDraftEntry>(), section: "Course details" },
  stringField<TeachingDraftEntry, "instructor">("instructor", "Instructor", { section: "Course details", half: true }),
  stringField<TeachingDraftEntry, "body">("body", "Course notes", { control: "markdown", wide: true }),
];

export const WORKS_ENTRY_FIELDS: readonly StructuredCollectionFieldSchema<WorksDraftEntry>[] = [
  stringField<WorksDraftEntry, "role">("role", "Role", { half: true, startHere: true }),
  {
    key: "category",
    label: "Category",
    control: "select",
    half: true,
    options: [
      { value: "recent", label: "Recent" },
      { value: "passed", label: "Past" },
    ],
    read: (item) => item.category,
    write: (item, value) => ({
      ...item,
      category: value === "passed" ? "passed" : "recent",
    }),
  },
  stringField<WorksDraftEntry, "affiliation">("affiliation", "Affiliation", { half: true }),
  stringField<WorksDraftEntry, "location">("location", "Location", { half: true }),
  stringField<WorksDraftEntry, "affiliationUrl">("affiliationUrl", "Affiliation URL", { inputType: "url" }),
  periodField<WorksDraftEntry>(),
  stringField<WorksDraftEntry, "body">("body", "Body", {
    control: "markdown",
    wide: true,
  }),
];

export const PUBLICATION_ENTRY_FIELDS: readonly StructuredCollectionFieldSchema<PublicationDraftEntry>[] = [
  stringField<PublicationDraftEntry, "title">("title", "Title", { section: "Publication", startHere: true }),
  stringField<PublicationDraftEntry, "year">("year", "Year", { section: "Publication", half: true }),
  stringField<PublicationDraftEntry, "url">("url", "URL", { inputType: "url", section: "Links", half: true }),
  {
    key: "authors",
    label: "Authors",
    itemLabel: "Author",
    section: "Authors",
    control: "list",
    placeholder: "Author name",
    readList: publicationAuthorNames,
    writeList: writePublicationAuthorList,
    read: (item) => publicationAuthorNames(item).join(", "),
    write: writePublicationAuthors,
  },
  {
    key: "selfAuthor",
    label: "Highlighted author",
    section: "Authors",
    control: "select",
    half: true,
    options: (item) => [
      { value: "", label: "None" },
      ...publicationAuthorNames(item).map((name) => ({ value: name, label: name })),
    ],
    read: publicationSelfAuthor,
    write: writePublicationSelfAuthor,
  },
  {
    key: "venue",
    label: "Venue",
    section: "Venue",
    placeholder: "Conference or journal",
    read: (item) => primaryPublicationVenue(item)?.text || item.venue || "",
    write: (item, value) => writePrimaryPublicationVenue(item, "text", value),
  },
  {
    key: "venueType",
    label: "Venue type",
    section: "Venue",
    control: "combobox",
    half: true,
    options: ["Conference", "Journal", "Workshop", "Preprint"].map((value) => ({ value, label: value })),
    placeholder: "Conference, Journal, Workshop",
    read: (item) => primaryPublicationVenue(item)?.type || "",
    write: (item, value) => writePrimaryPublicationVenue(item, "type", value),
  },
  {
    key: "venueUrl",
    label: "Venue URL",
    section: "Venue",
    inputType: "url",
    half: true,
    placeholder: "Optional",
    read: (item) => primaryPublicationVenue(item)?.url || "",
    write: (item, value) => writePrimaryPublicationVenue(item, "url", value),
  },
  publicationListField("labels", "Labels", "Label"),
  publicationListField("highlights", "Highlights", "Highlight"),
  stringField<PublicationDraftEntry, "doiUrl">("doiUrl", "DOI URL", {
    inputType: "url",
    section: "Links",
    half: true,
  }),
  stringField<PublicationDraftEntry, "arxivUrl">("arxivUrl", "arXiv URL", {
    inputType: "url",
    section: "Links",
    half: true,
  }),
  stringField<PublicationDraftEntry, "slidesUrl">("slidesUrl", "Slides URL", {
    inputType: "url",
    section: "Links",
    half: true,
    media: "pdf",
  }),
  stringField<PublicationDraftEntry, "posterUrl">("posterUrl", "Poster URL", {
    inputType: "url",
    section: "Links",
    half: true,
    media: "pdf",
  }),
  stringField<PublicationDraftEntry, "videoUrl">("videoUrl", "Video URL", {
    inputType: "url",
    section: "Links",
    half: true,
  }),
  publicationListField("externalUrls", "External URLs", "External URL"),
  stringField<PublicationDraftEntry, "abstract">("abstract", "Abstract", {
    control: "textarea",
    section: "Abstract",
    wide: true,
  }),
];

function periodField<T extends { id: string; period: string; periodRange?: MonthRangeValue }>(): StructuredCollectionFieldSchema<T> {
  return {
    key: "period", label: "Period", control: "month-range", wide: true,
    read: (item) => item.period,
    write: (item, period) => ({ ...item, period, periodRange: undefined }),
    readRange: (item) => item.periodRange || parseMonthRangePeriod(item.period),
    writeRange: (item, periodRange) => ({ ...item, periodRange, period: formatMonthRangePeriod(periodRange) }),
  };
}

export function structuredCollectionSearchValues<T extends { id: string }>(
  item: T,
  fields: readonly StructuredCollectionFieldSchema<T>[],
) {
  return fields.map((field) => field.read(item));
}
