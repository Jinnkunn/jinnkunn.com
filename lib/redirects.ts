// The table of renamed pages and posts, saved as `redirects.json` next to the
// content. For an address without a page, cloudflare/worker-entry.mjs looks here
// which page used to have it, and leads visitors to the address where that page
// is published. The table itself is not part of a publication.
//
// Schema:
//   {
//     "pages": { "<oldSlug>": "<newSlug>" },
//     "posts": { "<oldSlug>": "<newSlug>" }
//   }
//
// Every movePage / movePost adds an entry, and entries that led to the old
// slug follow: A → B → C is saved as A → C and B → C.

import {
  ContentStoreConflictError,
  ContentStoreNotFoundError,
  type ContentStore,
} from "./server/content-store.ts";
import { getContentStore } from "./server/content-store-resolver.ts";

export type RedirectKind = "pages" | "posts";

export interface RedirectsTable {
  pages: Record<string, string>;
  posts: Record<string, string>;
}

function emptyRedirectsTable(): RedirectsTable {
  return { pages: {}, posts: {} };
}

export function normalizeRedirectsTable(raw: unknown): RedirectsTable {
  if (!raw || typeof raw !== "object") return emptyRedirectsTable();
  const obj = raw as Record<string, unknown>;
  const out = emptyRedirectsTable();
  for (const kind of ["pages", "posts"] as const) {
    const sub = obj[kind];
    if (sub && typeof sub === "object" && !Array.isArray(sub)) {
      for (const [from, to] of Object.entries(sub)) {
        if (typeof from === "string" && typeof to === "string" && from && to) {
          out[kind][from] = to;
        }
      }
    }
  }
  return out;
}

const REDIRECTS_REL = "redirects.json";

async function readRedirectsFile(
  store: ContentStore,
): Promise<{ table: RedirectsTable; sha: string | null }> {
  const file = await store.readFile(REDIRECTS_REL);
  if (!file) return { table: emptyRedirectsTable(), sha: null };
  try {
    return {
      table: normalizeRedirectsTable(JSON.parse(file.content)),
      sha: file.sha,
    };
  } catch {
    // Corrupt JSON — start fresh but keep the existing sha so the next
    // write replaces it cleanly.
    return { table: emptyRedirectsTable(), sha: file.sha };
  }
}

export async function readRedirects(): Promise<RedirectsTable> {
  const store = await getContentStore();
  const { table } = await readRedirectsFile(store);
  return table;
}

/** Drop a single redirect entry. Used by the admin UI when the user
 * wants to forget an old slug (after enough time, or if the redirect
 * was created in error). Idempotent — a missing entry is a no-op. */
export async function deleteRedirect(
  kind: RedirectKind,
  fromSlug: string,
): Promise<void> {
  if (!fromSlug) return;
  const store = await getContentStore();
  await deleteRedirectFromStore(store, kind, fromSlug);
}

export async function deleteRedirectFromStore(
  store: ContentStore,
  kind: RedirectKind,
  fromSlug: string,
): Promise<void> {
  if (!fromSlug) return;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { table, sha } = await readRedirectsFile(store);
    if (!table[kind][fromSlug]) return; // nothing to do
    delete table[kind][fromSlug];
    try {
      if (isRedirectsTableEmpty(table)) {
        if (sha) await store.deleteFile(REDIRECTS_REL, { ifMatch: sha });
      } else {
        await store.writeFile(REDIRECTS_REL, serializeRedirectsTable(table), {
          ifMatch: sha,
        });
      }
      return;
    } catch (err) {
      if (err instanceof ContentStoreConflictError && attempt === 0) {
        continue;
      }
      if (err instanceof ContentStoreNotFoundError) {
        return;
      }
      throw err;
    }
  }
}

/** Remember where documents went, one entry per move. */
export async function appendRedirects(
  kind: RedirectKind,
  moves: readonly { from: string; to: string }[],
): Promise<void> {
  if (moves.length === 0) return;
  const store = await getContentStore();
  // Optimistic concurrency: read, mutate, write with ifMatch. Retry
  // once on conflict (rare — only happens when a parallel rename runs).
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { table, sha } = await readRedirectsFile(store);
    for (const { from, to } of moves) addRename(table[kind], from, to);
    const next = serializeRedirectsTable(table);
    try {
      await store.writeFile(REDIRECTS_REL, next, { ifMatch: sha });
      return;
    } catch (err) {
      if (err instanceof ContentStoreConflictError && attempt === 0) {
        continue;
      }
      // Not-found on a fresh repo — first write needs ifMatch: null.
      if (err instanceof ContentStoreNotFoundError && attempt === 0) {
        await store.writeFile(REDIRECTS_REL, next, { ifMatch: null });
        return;
      }
      throw err;
    }
  }
}

function addRename(renames: Record<string, string>, fromSlug: string, toSlug: string): void {
  renames[fromSlug] = toSlug;
  // Anyone aimed at the old slug now goes directly to the new one.
  for (const [from, to] of Object.entries(renames)) {
    if (to === fromSlug) renames[from] = toSlug;
  }
  // A page lives at the new slug now, so that address leads nowhere else.
  delete renames[toSlug];
}

function isRedirectsTableEmpty(table: RedirectsTable): boolean {
  return Object.keys(table.pages).length === 0 && Object.keys(table.posts).length === 0;
}

function serializeRedirectsTable(table: RedirectsTable): string {
  return `${JSON.stringify(
    {
      pages: sortedRecord(table.pages),
      posts: sortedRecord(table.posts),
    },
    null,
    2,
  )}\n`;
}

function sortedRecord(obj: Record<string, string>): Record<string, string> {
  const keys = Object.keys(obj).sort();
  const out: Record<string, string> = {};
  for (const k of keys) out[k] = obj[k];
  return out;
}
