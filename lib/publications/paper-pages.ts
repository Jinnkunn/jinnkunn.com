// Every listed paper has a page at /publications/<slug>. Pure, no IO: the site,
// the prebuild script and Site Admin all work out addresses here.

import type { IdentifiedPublication } from "../../packages/content-core/src/publications.ts";
import { isValidPageSlug } from "../pages/slug.ts";
import { findPublicationByTitle } from "../seo/publication-page.ts";

const PAGE_PREFIX = "publications/";
// An address may have 60 characters. This leaves room for "-2026-2".
const MAX_NAME_LENGTH = 50;
const SMALL_WORD_AT_END = /-(?:a|an|and|as|at|by|for|from|in|of|on|or|the|to|via|with)$/;

function latinWords(text: string): string[] {
  return text.normalize("NFKD").replace(/[\p{M}'’]/gu, "").toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

/**
 * "CAB-KWS : Contrastive Augmentation: ..." becomes "cab-kws". The part before
 * the colon is enough if it has several words or is a name such as RevGuard. A
 * lone word such as "Position" says too little, so the whole title counts.
 *
 * Public addresses follow from this rule. Changing it would break them.
 */
export function slugFromPaperTitle(title: string): string {
  const [name, subtitle] = title.split(/:\s/, 2);
  const named = subtitle && (latinWords(name).length > 1 || /[\p{L}\d][\p{Lu}\d]/u.test(name));
  let slug = latinWords(named ? name : title).join("-");
  if (slug.length <= MAX_NAME_LENGTH) return slug;
  slug = slug.slice(0, MAX_NAME_LENGTH + 1).replace(/-[^-]*$/, "").slice(0, MAX_NAME_LENGTH);
  while (SMALL_WORD_AT_END.test(slug)) slug = slug.replace(SMALL_WORD_AT_END, "");
  return slug;
}

function yearOf(paper: IdentifiedPublication): string {
  return /\d{4}/.exec(paper.year)?.[0] ?? "";
}

function* slugCandidates(paper: IdentifiedPublication): Generator<string> {
  const name = slugFromPaperTitle(paper.title);
  if (name) yield name;
  const dated = [name || "paper", yearOf(paper)].filter(Boolean).join("-");
  yield dated;
  for (let number = 2; ; number += 1) yield `${dated}-${number}`;
}

/**
 * The address of every paper, by entry ID, without two papers sharing one.
 * Stored addresses come first. Of several papers with the same name, the oldest
 * gets the plain address and the others add their year.
 */
export function paperSlugs(papers: IdentifiedPublication[]): Map<string, string> {
  const slugs = new Map<string, string>();
  const taken = new Set<string>();
  const assign = (paper: IdentifiedPublication, slug: string) => {
    slugs.set(paper.entryId, slug);
    taken.add(slug);
  };
  for (const paper of papers) {
    const { slug } = paper;
    if (slug && !slug.includes("/") && isValidPageSlug(slug) && !taken.has(slug)) assign(paper, slug);
  }
  const unnamed = papers.filter(({ entryId }) => !slugs.has(entryId)).sort((a, b) =>
    (yearOf(a) || "9999").localeCompare(yearOf(b) || "9999") || a.entryId.localeCompare(b.entryId));
  for (const paper of unnamed) {
    if (slugs.has(paper.entryId)) continue;
    for (const slug of slugCandidates(paper)) {
      if (taken.has(slug)) continue;
      assign(paper, slug);
      break;
    }
  }
  return slugs;
}

/**
 * Keeps addresses fixed once they are public. A published paper whose new title
 * would give another address stores the one it has. A new paper that would take
 * an address in use stores a different one, so it can be published by itself.
 * Every other paper stores nothing and keeps following its title.
 */
export function keepPaperSlugs(
  papers: IdentifiedPublication[],
  published: IdentifiedPublication[],
): IdentifiedPublication[] {
  const live = paperSlugs(published);
  const stored = new Map(published.map(({ entryId, slug }) => [entryId, slug]));
  const slugs = paperSlugs(papers.map((paper) => ({ ...paper, slug: live.get(paper.entryId) })));
  return papers.map((paper) => {
    const slug = slugs.get(paper.entryId);
    if (slug !== slugFromPaperTitle(paper.title) || slug === stored.get(paper.entryId)) return { ...paper, slug };
    const rest = { ...paper };
    delete rest.slug;
    return rest;
  });
}

export type PaperPage<Page> = {
  paper: IdentifiedPublication;
  /** Where the list, the search and the sitemap send readers. */
  route: string;
  /** The paper's own address, which keeps working when a page written for the
   * paper has another one. */
  alias?: string;
  /** The page written for this paper, if there is one. */
  page?: Page;
};

/**
 * One page for each paper. A page written by hand belongs to the paper with its
 * title or address, supplies the text, and keeps its address.
 *
 * `pages` must not contain drafts: a draft at a paper's address stays private
 * and the generated page is shown instead.
 */
export function paperPages<Page extends { slug: string; title: string }>(
  papers: IdentifiedPublication[],
  pages: Page[],
  isPublic: (route: string) => boolean,
): PaperPage<Page>[] {
  const slugs = paperSlugs(papers);
  const ownRoute = ({ entryId }: IdentifiedPublication) => `/${PAGE_PREFIX}${slugs.get(entryId)}`;
  const written = new Map<string, Page>();
  for (const page of pages) {
    const route = `/${page.slug}`;
    if (!page.slug.startsWith(PAGE_PREFIX) || !isPublic(route)) continue;
    const paper = findPublicationByTitle(papers, page.title) ??
      papers.find((candidate) => ownRoute(candidate) === route) ??
      // The list has a new title and the page still has the one the address came from.
      papers.find(({ slug }) => slug && slug === slugFromPaperTitle(page.title));
    if (paper && (!written.has(paper.entryId) || ownRoute(paper) === route)) written.set(paper.entryId, page);
  }
  const writtenRoutes = new Set([...written.values()].map(({ slug }) => `/${slug}`));

  return papers.flatMap((paper, index) => {
    // A paper can be on /publications twice: by itself and in the list.
    if (papers.findIndex(({ entryId }) => entryId === paper.entryId) !== index) return [];
    const page = written.get(paper.entryId);
    const own = ownRoute(paper);
    // A page written for another paper can sit at this address.
    const ownWorks = Boolean(paper.title.trim()) && isPublic(own) && !writtenRoutes.has(own);
    if (page) return [{ paper, page, route: `/${page.slug}`, ...(ownWorks ? { alias: own } : {}) }];
    return ownWorks ? [{ paper, route: own }] : [];
  });
}
