// Deleting, restoring and renaming through the real Site Admin routes, against
// the real schema.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { ADMIN, call, client, importFile } from "../helpers/admin-api.mjs";

const announcements = await import("../../app/api/site-admin/announcements/route.ts");
const deletedItems = await import("../../app/api/site-admin/versions/deleted/route.ts");
const pageItem = await import("../../app/api/site-admin/pages/[...slug]/route.ts");
const pageMove = await import("../../app/api/site-admin/pages/move/route.ts");
const postItem = await import("../../app/api/site-admin/posts/[slug]/route.ts");
const postMove = await import("../../app/api/site-admin/posts/move/route.ts");
const versions = await import("../../app/api/site-admin/versions/route.ts");

const listDeleted = async (kind) => (await call(deletedItems.GET, `versions/deleted?kind=${kind}`)).data.items;
const history = async (path, limit = 12) =>
  (await call(versions.GET, `versions?path=${path}&limit=${limit}`)).data.history;

test("a page deleted without an edit is listed and can be restored", async () => {
  const text = "---\ntitle: 奕玲的页面\n---\nNever edited.";
  const version = await importFile("pages/notes/yiling.mdx", text);
  const params = { slug: ["notes", "yiling"] };
  assert.equal((await call(pageItem.DELETE, "pages/notes/yiling", { method: "DELETE", body: { version }, params })).status, 200);
  assert.equal((await call(pageItem.GET, "pages/notes/yiling", { params })).status, 404);

  const [item, ...others] = await listDeleted("pages");
  assert.deepEqual(others, []);
  assert.ok(Date.now() - Date.parse(item.deletedAt) < 60_000);
  assert.deepEqual(item, {
    path: "content/pages/notes/yiling.mdx",
    slug: "notes/yiling",
    title: "奕玲的页面",
    commitSha: version,
    deletedAt: item.deletedAt,
    authorName: ADMIN,
  });
  assert.deepEqual(await listDeleted("posts"), []);

  const restore = { path: item.path, commitSha: item.commitSha, expectedFileSha: "" };
  assert.equal((await call(versions.POST, "versions", { body: restore })).status, 200);
  assert.equal((await call(pageItem.GET, "pages/notes/yiling", { params })).data.source, text);
  assert.deepEqual(await listDeleted("pages"), []);
  // Deleting and restoring did not change the text, so there is one version.
  assert.equal((await history(item.path)).length, 1);

  const again = await call(versions.POST, "versions", { body: restore });
  assert.deepEqual([again.status, again.code], [409, "SOURCE_CONFLICT"]);
});

test("a post without a readable title is listed by its address", async () => {
  const version = await importFile("posts/broken.mdx", "---\ntitle: [unclosed\n---\n");
  const deletion = { method: "DELETE", body: { version }, params: { slug: "broken" } };
  assert.equal((await call(postItem.DELETE, "posts/broken", deletion)).status, 200);
  // Not an address the restore request accepts, so there is nothing to offer.
  await client.execute(`INSERT INTO content_files_history (rel_path, body, sha, size, updated_at)
                        SELECT 'posts/notes.txt', body, sha, size, updated_at FROM content_files_history LIMIT 1`);
  assert.deepEqual((await listDeleted("posts")).map((item) => item.title), ["broken"]);
  await client.execute("DELETE FROM content_files_history");
});

for (const [kind, item, move, slugParam] of [
  ["pages", pageItem, pageMove, (slug) => [slug]],
  ["posts", postItem, postMove, (slug) => slug],
]) {
  test(`renaming keeps the versions of ${kind} and lists nothing as deleted`, async () => {
    const source = (text) => `---\ntitle: Works\ndate: 2026-12-21\n---\n${text}`;
    const original = await importFile(`${kind}/before.mdx`, source("Original."));
    const occupied = await importFile(`${kind}/occupied.mdx`, source("Another document."));
    const saved = await call(item.PATCH, `${kind}/before`, {
      method: "PATCH",
      body: { source: source("Edited."), version: original },
      params: { slug: slugParam("before") },
    });
    assert.equal(saved.status, 200);
    const { version } = saved.data;

    const taken = await call(move.POST, `${kind}/move`, { body: { fromSlug: "before", toSlug: "occupied", version } });
    assert.deepEqual([taken.status, taken.code], [409, "TARGET_EXISTS"]);
    assert.equal((await call(item.GET, `${kind}/occupied`, { params: { slug: slugParam("occupied") } })).data.version, occupied);

    const moved = await call(move.POST, `${kind}/move`, { body: { fromSlug: "before", toSlug: "after", version } });
    assert.equal(moved.status, 200);
    const versionsAfter = await history(`content/${kind}/after.mdx`);
    assert.deepEqual(versionsAfter.map((entry) => entry.commitSha), [version, original]);
    assert.deepEqual(await listDeleted(kind), []);
  });
}

