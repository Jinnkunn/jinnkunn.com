import type { IdentifiedPublication } from "../../packages/content-core/src/publications.ts";
import { detectSiteOrigin } from "../seo/metadata.ts";
import { publicationAnchorId } from "../shared/publication-identity.ts";
import { isPaperLink, publicationLinks } from "../shared/publication-links.ts";

/** Web addresses anywhere in a text, and the targets of links within this site. */
const ADDRESS = /https?:\/\/[^\s"'`<>()[\]{}]+|(?<=\]\(<?|\bhref=["'`{]*)\/[^\s"'`<>()[\]{}]*/g;

/**
 * One spelling for all addresses of a page. On arXiv these are the abstract, the
 * PDF, every version, and the DOI.
 */
function comparable(address: string): string {
  const site = detectSiteOrigin();
  let url: URL;
  try {
    url = new URL(address.replace(/[.,;:!?]+$/, ""), site);
  } catch {
    return address;
  }
  const path = url.pathname.replace(/\/+$/, "");
  if (url.origin === new URL(site).origin) return path === "/publications" ? path + url.hash : path;
  const host = url.hostname.replace(/^www\./, "");
  const arxivId = host === "arxiv.org" ? /^\/\w+\/(\d{4}\.\d{4,5})/.exec(path)
    : host === "doi.org" ? /^\/10\.48550\/arxiv\.(\d{4}\.\d{4,5})/i.exec(path) : null;
  if (arxivId) return `arXiv ${arxivId[1]}`;
  // Case does not matter in a DOI.
  return host + (host === "doi.org" ? path.toLowerCase() : path) + url.search;
}

/** Whether a text links to a paper: to its page, its place in the list, or the paper elsewhere. */
export function linksToPaper(
  source: string,
  { paper, route, alias }: { paper: IdentifiedPublication; route: string; alias?: string },
): boolean {
  const own = [route, alias, `/publications#${publicationAnchorId(paper.entryId)}`].filter((address) => address !== undefined);
  const elsewhere = publicationLinks(paper).filter(isPaperLink).map(({ href }) => href);
  const addresses = new Set([...own, ...elsewhere].map(comparable));
  return (source.match(ADDRESS) ?? []).some((address) => addresses.has(comparable(address)));
}
