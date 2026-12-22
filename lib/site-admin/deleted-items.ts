// Rows for the "Deleted posts" and "Deleted pages" lists in Site Admin.

import type { DeletedDocument } from "@jinnkunn/document-repository";

import { parsePageFile } from "../pages/meta.ts";
import { parsePostFile } from "../posts/meta.ts";
import { normalizeSiteAdminVersionPath } from "./version-path.ts";

export type DeletedItem = {
  /** As `/api/site-admin/versions` expects it, e.g. "content/pages/bio.mdx". */
  path: string;
  slug: string;
  title: string;
  commitSha: string;
  /** `null` when the item went before deletions were put on record. */
  deletedAt: string | null;
  authorName: string;
};

function titleOf(kind: string, slug: string, opening: string): string {
  const parse = kind === "posts" ? parsePostFile : parsePageFile;
  try {
    return parse(slug, opening, { allowIncomplete: true }).entry.title || slug;
  } catch {
    return slug;
  }
}

/** `null` for files the versions API cannot restore. */
export function toDeletedItem(document: DeletedDocument): DeletedItem | null {
  const path = normalizeSiteAdminVersionPath(`content/${document.path}`);
  const match = /^content\/(posts|pages)\/(.+)\.mdx$/.exec(path);
  if (!match) return null;
  const [, kind, slug] = match;
  return {
    path,
    slug,
    title: titleOf(kind, slug, document.opening),
    commitSha: document.version,
    deletedAt: document.deletedAt,
    authorName: document.actor,
  };
}
