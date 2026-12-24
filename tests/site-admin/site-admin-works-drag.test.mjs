import assert from "node:assert/strict";
import test from "node:test";

import { reorderDraftEntries } from "../../app/site-admin/site-admin-structured-collection-model.ts";
import { reorderWorksEntriesAcrossGroups } from "../../app/site-admin/site-admin-works-drag.ts";

function work(id, category) {
  return { id, category };
}

test("Works drag reorders entries and adopts the destination group", () => {
  const items = [
    work("recent-a", "recent"),
    work("recent-b", "recent"),
    work("past-a", "passed"),
    work("past-b", "passed"),
  ];

  const movedToPast = reorderWorksEntriesAcrossGroups(items, "recent-a", "past-a", "before");
  assert.deepEqual(movedToPast.map((item) => item.id), [
    "recent-b",
    "recent-a",
    "past-a",
    "past-b",
  ]);
  assert.equal(movedToPast[1].category, "passed");

  const movedToRecent = reorderWorksEntriesAcrossGroups(
    movedToPast,
    "past-b",
    "recent-b",
    "before",
  );
  assert.equal(movedToRecent[0].id, "past-b");
  assert.equal(movedToRecent[0].category, "recent");

  const last = reorderWorksEntriesAcrossGroups(items, "recent-b", "past-b", "after");
  assert.deepEqual(last.map((item) => item.id), ["recent-a", "past-a", "past-b", "recent-b"]);
  assert.equal(last[3].category, "passed");
  // The last recent role keeps its place in the list, but joins the past ones.
  const joined = reorderWorksEntriesAcrossGroups(items, "recent-b", "past-a", "before");
  assert.deepEqual(joined.map((item) => item.id), items.map((item) => item.id));
  assert.equal(joined[1].category, "passed");
});

test("a dragged entry can go one place down and to the end of the list", () => {
  const items = ["a", "b", "c"].map((id) => ({ id }));
  const drag = (source, target, placement) => reorderDraftEntries(items, source, target, placement).map((item) => item.id).join("");
  assert.equal(drag("a", "b", "after"), "bac");
  assert.equal(drag("a", "c", "after"), "bca");
  assert.equal(drag("c", "a", "before"), "cab");
  assert.equal(drag("c", "b", "before"), "acb");
  assert.equal(drag("a", "b", "before"), "abc");
  assert.equal(drag("a", "a", "after"), "abc");
  assert.equal(drag("a", "gone", "after"), "abc");
});
