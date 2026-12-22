import "server-only";

import { parseFragment, type DefaultTreeAdapterTypes } from "parse5";

import { parsePaperId, type PaperId, type PublicationLookup } from "../shared/publication-lookup.ts";
import { logWarn } from "./error-log.ts";
import { readTextWithLimit } from "./request-guards.ts";

/**
 * Looks up one paper at Crossref or arXiv for the Publications editor.
 *
 * Callers pass an identifier, never an address, and redirects are not
 * followed, so requests only reach these two services. They get a generic
 * client name instead of the contact email that Crossref suggests.
 */

const USER_AGENT = "publication-metadata-lookup/1.0";
const TIMEOUT_MS = 15_000;
const MAX_ANSWER_BYTES = 1024 * 1024;

type Service = "Crossref" | "arXiv";

type LookupFailure = { ok: false; status: 404 | 502 | 504; code: string; error: string };

export type LookupResult = { ok: true; paper: PublicationLookup } | LookupFailure;

function failure(status: LookupFailure["status"], code: string, reason: string): LookupFailure {
  return { ok: false, status, code, error: `${reason}, or fill in the form yourself.` };
}

/** `read` returns null when the answer holds no paper. */
async function ask(
  service: Service,
  url: string,
  read: (body: string) => PublicationLookup | null,
  signal: AbortSignal,
  form?: URLSearchParams,
): Promise<LookupResult> {
  let problem: unknown;
  try {
    const response = await fetch(url, {
      method: form && "POST",
      body: form,
      cache: "no-store",
      headers: { "user-agent": USER_AGENT },
      redirect: "manual",
      signal,
    });
    if (response.ok) {
      const answer = await readTextWithLimit(response, MAX_ANSWER_BYTES);
      const paper = answer.ok ? read(answer.body) : null;
      if (paper) return { ok: true, paper };
      problem = answer.ok ? null : answer.reason;
    } else {
      await response.body?.cancel();
      problem = response.status === 404 ? null : `HTTP ${response.status}`;
    }
  } catch (error) {
    if (signal.aborted) {
      return failure(504, "PUBLICATION_LOOKUP_TIMEOUT", `${service} did not answer in time. Try again`);
    }
    problem = error;
  }
  if (problem === null) {
    const id = service === "arXiv" ? "ID" : "DOI";
    return failure(404, "PUBLICATION_NOT_FOUND", `${service} has no paper with this ${id}. Check it`);
  }
  logWarn({ source: "publication-lookup", message: `${service} lookup failed`, detail: problem });
  return failure(502, "PUBLICATION_LOOKUP_FAILED", `${service} could not answer. Try again later`);
}

function lookUpDoi(doi: string, signal: AbortSignal) {
  const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
  return ask("Crossref", url, (body) => crossrefPaper(JSON.parse(body).message, doi), signal);
}

export async function lookUpPublication(
  { kind, id }: PaperId,
  { timeoutMs = TIMEOUT_MS } = {},
): Promise<LookupResult> {
  const signal = AbortSignal.timeout(timeoutMs);
  if (kind === "doi") return lookUpDoi(id, signal);

  // arXiv's query API takes seconds, and sometimes refuses. This one takes a fraction of a second.
  // It caches what it answers to a link, so a new paper could stay unknown for a day. A form gets around that.
  const form = new URLSearchParams({ verb: "GetRecord", identifier: `oai:arXiv.org:${id}`, metadataPrefix: "arXiv" });
  const preprint = await ask("arXiv", "https://oaipmh.arxiv.org/oai", (body) => arxivPaper(body, id), signal, form);
  const doi = preprint.ok ? parsePaperId(preprint.paper.doiUrl) : null;
  if (!preprint.ok || !doi) return preprint;

  // The paper is out: describe the published version and keep the arXiv link.
  const published = await lookUpDoi(doi.id, signal);
  if (!published.ok) return preprint;
  const { arxivUrl } = preprint.paper;
  // Many publishers do not send their abstracts to Crossref.
  const abstract = published.paper.abstract || preprint.paper.abstract;
  return { ok: true, paper: { ...published.paper, source: "arXiv and Crossref", arxivUrl, abstract } };
}

