import { findDoi } from "./publication-citation.ts";

export type PaperId = { kind: "doi" | "arxiv"; id: string };

/** A paper as Crossref or arXiv describes it. What they do not state stays empty. */
export type PublicationLookup = {
  source: string;
  title: string;
  authors: string[];
  year: string;
  venue: string;
  venueType: string;
  url: string;
  doiUrl: string;
  arxivUrl: string;
  /** Plain text with a blank line between paragraphs. Formulas stand in dollar signs. */
  abstract: string;
};

export const PAPER_ID_HINT =
  "This is not a complete DOI or arXiv ID. Use one like 10.1145/3442188.3445922 or 1706.03762, or fill in the form yourself.";

const ARXIV_ID = /(?:^|\barxiv\S*?[:/.\s])\s*(\d{2}(?:0[1-9]|1[0-2])\.\d{4,5})(?:v\d+)?(?!\w)/i;

/** Finds the identifier in what was pasted: an ID, a link, or a line with one in it.
 * arXiv's own DOIs (10.48550/arXiv.1706.03762) are not in Crossref, so they count as arXiv IDs. */
export function parsePaperId(text: string): PaperId | null {
  const input = text.trim().replace(/%2F/gi, "/");
  const arxivId = ARXIV_ID.exec(input)?.[1];
  if (arxivId) {
    // Since 2015 five digits follow the dot, and before that four. With a digit missing, arXiv finds another paper.
    const complete = arxivId.length === (arxivId >= "1501" ? 10 : 9);
    return complete ? { kind: "arxiv", id: arxivId } : null;
  }
  const doi = findDoi(input)
    .replace(/\/?[?#].*$/, "")
    // Links to a publisher's page can name a format after the DOI.
    .replace(/(?:\.pdf|\/(?:abstract|e?pdf|full|html|meta))$/i, "");
  return doi && !doi.startsWith("10.48550/") ? { kind: "doi", id: doi } : null;
}
