// A save used to put only the new text on record, and a delete put nothing on
// record. The text from before the first edit, and any document deleted without
// an edit, could not be recovered in Site Admin.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createClient } from "@libsql/client";
import { DocumentConflictError } from "@jinnkunn/document-repository";

import { createDbDocumentRepository } from "../../lib/server/db-content-store.ts";

const IMPORTED = Date.UTC(2026, 3, 27);
const versionOf = (body) => createHash("sha1").update(body).digest("hex");
const texts = (rows) => rows.map((row) => row.text);

async function setup(t, { history = true } = {}) {
  const client = createClient({ url: ":memory:" });
  t.after(() => client.close());
  const migrations = ["001_content_files.sql", ...(history ? ["002_content_files_history.sql"] : [])];
  for (const name of migrations) {
    await client.executeMultiple(
      await readFile(new URL(`../../migrations/${name}`, import.meta.url), "utf8"),
    );
  }
  let beforeNextChange = null;
  const executor = {
    execute: (statement) => client.execute(statement),
    async batch(statements) {
      const interrupt = beforeNextChange;
      beforeNextChange = null;
      await interrupt?.();
      return client.batch(statements);
    },
  };
  return {
    client,
    repository: createDbDocumentRepository({ executor, getActor: () => "editor" }),
    /** Runs `change` after the store has read the document, but before it writes. */
    interrupt: (change) => { beforeNextChange = change; },
    /** A document from before histories were kept, or one that a script copied in. */
    async importFile(path, body, { binary = 0, savedAt = IMPORTED } = {}) {
      await client.execute({
        sql: `INSERT INTO content_files (rel_path, body, is_binary, sha, size, updated_at, updated_by)
              VALUES (?, ?, ?, ?, ?, ?, 'importer')`,
        args: [path, body, binary, versionOf(body), Buffer.byteLength(body), savedAt],
      });
      return versionOf(body);
    },
    async record(path) {
      const { rows } = await client.execute({
        sql: `SELECT CAST(body AS TEXT) AS text, updated_at, updated_by
                FROM content_files_history WHERE rel_path = ? ORDER BY updated_at, id`,
        args: [path],
      });
      return rows.map((row) => ({ text: row.text, savedAt: Number(row.updated_at), by: row.updated_by }));
    },
  };
}

test("recovery: the text from before the first edit can be read back", async (t) => {
  const { importFile, repository } = await setup(t);
  const original = await importFile("pages/now.mdx", "original");

  const edited = await repository.writeText("pages/now.mdx", "edited", { expectedVersion: original });

  const history = await repository.listHistory("pages/now.mdx");
  assert.deepEqual(history.map((entry) => entry.version), [edited.version, original]);
  assert.equal(history[1].createdAt, new Date(IMPORTED).toISOString(), "it keeps its own time");
  assert.equal(history[1].actor, "importer");
  assert.equal((await repository.readRevision("pages/now.mdx", original)).content, "original");
});

test("recovery: a version that is on record is not stored again", async (t) => {
  const { record, repository } = await setup(t);
  await repository.writeText("posts/a.mdx", "one");
  await repository.writeText("posts/a.mdx", "two");
  await repository.writeText("posts/a.mdx", "three");
  assert.deepEqual(texts(await record("posts/a.mdx")), ["one", "two", "three"]);
});

test("recovery: a document deleted without an edit can be restored", async (t) => {
  const { importFile, record, repository } = await setup(t);
  const text = "---\ntitle: Never edited\n---\nBody";
  const version = await importFile("pages/yiling.mdx", text);
  const before = Date.now();

  await repository.delete("pages/yiling.mdx", { expectedVersion: version });

  const [deleted, ...others] = await repository.listDeleted("pages");
  assert.deepEqual(others, []);
  assert.equal(deleted.path, "pages/yiling.mdx");
  assert.equal(deleted.version, version);
  assert.equal(deleted.actor, "editor");
  assert.equal(deleted.opening, text);
  assert.ok(Date.parse(deleted.deletedAt) >= before);
  // `publish:content:prod:from-staging` decides which side is newer by when a
  // text was first saved, so a deletion must not replace that time.
  assert.equal((await record("pages/yiling.mdx"))[0].savedAt, IMPORTED);

  const revision = await repository.readRevision(deleted.path, deleted.version);
  await repository.writeText(deleted.path, revision.content, { expectedVersion: null });
  assert.equal((await repository.readText("pages/yiling.mdx")).content, text);
  assert.deepEqual(await repository.listDeleted("pages"), []);
});

test("recovery: the list offers the text that was deleted, latest deletion first", async (t) => {
  const { client, importFile, record, repository } = await setup(t);
  // A copy between databases can leave older text in place than the last one on record.
  await repository.writeText("posts/copied.mdx", "newer, replaced by the copy");
  await client.execute("DELETE FROM content_files");
  await importFile("posts/copied.mdx", "older, copied in");
  await repository.writeText("posts/plain.mdx", "plain");
  await repository.writeText("pages/other.mdx", "a page");

  await repository.delete("posts/copied.mdx");
  await client.execute("UPDATE content_files_history SET updated_at = updated_at - 1000");
  await repository.delete("posts/plain.mdx");
  await repository.delete("pages/other.mdx");

  assert.deepEqual(
    (await repository.listDeleted("posts")).map((item) => [item.path, item.opening]),
    [["posts/plain.mdx", "plain"], ["posts/copied.mdx", "older, copied in"]],
  );
  assert.equal((await record("posts/copied.mdx")).length, 3);
});

