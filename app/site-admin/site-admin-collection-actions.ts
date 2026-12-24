import type { Dispatch, SetStateAction } from "react";
import { todayInHalifax } from "../../lib/shared/presentation-time.ts";
import { commitCollectionDraft, type CollectionHistory, type CollectionDraft } from "./site-admin-collection-draft.ts";
import {
  createComponentEntryId, moveDraftEntry, reorderDraftEntries,
  type NewsComponentDraft, type NewsDraftEntry, type TeachingComponentDraft, type TeachingDraftEntry,
  type WorksComponentDraft, type WorksDraftEntry, type PublicationsComponentDraft, type PublicationDraftEntry, type DropPlacement,
} from "./site-admin-structured-collection-model.ts";
import { withTeachingTerm } from "./site-admin-teaching-term.ts";
import { reorderWorksEntriesAcrossGroups } from "./site-admin-works-drag.ts";

export function createCollectionActions({
  setCollectionHistory, setComponentExpandedIds, setComponentSearch, selectedComponentName, componentSearch, teachingTerm,
}: {
  setCollectionHistory: Dispatch<SetStateAction<CollectionHistory | null>>;
  setComponentExpandedIds: Dispatch<SetStateAction<string[]>>;
  setComponentSearch: Dispatch<SetStateAction<string>>;
  selectedComponentName: CollectionDraft["name"] | null;
  componentSearch: string;
  teachingTerm: string;
}) {
  function updateNewsDraft(
    updater: (draft: NewsComponentDraft) => NewsComponentDraft,
    group = "",
  ) {
    setCollectionHistory((current) => current?.present.name === "news"
      ? commitCollectionDraft(current, { name: "news", value: updater(current.present.value) }, group) : current);
  }

  function addNewsEntry() {
    const id = createComponentEntryId("news");
    updateNewsDraft((draft) => ({
      ...draft,
      items: [
        {
          id,
          type: "entry",
          date: todayInHalifax(),
          body: "",
        },
        ...draft.items,
      ],
    }));
    setComponentExpandedIds([id]);
    setComponentSearch("");
  }

  function addNewsDivider() {
    const id = createComponentEntryId("divider");
    updateNewsDraft((draft) => ({
      ...draft,
      items: [
        {
          id,
          type: "divider",
        },
        ...draft.items,
      ],
    }));
  }

  function updateNewsItem(nextItem: NewsDraftEntry) {
    updateNewsDraft((draft) => ({
      ...draft,
      items: draft.items.map((item) => {
        if (item.id !== nextItem.id || item.type !== "entry") return item;
        return nextItem;
      }),
    }), `edit:${nextItem.id}`);
  }

  function deleteNewsItem(id: string) {
    updateNewsDraft((draft) => ({
      ...draft,
      items: draft.items.filter((item) => item.id !== id),
    }));
    setComponentExpandedIds((current) => current.filter((entryId) => entryId !== id));
  }

  function duplicateNewsItem(id: string) {
    const copyId = createComponentEntryId("news");
    updateNewsDraft((draft) => {
      const index = draft.items.findIndex((item) => item.id === id);
      const source = draft.items[index];
      if (!source || source.type !== "entry") return draft;
      const copy = { ...source, id: copyId };
      return {
        ...draft,
        items: [...draft.items.slice(0, index + 1), copy, ...draft.items.slice(index + 1)],
      };
    });
    setComponentExpandedIds([copyId]);
    setComponentSearch("");
  }

  function moveSelectedNewsItem(id: string, direction: -1 | 1) {
    updateNewsDraft((draft) => ({
      ...draft,
      items: moveDraftEntry(
        draft.items,
        draft.items.findIndex((item) => item.id === id),
        direction,
      ),
    }));
  }

  function updateTeachingDraft(
    updater: (draft: TeachingComponentDraft) => TeachingComponentDraft,
    group = "",
  ) {
    setCollectionHistory((current) => current?.present.name === "teaching"
      ? commitCollectionDraft(current, { name: "teaching", value: updater(current.present.value) }, group) : current);
  }

  function addTeachingEntry(term = teachingTerm, fields?: Partial<Omit<TeachingDraftEntry, "id">>) {
    const id = createComponentEntryId("teaching");
    updateTeachingDraft((draft) => {
      const previous = draft.items.find((item) => item.term === term);
      const entry = {
        term, period: previous?.period ?? "", role: previous?.role ?? "", courseCode: "", courseName: "", ...fields, id,
      };
      const groupIndex = draft.items.findIndex((item) => item.term === term);
      const insertAt = groupIndex < 0 ? 0 : groupIndex;
      return { ...draft, items: [...draft.items.slice(0, insertAt), entry, ...draft.items.slice(insertAt)] };
    });
    setComponentExpandedIds([id]);
    setComponentSearch("");
  }

  function updateTeachingTerm(term: string, nextTerm: string, defaults: Pick<TeachingDraftEntry, "role" | "period">, fillEmpty = false) {
    updateTeachingDraft((draft) => ({
      ...draft,
      items: draft.items.map((item) => item.term !== term ? item : {
        ...withTeachingTerm(item, nextTerm),
        ...(fillEmpty && !item.role.trim() && { role: defaults.role }),
        ...(fillEmpty && !item.period.trim() && { period: defaults.period }),
      }),
    }));
  }

  function updateTeachingItem(nextItem: TeachingDraftEntry) {
    updateTeachingDraft((draft) => ({
      ...draft,
      items: draft.items.map((item) =>
        item.id === nextItem.id ? nextItem : item,
      ),
    }), `edit:${nextItem.id}`);
  }

  /** Adds a course that has a page, or only the link if the course is in the list already. */
  function addTeachingCourse(entry: TeachingDraftEntry) {
    if (!entry.id) return addTeachingEntry(entry.term, entry);
    updateTeachingItem(entry);
    setComponentExpandedIds([entry.id]);
  }

  function deleteTeachingItem(id: string) {
    updateTeachingDraft((draft) => ({
      ...draft,
      items: draft.items.filter((item) => item.id !== id),
    }));
    setComponentExpandedIds((current) => current.filter((entryId) => entryId !== id));
  }

  function duplicateTeachingItem(id: string) {
    const copyId = createComponentEntryId("teaching");
    updateTeachingDraft((draft) => {
      const index = draft.items.findIndex((item) => item.id === id);
      const source = draft.items[index];
      if (!source) return draft;
      const copy = { ...source, id: copyId };
      return {
        ...draft,
        items: [...draft.items.slice(0, index + 1), copy, ...draft.items.slice(index + 1)],
      };
    });
    setComponentExpandedIds([copyId]);
    setComponentSearch("");
  }

  function moveSelectedTeachingItem(id: string, direction: -1 | 1) {
    updateTeachingDraft((draft) => ({
      ...draft,
      items: moveDraftEntry(
        draft.items,
        draft.items.findIndex((item) => item.id === id),
        direction,
      ),
    }));
  }

  function updateWorksDraft(updater: (draft: WorksComponentDraft) => WorksComponentDraft, group = "") {
    setCollectionHistory((current) => current?.present.name === "works"
      ? commitCollectionDraft(current, { name: "works", value: updater(current.present.value) }, group) : current);
  }

  function addWorksEntry(category: WorksDraftEntry["category"] = "recent") {
    const id = createComponentEntryId("works");
    updateWorksDraft((draft) => ({
      ...draft,
      items: [
        {
          id,
          category,
          role: "",
          affiliation: "",
          location: "",
          period: "",
          body: "",
        },
        ...draft.items,
      ],
    }));
    setComponentExpandedIds([id]);
    setComponentSearch("");
  }

  function updateWorksItem(nextItem: WorksDraftEntry) {
    updateWorksDraft((draft) => ({
      ...draft,
      items: draft.items.map((item) =>
        item.id === nextItem.id ? nextItem : item,
      ),
    }), `edit:${nextItem.id}`);
  }

  function moveWorksGroup(category: WorksDraftEntry["category"], target: WorksDraftEntry["category"]) {
    updateWorksDraft((draft) => ({
      ...draft,
      items: draft.items.map((item) => item.category === category ? { ...item, category: target } : item),
    }));
  }

  function deleteWorksItem(id: string) {
    updateWorksDraft((draft) => ({
      ...draft,
      items: draft.items.filter((item) => item.id !== id),
    }));
    setComponentExpandedIds((current) => current.filter((entryId) => entryId !== id));
  }

  function duplicateWorksItem(id: string) {
    const copyId = createComponentEntryId("works");
    updateWorksDraft((draft) => {
      const index = draft.items.findIndex((item) => item.id === id);
      const source = draft.items[index];
      if (!source) return draft;
      const copy = { ...source, id: copyId };
      return {
        ...draft,
        items: [...draft.items.slice(0, index + 1), copy, ...draft.items.slice(index + 1)],
      };
    });
    setComponentExpandedIds([copyId]);
    setComponentSearch("");
  }

  function moveSelectedWorksItem(id: string, direction: -1 | 1) {
    updateWorksDraft((draft) => ({
      ...draft,
      items: moveDraftEntry(
        draft.items,
        draft.items.findIndex((item) => item.id === id),
        direction,
      ),
    }));
  }

  function updatePublicationsDraft(
    updater: (draft: PublicationsComponentDraft) => PublicationsComponentDraft,
    group = "",
  ) {
    setCollectionHistory((current) => current?.present.name === "publications"
      ? commitCollectionDraft(current, { name: "publications", value: updater(current.present.value) }, group) : current);
  }

  function addPublicationEntry(entry: PublicationDraftEntry) {
    updatePublicationsDraft((draft) => ({ ...draft, items: [entry, ...draft.items] }));
    setComponentExpandedIds([entry.id]);
    setComponentSearch("");
  }

  function updatePublicationItem(nextItem: PublicationDraftEntry) {
    updatePublicationsDraft((draft) => ({
      ...draft,
      items: draft.items.map((item) =>
        item.id === nextItem.id ? nextItem : item,
      ),
    }), `edit:${nextItem.id}`);
  }

  function updatePublicationYear(year: string, nextYear: string) {
    updatePublicationsDraft((draft) => ({
      ...draft,
      items: draft.items.map((item) => item.year === year ? { ...item, year: nextYear } : item),
    }));
  }

  function deletePublicationItem(id: string) {
    updatePublicationsDraft((draft) => ({
      ...draft,
      items: draft.items.filter((item) => item.id !== id),
    }));
    setComponentExpandedIds((current) => current.filter((entryId) => entryId !== id));
  }

  function duplicatePublicationItem(id: string) {
    const copyId = createComponentEntryId("publication");
    updatePublicationsDraft((draft) => {
      const index = draft.items.findIndex((item) => item.id === id);
      const source = draft.items[index];
      if (!source) return draft;
      const copy = { ...source, id: copyId };
      return {
        ...draft,
        items: [...draft.items.slice(0, index + 1), copy, ...draft.items.slice(index + 1)],
      };
    });
    setComponentExpandedIds([copyId]);
    setComponentSearch("");
  }

  function moveSelectedPublicationItem(id: string, direction: -1 | 1) {
    updatePublicationsDraft((draft) => ({
      ...draft,
      items: moveDraftEntry(
        draft.items,
        draft.items.findIndex((item) => item.id === id),
        direction,
      ),
    }));
  }

  function reorderSelectedComponentItems(sourceId: string, targetId: string, placement: DropPlacement) {
    if (componentSearch.trim()) return;
    if (selectedComponentName === "news") {
      updateNewsDraft((draft) => ({
        ...draft,
        items: reorderDraftEntries(draft.items, sourceId, targetId, placement),
      }));
    } else if (selectedComponentName === "teaching") {
      updateTeachingDraft((draft) => ({
        ...draft,
        items: reorderDraftEntries(draft.items, sourceId, targetId, placement),
      }));
    } else if (selectedComponentName === "works") {
      updateWorksDraft((draft) => ({
        ...draft,
        items: reorderWorksEntriesAcrossGroups(draft.items, sourceId, targetId, placement),
      }));
    } else if (selectedComponentName === "publications") {
      updatePublicationsDraft((draft) => ({
        ...draft,
        items: reorderDraftEntries(draft.items, sourceId, targetId, placement),
      }));
    }
  }

  return {
    addNewsEntry, addNewsDivider, updateNewsItem, deleteNewsItem,
    duplicateNewsItem, moveSelectedNewsItem,
    addTeachingEntry, addTeachingCourse, updateTeachingTerm, updateTeachingItem, deleteTeachingItem,
    duplicateTeachingItem, moveSelectedTeachingItem,
    addWorksEntry, moveWorksGroup, updateWorksItem, deleteWorksItem,
    duplicateWorksItem, moveSelectedWorksItem,
    addPublicationEntry, updatePublicationYear, updatePublicationItem, deletePublicationItem,
    duplicatePublicationItem, moveSelectedPublicationItem,
    reorderSelectedComponentItems,
  };
}
