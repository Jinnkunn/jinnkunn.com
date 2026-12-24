// High-level pages CRUD over the generic ContentStore.

import {
  ContentStoreConflictError,
  ContentStoreNotFoundError,
  type ContentEntry,
  type ContentStore,
  type ContentVersion,
} from "@/lib/server/content-store";
import { getContentStore } from "@/lib/server/content-store-resolver";
import { moveDocuments, type DocumentMove } from "@/lib/server/move-documents";
import type { ProtectedAccessMode } from "@/lib/shared/access";
import { assertDocumentDraftSource } from "@/lib/shared/document-draft-validation";
import { parsePageFile } from "./meta";
import { assertPageSlugAvailable, assertValidPageSlug, isValidPageSlug, MAX_DEPTH } from "./slug";
import type { PageEntry } from "./types";

const PAGES_DIR = "pages";

function pageRelPath(slug: string): string {
  return `${PAGES_DIR}/${slug}.mdx`;
}

export type PageListItem = {
  entry: PageEntry;
  version: ContentVersion;
};

export type PageDetail = PageListItem & {
  source: string;
};

async function getStore(): Promise<ContentStore> {
  return getContentStore();
}

export { ContentStoreConflictError, ContentStoreNotFoundError };

export async function listPages(opts?: {
  includeDrafts?: boolean;
}): Promise<PageDetail[]> {
  const store = await getStore();
  // Recursive so hierarchical slugs (e.g. "docs/api/auth") show up. Each
  // file's relPath is `pages/<slug>.mdx`; strip the directory prefix and
  // extension to get the slug as the rest of the system sees it.
  const files = await store.readFiles(PAGES_DIR, { recursive: true });
  const out: PageDetail[] = [];
  for (const file of files) {
    if (!/\.mdx?$/.test(file.relPath)) continue;
    const rel = file.relPath.replace(/^pages\//, "");
    const slug = rel.replace(/\.mdx?$/, "");
    if (!slug) continue;
    try {
      const { entry } = parsePageFile(slug, file.content, { allowIncomplete: opts?.includeDrafts });
      if (!opts?.includeDrafts && entry.draft) continue;
      out.push({ entry, version: file.sha, source: file.content });
    } catch {
      continue;
    }
  }
  out.sort((a, b) => a.entry.title.localeCompare(b.entry.title));
  return out;
}

export async function readPage(slug: string, options: { allowIncomplete?: boolean } = {}): Promise<PageDetail | null> {
  assertValidPageSlug(slug);
  const store = await getStore();
  const file = await store.readFile(pageRelPath(slug));
  if (!file) return null;
  const { entry } = parsePageFile(slug, file.content, options);
  return { entry, version: file.sha, source: file.content };
}

export async function createPage(
  slug: string,
  source: string,
): Promise<PageDetail> {
  assertPageSlugAvailable(slug);
  assertDocumentDraftSource(source, "pages");
  const { entry } = parsePageFile(slug, source, { allowIncomplete: true });
  const store = await getStore();
  const { sha } = await store.writeFile(pageRelPath(slug), source, { ifMatch: null });
  return { entry, version: sha, source };
}

export async function updatePage(
  slug: string,
  source: string,
  ifMatch: ContentVersion,
): Promise<PageDetail> {
  assertValidPageSlug(slug);
  assertDocumentDraftSource(source, "pages");
  const { entry } = parsePageFile(slug, source, { allowIncomplete: true });
  const store = await getStore();
  const { sha } = await store.writeFile(pageRelPath(slug), source, { ifMatch });
  return { entry, version: sha, source };
}

export async function deletePage(
  slug: string,
  ifMatch: ContentVersion,
): Promise<void> {
  assertValidPageSlug(slug);
  const store = await getStore();
  await store.deleteFile(pageRelPath(slug), { ifMatch });
}

export type MovedPage = PageDetail & {
  /** What protects the new address. */
  access: ProtectedAccessMode | null;
  /** How many pages below it moved along. */
  subpages: number;
};

/** Move a page to a new slug, on request together with the pages below it.
 * The new slugs must be vacant. See moveDocuments for what else moves. */
export async function movePage(
  fromSlug: string,
  toSlug: string,
  ifMatch: ContentVersion,
  { withSubpages = false }: { withSubpages?: boolean } = {},
): Promise<MovedPage> {
  assertValidPageSlug(fromSlug);
  assertPageSlugAvailable(toSlug);
  if (fromSlug === toSlug) {
    throw new Error("source and target slug are identical");
  }
  const store = await getStore();
  const existing = await store.readFile(pageRelPath(fromSlug));
  if (!existing) {
    throw new ContentStoreNotFoundError(`page not found: ${fromSlug}`);
  }
  if (existing.sha !== ifMatch) {
    throw new ContentStoreConflictError({
      expected: ifMatch,
      actual: existing.sha,
    });
  }
  const targetExisting = await store.readFile(pageRelPath(toSlug));
  if (targetExisting) {
    throw new Error(`page already exists at ${toSlug}`);
  }
  const subpages = withSubpages
    ? subpageMoves(await store.listFiles(PAGES_DIR, { recursive: true }), fromSlug, toSlug)
    : [];
  // The slug is not stored in the source file's frontmatter (parsePageFile
  // takes the slug as an argument), so we don't need to rewrite the source.
  const access = await moveDocuments(store, PAGES_DIR, [
    { from: fromSlug, to: toSlug, version: existing.sha },
    ...subpages,
  ]);
  const { entry } = parsePageFile(toSlug, existing.content, { allowIncomplete: true });
  return { entry, version: existing.sha, source: existing.content, access, subpages: subpages.length };
}

function subpageMoves(files: ContentEntry[], fromSlug: string, toSlug: string): DocumentMove[] {
  const versions = new Map(
    files.map(({ relPath, sha }) => [relPath.slice(PAGES_DIR.length + 1).replace(/\.mdx$/, ""), sha]),
  );
  const moves = [...versions]
    // A page can move to an address below its own. What is there already stays.
    .filter(([slug]) => slug.startsWith(`${fromSlug}/`) && !slug.startsWith(`${toSlug}/`))
    .map(([slug, version]) => ({ from: slug, to: toSlug + slug.slice(fromSlug.length), version }));
  for (const { from, to } of moves) {
    if (!isValidPageSlug(to)) {
      throw new Error(`The subpage ${from} cannot move along: an address has at most ${MAX_DEPTH} parts.`);
    }
    if (versions.has(to)) throw new Error(`page already exists at ${to}`);
  }
  return moves;
}