test("recovery: a delete that cannot keep a copy does not happen", async (t) => {
  const { importFile, repository } = await setup(t, { history: false });
  const version = await importFile("pages/works.mdx", "only copy");

  await assert.rejects(repository.delete("pages/works.mdx", { expectedVersion: version }), /content_files_history/);

  assert.equal((await repository.readText("pages/works.mdx")).content, "only copy");
  await assert.rejects(repository.listDeleted("pages"), /content_files_history/, "an error is not an empty list");
  await repository.writeText("pages/works.mdx", "saving still works", { expectedVersion: version });
  assert.equal((await repository.readText("pages/works.mdx")).content, "saving still works");
});

test("recovery: a change that loses a race puts nothing on record", async (t) => {
  const { client, importFile, interrupt, record, repository } = await setup(t);
  const version = await importFile("pages/bio.mdx", "original");
  const other = "saved by someone else";
  const changes = {
    save: () => repository.writeText("pages/bio.mdx", "rejected", { expectedVersion: version }),
    delete: () => repository.delete("pages/bio.mdx", { expectedVersion: version }),
    move: () => repository.move("pages/bio.mdx", "pages/about.mdx", { expectedVersion: version }),
  };
  for (const [name, change] of Object.entries(changes)) {
    await client.execute({ sql: "UPDATE content_files SET body = 'original', sha = ?", args: [version] });
    interrupt(() => client.execute({ sql: "UPDATE content_files SET body = ?, sha = ?", args: [other, versionOf(other)] }));
    await assert.rejects(change(), DocumentConflictError, name);
    assert.equal((await repository.readText("pages/bio.mdx")).content, other, name);
  }
  assert.deepEqual(await record("pages/bio.mdx"), []);
  assert.deepEqual(await record("pages/about.mdx"), []);
  assert.equal(await repository.readText("pages/about.mdx"), null);
});

test("recovery: a renamed document keeps its versions and is not listed as deleted", async (t) => {
  const { importFile, repository } = await setup(t);
  const original = await importFile("pages/old.mdx", "original");
  const edited = await repository.writeText("pages/old.mdx", "edited", { expectedVersion: original });

  const moved = await repository.move("pages/old.mdx", "pages/new.mdx", { expectedVersion: edited.version });

  assert.deepEqual(moved, { path: "pages/new.mdx", version: edited.version, state: "committed" });
  assert.equal(await repository.readText("pages/old.mdx"), null);
  assert.equal((await repository.readText("pages/new.mdx")).content, "edited");
  assert.deepEqual(
    (await repository.listHistory("pages/new.mdx")).map((entry) => entry.version),
    [edited.version, original],
  );
  assert.deepEqual(await repository.listDeleted("pages"), []);

  // Back and forth does not pile up copies.
  await repository.move("pages/new.mdx", "pages/old.mdx");
  assert.equal((await repository.listHistory("pages/old.mdx")).length, 2);
  assert.deepEqual(await repository.listDeleted("pages"), []);
});

test("recovery: a document renamed before its first edit is not listed either", async (t) => {
  const { importFile, repository } = await setup(t);
  const version = await importFile("posts/draft.mdx", "draft");
  await repository.move("posts/draft.mdx", "posts/final.mdx");
  assert.deepEqual(await repository.listDeleted("posts"), []);

  await repository.delete("posts/final.mdx");
  assert.deepEqual(
    (await repository.listDeleted("posts")).map((item) => [item.path, item.version]),
    [["posts/final.mdx", version]],
  );
});

test("recovery: a new document at a renamed address is listed once it is deleted", async (t) => {
  const { repository } = await setup(t);
  await repository.writeText("pages/a.mdx", "first");
  await repository.move("pages/a.mdx", "pages/b.mdx");
  await repository.writeText("pages/a.mdx", "second", { expectedVersion: null });
  await repository.delete("pages/a.mdx");
  assert.deepEqual(
    (await repository.listDeleted("pages")).map((item) => [item.path, item.opening]),
    [["pages/a.mdx", "second"]],
  );
});

test("recovery: a rename to an address in use changes nothing", async (t) => {
  const { record, repository } = await setup(t);
  await repository.writeText("pages/a.mdx", "a");
  const taken = await repository.writeText("pages/b.mdx", "b");
  await assert.rejects(
    repository.move("pages/a.mdx", "pages/b.mdx"),
    (error) => error instanceof DocumentConflictError && error.actualVersion === taken.version,
  );
  assert.equal((await repository.readText("pages/a.mdx")).content, "a");
  assert.equal((await repository.readText("pages/b.mdx")).content, "b");
  assert.deepEqual(texts(await record("pages/b.mdx")), ["b"]);
});

test("recovery: binary files are not copied into the history", async (t) => {
  const { importFile, record, repository } = await setup(t);
  await importFile("assets/logo.png", "old image", { binary: 1 });
  await repository.writeBinary("assets/logo.png", new Uint8Array([1, 2, 3]));
  await repository.delete("assets/logo.png");
  assert.deepEqual(await record("assets/logo.png"), []);
});

test("recovery: a long document is listed by its opening only", async (t) => {
  const { repository } = await setup(t);
  const text = `---\ntitle: 很长的文章\n---\n${"字".repeat(20_000)}`;
  const saved = await repository.writeText("posts/long.mdx", text);
  await repository.delete("posts/long.mdx");
  const [item] = await repository.listDeleted("posts");
  assert.ok(item.opening.startsWith("---\ntitle: 很长的文章\n---\n"));
  assert.ok(item.opening.length < 5_000);
  assert.equal((await repository.readRevision("posts/long.mdx", saved.version)).content, text);
});