type PersonName = { given?: string; family?: string; suffix?: string };

type CrossrefDate = { "date-parts"?: (number | null)[][] };

/** The parts of https://api.crossref.org/works/{doi} that the form has a field for. */
type CrossrefWork = {
  type?: string;
  title?: string[];
  subtitle?: string[];
  author?: (PersonName & { name?: string })[];
  "container-title"?: string[];
  event?: { name?: string };
  institution?: { name?: string }[];
  assertion?: { name?: string; value?: string }[];
  volume?: string;
  issue?: string;
  page?: string;
  "article-number"?: string;
  "published-print"?: CrossrefDate;
  issued?: CrossrefDate;
  resource?: { primary?: { URL?: string } };
  abstract?: string;
};

function crossrefPaper(work: CrossrefWork, doi: string): PublicationLookup {
  const [title, subtitle] = [work.title, work.subtitle].map((values) => plainText(values?.[0]));
  const year = [work["published-print"], work.issued].map((date) => date?.["date-parts"]?.[0]?.[0]);
  const venues = venueNames(work);
  const page = work.resource?.primary?.URL ?? "";
  // Many of these addresses only lead to the DOI's page once more.
  const redirect = page.toLowerCase().includes(doi.toLowerCase()) || page.includes("linkinghub.elsevier.com");
  return {
    source: "Crossref",
    title: title.includes(subtitle) ? title : `${title}${/[?!:]$/.test(title) ? "" : ":"} ${subtitle}`,
    authors: (work.author ?? [])
      .map((author) => plainText(author.family ? shortName(author) : author.name))
      .filter(Boolean),
    year: String(year.find(Boolean) ?? ""),
    venue: venues.length ? [...venues, ...venueNumbers(work)].join(", ") : "",
    venueType: venueType(work, venues),
    url: /^https?:/.test(page) && !redirect ? page : "",
    doiUrl: `https://doi.org/${doi}`,
    arxivUrl: "",
    abstract: abstractText(jatsParagraphs(work.abstract)),
  };
}

/** Publishers write abstracts as "<jats:title>Abstract</jats:title><jats:p>We show …</jats:p>". */
function jatsParagraphs(markup = ""): string[] {
  return markup
    .split(/<\/?(?:jats:)?(?:title|p)\b[^>]*>/)
    .map(plainText)
    .filter((text) => !/^abstract$/i.test(text));
}

/** The journal, or the book and the series it is part of. */
function venueNames(work: CrossrefWork): string[] {
  if (work.type === "posted-content") return [plainText(work.institution?.[0]?.name)].filter(Boolean);
  const [series = "", book = series] = (work["container-title"] ?? []).map(plainText);
  const names = work.type === "journal-article" ? [series] : [conferenceName(work, book), series];
  return [...new Set(names)].filter(Boolean);
}

/** Springer can title a volume by topic ("Pattern Recognition") and name the conference elsewhere. */
function conferenceName(work: CrossrefWork, book: string): string {
  const [name, acronym, year = ""] = ["name", "acronym", "year"].map(
    (key) => work.assertion?.find((item) => item.name === `conference_${key}`)?.value,
  );
  return name && acronym && !book.includes(acronym) ? `${name} (${`${acronym} ${year}`.trim()})` : book;
}

/** Written so that the BibTeX export can read them back. */
function venueNumbers({ volume, issue, page, "article-number": article }: CrossrefWork): string[] {
  const pages = page || article || "";
  return [
    volume && `vol. ${volume}`,
    issue && `no. ${issue}`,
    pages && (/[-–]/.test(pages) ? `pp. ${pages.replace(/\s*[-–]+\s*/, "–")}` : `p. ${pages}`),
  ].filter((part): part is string => Boolean(part));
}

/** Crossref files AAAI papers as journal articles and Springer proceedings as
 * book chapters, so the names of the venue decide first. */
