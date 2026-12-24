import type { PublicationReview } from "../../lib/shared/publication-snapshot.ts";
import { parseCollectionDraft, type CollectionDraft } from "./site-admin-collection-draft.ts";
import { componentEntryFingerprint } from "./site-admin-structured-collection-model.ts";

type SavedChange = PublicationReview["changes"][number];

export type EditorPublicationAction =
  | { kind: "live"; href: string }
  /** `detail` tells why more goes live than what is open in the editor. */
  | { kind: "review"; scope: string; detail?: string };

export function changedCollectionEntries(name: CollectionDraft["name"], change: SavedChange) {
  try {
    const rows = (source: string) => parseCollectionDraft(name, source).value.items.filter(
      (item) => !("type" in item && item.type === "divider"),
    );
    const before = rows(change.before);
    const after = rows(change.after);
    const liveById = new Map(before.map((item) => [item.id, componentEntryFingerprint(item)]));
    const savedIds = new Set(after.map((item) => item.id));
    if (liveById.size !== before.length || savedIds.size !== after.length) return null;

    // Compare the relative order of surviving entries, so an insert or
    // removal doesn't make every following entry look changed.
    const liveOrder = before.filter(({ id }) => savedIds.has(id)).map(({ id }) => id);
    const savedOrder = after.filter(({ id }) => liveById.has(id)).map(({ id }) => id);
    const movedIds = new Set(savedOrder.filter((id, index) => liveOrder[index] !== id));
    return new Map(after.map((item) => [
      item.id, movedIds.has(item.id) || liveById.get(item.id) !== componentEntryFingerprint(item),
    ]));
  } catch {
    return null;
  }
}

export function editorPublicationAction({
  path, href, change, scopes, entry, retryScope, pendingCount = 0,
}: {
  path: string;
  href: string;
  change?: SavedChange;
  scopes: ReadonlySet<string>;
  entry?: { scope: string; changed: boolean | undefined };
  retryScope?: string;
  /** How many saved changes the whole site has. */
  pendingCount?: number;
}): EditorPublicationAction | null {
  const viewLive = href ? { kind: "live" as const, href } : null;
  if (!change) return viewLive;
  const documentScope = `document:${path}`;
  const [, folder, name] = /^(\w+)\/(.+)\.mdx$/.exec(path) ?? [];
  const collection = folder === "components";
  let action: Extract<EditorPublicationAction, { kind: "review" }>;

  if (entry && scopes.has(entry.scope)) {
    action = { kind: "review", scope: entry.scope };
  } else if (entry && entry.changed !== true) {
    return entry.changed === false ? viewLive : null;
  } else if (scopes.has(documentScope)) {
    action = {
      kind: "review", scope: documentScope,
      ...(entry && { detail: "This entry goes live together with the other changes in this collection." }),
    };
  } else if (!entry && collection && [...scopes].some((scope) => scope.startsWith(`${name}:`))) {
    action = { kind: "review", scope: "" };
  } else {
    const what = change.before || collection ? "This change" : folder === "posts" ? "A new post" : "A new page";
    action = {
      kind: "review", scope: "all",
      ...(pendingCount > 1 && { detail: `${what} goes live together with everything else you have saved.` }),
    };
  }

  if (retryScope && (!entry || action.scope === retryScope) &&
    (retryScope === "all" || scopes.has(retryScope))) {
    return action.scope === retryScope ? action : { kind: "review", scope: retryScope };
  }
  return action;
}
