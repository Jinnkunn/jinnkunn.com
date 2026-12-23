import assert from "node:assert/strict";
import test from "node:test";
import { groupEditingSessions } from "../../lib/site-admin/editing-sessions.ts";

const MINUTE = 60_000;
/** Versions as the store lists them: newest first. */
const versions = (...saves) => saves.map(([ago, authorName = "owner"]) => ({
  committedAt: ago === null ? null : new Date(Date.UTC(2026, 10, 26, 12) - ago * MINUTE).toISOString(),
  authorName,
}));
const sizes = (list) => groupEditingSessions(list).map((session) => session.length);

test("saves with pauses of up to 30 minutes are one edit, however long it lasts", () => {
  assert.deepEqual(sizes(versions([0], [0.25], [30.25], [60.25], [90.25])), [5]);
  assert.deepEqual(sizes(versions([0], [30.01], [31])), [1, 2]);
  assert.deepEqual(sizes([]), []);
});

test("another author's save starts a new edit", () => {
  assert.deepEqual(sizes(versions([0], [1], [2, "guest"], [3], [4])), [2, 1, 2]);
  assert.deepEqual(sizes(versions([0, ""], [1, ""])), [2]);
});

test("a save without a usable time stands alone", () => {
  assert.deepEqual(sizes(versions([0], [null], [null], [1])), [1, 1, 1, 1]);
  assert.deepEqual(sizes([{ committedAt: "not a date", authorName: "" }, { committedAt: "not a date", authorName: "" }]), [1, 1]);
});

test("grouping keeps every version, in its order", () => {
  const list = versions([0], [1], [50], [51, "guest"], [200], [null]);
  assert.deepEqual(groupEditingSessions(list).flat(), list);
});