test("versions beyond the first page can be requested", async () => {
  await client.batch(Array.from({ length: 60 }, (_, index) => ({
    sql: `INSERT INTO content_files_history (rel_path, body, sha, size, updated_at)
          VALUES ('components/news.mdx', ?, ?, 1, ?)`,
    args: [`${index}`, createHash("sha1").update(`${index}`).digest("hex"), index],
  })));
  assert.equal((await history("content/components/news.mdx")).length, 12);
  assert.equal((await history("content/components/news.mdx", 62)).length, 60);
});

test("a long edit is listed whole, followed by the version before it", async () => {
  const start = Date.UTC(2026, 10, 26, 14);
  // An hour before the edit, then 600 saves five seconds apart.
  const times = [start - 60 * 60_000, ...Array.from({ length: 600 }, (_, index) => start + index * 5000)];
  const sha = (time) => createHash("sha1").update(`${time}`).digest("hex");
  await client.batch(times.map((time) => ({
    sql: `INSERT INTO content_files_history (rel_path, body, sha, size, updated_at, updated_by)
          VALUES ('components/teaching.mdx', ?, ?, 1, ?, ?)`,
    args: [`${time}`, sha(time), time, ADMIN],
  })));
  const path = "content/components/teaching.mdx";
  const list = async (sessions) => (await call(versions.GET, `versions?path=${path}&sessions=${sessions}`)).data;

  const { sessions: [edit, before, ...others], hasOlder } = await list(12);
  assert.deepEqual([edit.length, before.length, others.length, hasOlder], [600, 1, 0, false]);
  assert.equal(edit[0].commitSha, sha(times.at(-1)));
  assert.equal(edit.at(-1).committedAt, new Date(start).toISOString());
  assert.equal(before[0].commitSha, sha(times[0]));

  const first = await list(1);
  assert.deepEqual([first.sessions.map((saves) => saves.length), first.hasOlder], [[600], true]);
  assert.equal((await list("")).sessions.length, 2);
  assert.equal((await history(path, 5000)).length, 500);
});

test("a deleted announcement comes back with an earlier version of the list", async () => {
  const send = (body) => call(announcements.POST, "announcements", { body });
  const kept = await send({ announcement: { id: "kept", title: "Kept" }, expectedFileSha: "" });
  const both = await send({ announcement: { id: "gone", title: "Gone" }, expectedFileSha: kept.data.sourceVersion.fileSha });
  const deleted = await send({ action: "delete", id: "gone", expectedFileSha: both.data.sourceVersion.fileSha });
  assert.deepEqual(deleted.data.data.items.map((item) => item.id), ["kept"]);

  const path = "content/filesystem/announcements.json";
  const [, before] = await history(path);
  assert.equal(before.commitSha, both.data.sourceVersion.fileSha);
  const expectedFileSha = deleted.data.sourceVersion.fileSha;
  assert.equal((await call(versions.POST, "versions", { body: { path, commitSha: before.commitSha, expectedFileSha } })).status, 200);
  const { data } = await call(announcements.GET, "announcements");
  assert.deepEqual(data.data.items.map((item) => item.title), ["Gone", "Kept"]);
});

test("the list needs a sign-in, a known kind, and content in the database", async (t) => {
  assert.equal((await call(deletedItems.GET, "versions/deleted?kind=pages", { signedIn: false })).status, 401);
  assert.equal((await call(deletedItems.GET, "versions/deleted?kind=components")).status, 400);
  process.env.SITE_ADMIN_STORAGE = "local";
  t.after(() => { process.env.SITE_ADMIN_STORAGE = "db"; });
  const local = await call(deletedItems.GET, "versions/deleted?kind=pages");
  assert.deepEqual([local.status, local.code], [501, "DELETED_ITEMS_UNSUPPORTED"]);
});
