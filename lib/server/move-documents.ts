import { appendRedirects, type RedirectKind } from "../redirects.ts";
import type { ProtectedAccessMode } from "../shared/access.ts";
import type { ContentStore, ContentVersion } from "./content-store.ts";
import { getSiteAdminSourceStore } from "./site-admin-source-store.ts";

export type DocumentMove = { from: string; to: string; version: ContentVersion };

/**
 * Gives pages or posts new addresses. What belongs to an address moves along:
 * the earlier versions, the access rule, and visitors, who are led from the old
 * address to the new one. The new addresses must be free. Returns what protects
 * the first of them.
 */
export async function moveDocuments(
  store: ContentStore,
  kind: RedirectKind,
  moves: DocumentMove[],
): Promise<ProtectedAccessMode | null> {
  const rules = getSiteAdminSourceStore();
  const address = (slug: string) => (kind === "posts" ? `/blog/${slug}` : `/${slug}`);
  const access = await rules.protectNewAddresses(
    moves.map(({ from, to }) => ({ from: address(from), to: address(to) })),
  );

  const moved: DocumentMove[] = [];
  const dropUnusedRules = async () => {
    const files = await store.listFiles(kind, { recursive: true });
    const used = files.map(({ relPath }) => `/${relPath.slice(kind.length + 1).replace(/\.mdx$/, "")}/`);
    // A rule also covers the pages below its address.
    const unused = moved.filter(({ from }) => !used.some((path) => path.startsWith(`/${from}/`)));
    await rules.dropProtected(unused.map(({ from }) => address(from)));
  };
  try {
    for (const move of moves) {
      await store.moveFile(`${kind}/${move.from}.mdx`, `${kind}/${move.to}.mdx`, { ifMatch: move.version });
      moved.push(move);
    }
  } finally {
    // These documents have moved, and a failure here is no reason to undo that.
    await Promise.allSettled([appendRedirects(kind, moved), dropUnusedRules()]);
  }
  return access;
}