function venueType(work: CrossrefWork, venues: string[]): string {
  const names = [...venues, work.event?.name].join(" ");
  if (work.type === "posted-content") return "Preprint";
  if (/\bworkshops?\b/i.test(names)) return "Workshop";
  if (work.type === "proceedings-article" || /\b(?:conference|symposium|lecture notes in)\b/i.test(names)) {
    return "Conference";
  }
  return work.type === "journal-article" ? "Journal" : "";
}

/** Reads an answer in arXiv's own format: https://info.arxiv.org/help/oa/index.html */
function arxivPaper(answer: string, id: string): PublicationLookup | null {
  const [record] = elements(parseFragment(answer), "arxiv");
  if (!record) {
    if (answer.includes("idDoesNotExist")) return null;
    throw new Error("The answer has no record");
  }
  const value = (parent: Element, tag: string) => {
    const [element] = elements(parent, tag);
    return element ? cleanText(textOf(element)) : "";
  };
  const doi = parsePaperId(value(record, "doi"));
  const [abstract] = elements(record, "abstract");
  return {
    source: "arXiv",
    title: value(record, "title"),
    authors: elements(record, "author")
      .map((author) => shortName({
        given: value(author, "forenames"),
        family: value(author, "keyname"),
        suffix: value(author, "suffix"),
      }))
      // Large teams add entries such as ":" between the names.
      .filter((name) => /\p{L}/u.test(name)),
    // The record only dates the latest version. The ID begins with the year and month of the first.
    year: `20${id.slice(0, 2)}`,
    venue: "arXiv preprint",
    venueType: "Preprint",
    url: "",
    doiUrl: doi?.kind === "doi" ? `https://doi.org/${doi.id}` : "",
    arxivUrl: `https://arxiv.org/abs/${id}`,
    // An indented line begins a new paragraph. Other line breaks only wrap the text.
    abstract: abstract ? abstractText(textOf(abstract).trim().split(/\n\s+/)) : "",
  };
}

/** Formulas stay as "$x$", because a paper's page shows them. Other TeX becomes plain text. */
function abstractText(paragraphs: string[]): string {
  return paragraphs
    .map((paragraph) => cleanText(paragraph)
      .replace(/\\[()]/g, () => "$")
      .split(/((?<!\\)\$[^$]+(?<!\\)\$)/)
      .map((part, index) => (index % 2 ? part.replace(/^\$ (.+) \$$/, (_, formula) => `$${formula}$`) : withoutTex(part)))
      .join(""))
    .filter(Boolean)
    .join("\n\n");
}

function withoutTex(text: string): string {
  return text
    .replace(/\\href\s*\{([^{}]*)\}\s*\{([^{}]*)\}/g, "$2 ($1)")
    .replace(/\\(?:emph|mbox|underline|url|text(?:bf|it|rm|sc|sf|tt)?)\s*\{([^{}]*)\}/g, "$1")
    .replace(/\\([%&_#$])/g, "$1")
    .replace(/``|''/g, '"');
}

/** The entries in the list write authors as "J. Chen", and "Wen-li Wang" becomes "W.-L. Wang". */
function shortName({ given = "", family, suffix }: PersonName): string {
  const initials = given
    .replace(/\.(?!-)/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((name) => name.split(/[-‐‑]/).filter(Boolean).map(([letter]) => `${letter.toUpperCase()}.`).join("-"));
  return [...initials, family, suffix].filter(Boolean).join(" ");
}

type ParentNode = DefaultTreeAdapterTypes.ParentNode;
type Element = DefaultTreeAdapterTypes.Element;

function elements(node: ParentNode, tagName: string): Element[] {
  return node.childNodes.flatMap((child) =>
    "tagName" in child ? [...(child.tagName === tagName ? [child] : []), ...elements(child, tagName)] : []);
}

function textOf(node: ParentNode): string {
  return node.childNodes
    .map((child) => ("value" in child ? child.value : "childNodes" in child ? textOf(child) : ""))
    .join("");
}

function cleanText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Crossref values can contain markup and entities, and some publishers escape those twice:
 * "<i>E. coli</i> &amp;amp; friends". */
function plainText(markup = ""): string {
  return cleanText(textOf(parseFragment(markup.replace(/&amp;(?=#?\w+;)/g, "&"))));
}
