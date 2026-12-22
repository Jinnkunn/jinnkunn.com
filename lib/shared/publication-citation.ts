import { stripVenueBoilerplate } from "../../components/publications/labels.ts";
import {
  publicationLinks,
  type PublicationAuthor,
  type PublicationStructuredEntry,
} from "../../packages/content-core/src/publications.ts";

type CitationVenue = {
  kind: "conference" | "journal" | "other";
  name: string;
  volume: string;
  number: string;
  pages: string;
  year: string;
};

/** What a reference needs. Anything the entry does not state stays empty. */
export type PublicationCitation = {
  title: string;
  authors: string[];
  year: string;
  venue: CitationVenue | null;
  doi: string;
  arxivId: string;
  url: string;
};

/** Authors in page order. Editors write `authorsRich`; `authors` is the older
 * plain list, so it only counts when that is empty. */
export function publicationAuthors(
  entry: Pick<PublicationStructuredEntry, "authors" | "authorsRich">,
): PublicationAuthor[] {
  const named = (authors: PublicationAuthor[]) =>
    authors.map((author) => ({ ...author, name: author.name.trim() })).filter(({ name }) => name);
  const rich = named(entry.authorsRich ?? []);
  return rich.length ? rich : named((entry.authors ?? []).map((name) => ({ name, isSelf: false })));
}

const PREPRINT = /^(?:arxiv(?:\.org)?(?:\s+preprint)?|preprint)$/i;

function venueKind(type: string): CitationVenue["kind"] {
  const key = type.trim().toLowerCase();
  if (key === "journal") return "journal";
  return key === "conference" || key === "workshop" ? "conference" : "other";
}

/** Splits an authored line such as "SoftwareX, vol 28, 101952. Elsevier." */
function parseVenue(kind: CitationVenue["kind"], text: string): CitationVenue {
  const line = stripVenueBoilerplate(text);
  const volume = /\bvol(?:ume)?\.?\s*(\d+)(?:\s*,\s*(\d{5,})\b)?/i.exec(line);
  const number = /\b(?:no|issue)\.?\s*(\d+)/i.exec(line);
  const pages = /\b(?:pp\.?|p\.|pages?)\s*([a-z]?\d+(?:\s*[-–—]+\s*[a-z]?\d+)?)/i.exec(line);
  const parts = [volume, number, pages].filter((part) => part !== null);
  const years = parts.reduce((rest, part) => rest.replace(part[0], ""), line).match(/\b(?:19|20)\d{2}\b/g);
  return {
    kind,
    name: line
      .slice(0, Math.min(line.length, ...parts.map((part) => part.index)))
      .replace(/[\s,.;:]+$/, "")
      .replace(/,\s*(?:19|20)\d{2}$/, ""),
    volume: volume?.[1] ?? "",
    number: number?.[1] ?? "",
    // Journals without pages cite the article number after the volume.
    pages: (pages?.[1] ?? volume?.[2] ?? "").replace(/\s*[-–—]+\s*/, "--"),
    year: years?.at(-1) ?? "",
  };
}

function findVenue({ labels = [], venues = [], venue = "" }: PublicationStructuredEntry): CitationVenue | null {
  const labelled = labels.map(venueKind).find((kind) => kind !== "other") ?? "other";
  const named = [...venues, { type: "", text: venue }]
    .map(({ type, text }) => {
      const kind = venueKind(type);
      return parseVenue(kind === "other" && !PREPRINT.test(type.trim()) ? labelled : kind, text);
    })
    .filter(({ name }) => name && !PREPRINT.test(name));
  return named.find(({ kind }) => kind !== "other") ?? named[0] ?? null;
}

export function findDoi(text: string): string {
  return /\b10\.\d{4,9}\/[^\s"<>{}]*[^\s"<>{}.,;:)\]/]/.exec(text)?.[0] ?? "";
}

/** `doiUrl` can hold a publisher page, so a DOI only comes from a doi.org link
 * or from an identifier written out in the venue line. */
