#!/usr/bin/env node
// Proves that a backup from backup-production.mjs can be restored. It builds a
// local SQLite database from the backup's SQL file and compares every table,
// content file and image with the manifest. Nothing online is read or changed.
//
//   node scripts/content/restore-drill.mjs --dir=<folder>
//
//   --dir     the folder that holds the backups; SITE_BACKUP_DIR by default
//   --backup  the backup to try; the newest by default
//   --keep    build the database in this new file and keep it, to look something up

import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { compareTables, readDatabase, rebuildDatabase, selectFrom } from "../_lib/backup-database.mjs";
import { matchesBucket } from "../_lib/backup-media.mjs";
import { checkFiles, checksum, listBackups } from "../_lib/backup-store.mjs";
import { parseArgs } from "../_lib/cli.mjs";
import { assertUntrackedTarget } from "../_lib/content-git-export.mjs";
import { loadProjectEnv } from "../_lib/load-project-env.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const log = (message) => console.log(`[restore-drill] ${message}`);

async function chooseBackup(root, wanted) {
  const { backups, unreadable } = await listBackups(root);
  const newestFirst = [...backups, ...unreadable].sort((a, b) => (a.id < b.id ? 1 : -1));
  const chosen = wanted ? newestFirst.find(({ id }) => id === wanted) : newestFirst[0];
  if (!chosen) throw new Error(`${root} holds no ${wanted || "backup"}`);
  // A damaged newest backup is a result of the drill, not a reason to try an older one.
  if (chosen.reason) throw new Error(`${chosen.id} is damaged: ${chosen.reason}`);
  return chosen;
}

/** The saved content is stored twice, as rows and as plain files. Both must agree. */
function compareContent(saved, manifest) {
  const copies = new Map(manifest.files.filter(({ relPath }) => relPath).map((file) => [file.relPath, file.sha256]));
  const problems = [];
  for (const { bytes, relPath } of saved) {
    if (copies.get(relPath) !== checksum(bytes)) problems.push(`the copy of ${relPath} differs from the database`);
    copies.delete(relPath);
  }
  for (const relPath of copies.keys()) problems.push(`${relPath} is not in the database`);
  return problems;
}

async function drill({ dir, id, manifest }, databaseFile) {
  const problems = await checkFiles(dir, manifest);
  if (problems.length > 0) return problems;
  log(`${id}: all ${manifest.files.length} files match the manifest`);

  const db = rebuildDatabase(await readFile(path.join(dir, "database.sql"), "utf8"), databaseFile);
  let restored;
  try {
    restored = await readDatabase(selectFrom(db));
  } finally {
    db.close();
  }
  const { tables } = manifest.database;
  problems.push(...compareTables(tables, restored.tables), ...compareContent(restored.files, manifest));
  for (const [name, { rows, sha256 }] of Object.entries(tables)) {
    const got = restored.tables[name];
    log(`  ${name.padEnd(32)} ${String(got?.rows ?? 0).padStart(5)} of ${String(rows).padStart(5)} rows, checksum ${got?.sha256 === sha256 ? "matches" : "DIFFERS"}`);
  }
  log(`content: ${restored.files.length} saved files compared with their rows`);

  const images = manifest.files.filter(({ key }) => key);
  for (const { bytes: size, etag, key, path: relative } of images) {
    if (!matchesBucket(await readFile(path.join(dir, relative)), { etag, size })) problems.push(`${key} differs from the bucket's own checksum`);
  }
  log(`images: ${images.length} files compared with the bucket's own checksums`);
  return problems;
}

async function main() {
  process.umask(0o077);
  const args = parseArgs(process.argv.slice(2));
  const unknown = Object.keys(args).find((name) => !["backup", "dir", "keep"].includes(name));
  if (unknown) throw new Error(`Unknown option --${unknown}`);
  loadProjectEnv({ cwd: ROOT });
  const root = args.dir || process.env.SITE_BACKUP_DIR;
  if (!root) throw new Error("Pass --dir=<folder> or set SITE_BACKUP_DIR");
  if (args.keep) {
    assertUntrackedTarget(args.keep);
    if (existsSync(args.keep)) throw new Error(`${args.keep} already exists`);
  }

  const startedAt = Date.now();
  const chosen = await chooseBackup(root, args.backup);
  const workspace = await mkdtemp(path.join(tmpdir(), "restore-drill-"));
  try {
    const problems = await drill(chosen, args.keep || path.join(workspace, "restored.sqlite"));
    for (const problem of problems) console.error(`[restore-drill] ${problem}`);
    if (problems.length > 0) throw new Error(`${chosen.id} cannot be trusted: ${problems.length} problem(s)`);
    log(`passed in ${((Date.now() - startedAt) / 1000).toFixed(1)} s${args.keep ? `, database kept at ${args.keep}` : ""}`);
  } finally {
    await rm(workspace, { force: true, recursive: true });
  }
}

main().catch((error) => {
  console.error(`[restore-drill] failed: ${error.message}`);
  process.exitCode = 1;
});
