import { reorderDraftEntries, type DropPlacement } from "./site-admin-structured-collection-model.ts";

/** Reorders the roles; one that lands beside a role of the other group joins that group. */
export function reorderWorksEntriesAcrossGroups<
  T extends { id: string; category: "recent" | "passed" },
>(items: T[], sourceId: string, targetId: string, placement: DropPlacement): T[] {
  const category = items.find((item) => item.id === targetId)?.category;
  const next = reorderDraftEntries(items, sourceId, targetId, placement);
  if (next === items || !category) return items;
  return next.map((item) => (item.id === sourceId ? { ...item, category } : item));
}