function findIdentifiers(entry: PublicationStructuredEntry) {
  let doi = "";
  let arxivId = "";
  let paperPage = "";
  for (const { href, label } of publicationLinks(entry)) {
    const { hostname, pathname } = new URL(href);
    if (/(?:^|\.)doi\.org$/.test(hostname)) doi ||= findDoi(pathname);
    else if (label === "arXiv") arxivId ||= /^\/\w+\/(\d{4}\.\d{4,5})/.exec(pathname)?.[1] ?? "";
    else if (label === "Paper") paperPage ||= href;
  }
  for (const text of [...(entry.venues ?? []).map((venue) => venue.text), entry.venue ?? ""]) {
    doi ||= findDoi(text.replace(/https?:\/\/\S+/gi, ""));
  }
  return { doi, arxivId, url: paperPage || (arxivId && !doi ? `https://arxiv.org/abs/${arxivId}` : "") };
}

export function publicationCitation(entry: PublicationStructuredEntry): PublicationCitation {
  const venue = findVenue(entry);
  const year = entry.year.trim();
  return {
    title: entry.title.replace(/\s+/g, " ").trim(),
    authors: publicationAuthors(entry).map(({ name }) => name),
    // "2023 and Before" is a heading on the page, not the year of the paper.
    year: /^\d{4}$/.test(year) ? year : venue?.year ?? "",
    venue,
    ...findIdentifiers(entry),
  };
}

const LATEX: Record<string, string> = {
  "\\": "\\textbackslash{}",
  "{": "\\textbraceleft{}",
  "}": "\\textbraceright{}",
  "~": "\\textasciitilde{}",
  "^": "\\textasciicircum{}",
  "&": "\\&",
  "%": "\\%",
  $: "\\$",
  "#": "\\#",
  _: "\\_",
  "“": "``",
  "”": "''",
  '"': "''",
  "‘": "`",
  "’": "'",
  "–": "--",
  "—": "---",
};

function latex(text: string): string {
  return text
    .replace(/(^|[\s([–—-])"/g, "$1“")
    .replace(/[\\{}~^&%$#_“”"‘’–—]/g, (char) => LATEX[char]);
}

/** Bibliography styles lowercase titles, except inside braces: {RevGuard}, {LLM}. */
function keepCapitals(title: string): string {
  return title.replace(/[\p{L}\p{N}]+/gu, (word) => (/^[B-Z]$|.\p{Lu}/u.test(word) ? `{${word}}` : word));
}

const KEY_STOP_WORDS = new Set(
  "a an and are as at be by can do does for from have how i in is it may not of on or the to we what when why with".split(" "),
);

function citationKey({ title, authors, year }: PublicationCitation): string {
  const words = (text: string) =>
    text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().match(/[a-z0-9]+/g) ?? [];
  const surname = words(authors[0] ?? "").at(-1) ?? "";
  const topic = words(title).find((word) => !KEY_STOP_WORDS.has(word)) ?? "";
  const key = `${surname}${year}${topic}`;
  return /^[a-z]/.test(key) ? key : `paper${key}`;
}

const BIBTEX_TYPES = {
  conference: { type: "inproceedings", container: "booktitle" },
  journal: { type: "article", container: "journal" },
  other: { type: "misc", container: "howpublished" },
};

/** A BibTeX entry from the fields the paper has, or "" without a title. A paper
 * without a venue becomes `@misc`, which has no required fields. */
export function publicationBibtex(entry: PublicationStructuredEntry): string {
  const citation = publicationCitation(entry);
  const { title, authors, year, venue, doi, arxivId, url } = citation;
  if (!title) return "";
  const { type, container } = BIBTEX_TYPES[venue?.kind ?? "other"];
  const fields = Object.entries({
    title: keepCapitals(latex(title)),
    author: authors.map(latex).join(" and "),
    [container]: latex(venue?.name ?? ""),
    volume: venue?.volume,
    number: venue?.number,
    pages: venue?.pages,
    year,
    doi,
    eprint: arxivId,
    archivePrefix: arxivId && "arXiv",
    url: url.replace(/[{}]/g, encodeURIComponent),
  }).filter(([, value]) => value);
  return [
    `@${type}{${citationKey(citation)},`,
    fields.map(([name, value]) => `  ${name} = {${value}}`).join(",\n"),
    "}",
  ].join("\n");
}
