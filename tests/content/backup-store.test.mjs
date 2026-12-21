// Retention deletes folders, so these cases are mostly about what must survive it.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import {
  backupId,
  checksum,
  createPartial,
  KEEP_BACKUPS,
  listBackups,
  openRoot,
  readBackupReport,
  recordAttempt,
  removeLeftovers,
  removeOldBackups,
} from "../../scripts/_lib/backup-store.mjs";

const week = (number) => new Date(Date.UTC(2026, 0, 4, 4, 30) + number * 7 * 24 * 60 * 60 * 1000);
const name = (number) => backupId(week(number));
const range = (from, to) => Array.from({ length: to - from }, (_, index) => name(from + index));

async function addBackup(root, number) {
  const partial = await createPartial(root, name(number));
  const body = `page ${number}`;
  await mkdir(path.join(partial.dir, "content"));
  await writeFile(path.join(partial.dir, "content/home.json"), body);
  await partial.finish({
    startedAt: week(number).toISOString(),
    seconds: 9,
    files: [{ path: "content/home.json", bytes: body.length, sha256: checksum(body) }],
  });
}

async function setup(t, backups) {
  const folder = await realpath(await mkdtemp(path.join(tmpdir(), "backup-store-")));
  t.after(() => rm(folder, { force: true, recursive: true }));
  const root = await openRoot(path.join(folder, "backups"));
  for (let number = 0; number < backups; number += 1) await addBackup(root, number);
  return { folder, names: async () => (await readdir(root)).sort(), root };
}

/** Rewrites a manifest together with its checksum, as a person or another tool might. */
async function editManifest(dir, change) {
  const manifest = JSON.parse(await readFile(path.join(dir, "manifest.json"), "utf8"));
  const text = JSON.stringify({ ...manifest, ...change });
  await writeFile(path.join(dir, "manifest.json"), text);
  await writeFile(path.join(dir, "manifest.json.sha256"), checksum(text));
}

test("keeps the newest 12 backups", async (t) => {
  assert.equal(KEEP_BACKUPS, 12);
  const { names, root } = await setup(t, 15);
  const result = await removeOldBackups(root);
  assert.deepEqual(result, { kept: 12, removed: [name(2), name(1), name(0)], skipped: [] });
  assert.deepEqual(await names(), range(3, 15));
  assert.deepEqual((await removeOldBackups(root)).removed, []);
});

test("never deletes a folder that is not provably its own", async (t) => {
  const { folder, names, root } = await setup(t, 18);
  const at = (number) => path.join(root, name(number));

  await rm(path.join(at(0), "manifest.json"));
  await writeFile(path.join(at(1), "manifest.json"), "{}");
  await editManifest(at(2), { id: name(3) });
  await editManifest(at(3), { format: "another tool" });
  await editManifest(at(4), { files: [{ path: "../../letter.txt", bytes: 4, sha256: checksum("Dear") }] });
  // Somebody added a note to this one.
  await writeFile(path.join(at(5), "content/note.txt"), "keep this");
  const elsewhere = path.join(folder, "elsewhere");
  await rename(at(6), elsewhere);
  await symlink(elsewhere, at(6));
  await rename(at(7), path.join(root, "before the redesign"));
  await writeFile(path.join(folder, "letter.txt"), "Dear");

  const { kept, removed, skipped } = await removeOldBackups(root, 5);
  assert.deepEqual(removed, range(8, 13).reverse());
  assert.equal(kept, 6);
  assert.deepEqual(skipped.map((line) => line.slice(0, name(0).length)).sort(), range(0, 7));
  assert.deepEqual(await names(), [...range(0, 7), ...range(13, 18), "before the redesign"].sort());
  assert.equal(await readFile(path.join(at(5), "content/note.txt"), "utf8"), "keep this");
  assert.equal(await readFile(path.join(elsewhere, "content/home.json"), "utf8"), "page 6");
  assert.equal(await readFile(path.join(folder, "letter.txt"), "utf8"), "Dear");
});

test("finishes a deletion that was interrupted", async (t) => {
  const { names, root } = await setup(t, 3);
  await rm(path.join(root, name(0), "content"), { recursive: true });
  assert.deepEqual((await removeOldBackups(root, 2)).removed, [name(0)]);
  assert.deepEqual(await names(), range(1, 3));
});

test("clears its own unfinished backups and nobody else's", async (t) => {
  const { names, root } = await setup(t, 1);
  const own = await createPartial(root, name(1));
  await writeFile(path.join(own.dir, "database.sql"), "half");
  const foreign = path.join(root, `.partial-${name(2)}`);
  await mkdir(foreign);
  await writeFile(path.join(foreign, "thesis.txt"), "chapter one");
  assert.equal(await removeLeftovers(root), 1);
  assert.deepEqual(await names(), [`.partial-${name(2)}`, name(0)]);
});

test("does not accept a backup that changed before it was finished", async (t) => {
  const { names, root } = await setup(t, 0);
  const partial = await createPartial(root, name(0));
  await writeFile(path.join(partial.dir, "home.json"), "damaged on disk");
  const files = [{ path: "home.json", bytes: 4, sha256: checksum("page") }];
  await assert.rejects(partial.finish({ files }), /The new backup is damaged: home\.json has changed/);
  assert.deepEqual(await names(), [`.partial-${name(0)}`]);
  assert.deepEqual(await listBackups(root), { backups: [], unreadable: [] });
});

test("reports what is on disk, not what was once written", async (t) => {
  const { root } = await setup(t, 2);
  await recordAttempt(root, { at: week(1) });
  const report = {
    backups: 2,
    damaged: 0,
    failedStage: null,
    lastAttemptAt: week(1).toISOString(),
    lastBackup: { at: week(1).toISOString(), bytes: 6, files: 1, seconds: 9 },
  };
  assert.deepEqual(await readBackupReport(root), report);

  await rm(path.join(root, name(1)), { recursive: true });
  await writeFile(path.join(root, name(0), "manifest.json"), "{}");
  await recordAttempt(root, { at: week(2), failedStage: "media" });
  assert.deepEqual(await readBackupReport(root), {
    backups: 0,
    damaged: 1,
    failedStage: "media",
    lastAttemptAt: week(2).toISOString(),
    lastBackup: null,
  });

  // For example an external disk that is not plugged in.
  assert.deepEqual(await readBackupReport(path.join(root, "missing")), {
    backups: 0,
    damaged: 0,
    failedStage: "backup folder",
    lastAttemptAt: null,
    lastBackup: null,
  });
});
