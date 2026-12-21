// The folder that holds the backups: names, manifests, checks, clean-up, status.
//
//   <root>/status.json                     how the last run went
//   <root>/production-20261221T043000Z/    one finished backup
//       manifest.json, manifest.json.sha256
//       database.sql  content/…  images/…
//
// A backup is built under a hidden name and renamed when every check passed, so
// a folder with a final name is always complete.
//
// The release agent imports this file to report on the backups, so it must load
// without npm packages and on any Node that runs the agent.

import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, readdir, readFile, realpath, rename, rm, rmdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { assertOutsideGit } from "./content-git-export.mjs";

export const KEEP_BACKUPS = 12;
export const LOCK_FILE = ".backup.lock";

const FORMAT = "jinkunchen.com production backup";
const VERSION = 1;
const NAME = /^production-\d{8}T\d{6}Z$/;
const PARTIAL_NAME = /^\.partial-(production-\d{8}T\d{6}Z)$/;
const PARTIAL_MARKER = "backup-in-progress.json";
const STATUS_FILE = "status.json";
const MANIFEST_FILES = ["manifest.json", "manifest.json.sha256"];
// Finder leaves this behind in every folder someone opens.
const IGNORED_FILE = ".DS_Store";

export const checksum = (bytes) => createHash("sha256").update(bytes).digest("hex");

export const backupId = (date) => `production-${date.toISOString().replace(/\.\d+|[-:]/g, "")}`;

/** Creates or checks the folder that holds the backups and returns its real path. */
export async function openRoot(dir) {
  // Settings files do not expand `~`, and a relative path would depend on who runs this.
  if (!path.isAbsolute(dir)) throw new Error(`The backup folder must be an absolute path, not ${dir}`);
  assertOutsideGit(dir);
  await mkdir(dir, { mode: 0o700, recursive: true });
  const root = await realpath(dir);
  assertOutsideGit(root);
  const names = (await readdir(root)).filter((name) => name !== IGNORED_FILE);
  if (names.length > 0 && !names.some((name) => name === LOCK_FILE || NAME.test(name))) {
    throw new Error(`${root} already holds other files. Give the backups a folder of their own`);
  }
  await chmod(root, 0o700);
  if ((await lstat(root)).mode & 0o077) {
    throw new Error(`${root} stays readable by other users, for example on a disk without permissions`);
  }
  return root;
}

async function listFiles(dir, prefix = "") {
  const files = [];
  for (const entry of await readdir(path.join(dir, prefix), { withFileTypes: true })) {
    if (entry.name === IGNORED_FILE) continue;
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    // A link counts as a file, so whatever it points to is never followed.
    if (entry.isDirectory()) files.push(...(await listFiles(dir, relative)));
    else files.push(relative);
  }
  return files;
}

const staysInside = (name) =>
  typeof name === "string" && !name.split("/").some((part) => ["", ".", ".."].includes(part));

/** Reads a manifest and proves it is undamaged and describes this very folder. */
export async function readManifest(dir, id = path.basename(dir)) {
  const bytes = await readFile(path.join(dir, "manifest.json"));
  const recorded = (await readFile(path.join(dir, "manifest.json.sha256"), "utf8")).split(/\s/)[0];
  if (checksum(bytes) !== recorded) throw new Error("manifest.json does not match its checksum");
  const manifest = JSON.parse(bytes.toString());
  if (manifest.format !== FORMAT || manifest.version !== VERSION || manifest.id !== id) {
    throw new Error("manifest.json describes a different backup");
  }
  if (!manifest.files.every((file) => staysInside(file.path))) {
    throw new Error("manifest.json names files outside its folder");
  }
  return manifest;
}

/**
 * Finished backups, newest first. A folder counts only if its name and its
 * manifest both say so; `unreadable` has the ones whose manifest does not.
 */
export async function listBackups(root) {
  const backups = [];
  const unreadable = [];
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!NAME.test(entry.name)) continue;
    const dir = path.join(root, entry.name);
    try {
      if (!entry.isDirectory()) throw new Error("it is not a folder");
      backups.push({ dir, id: entry.name, manifest: await readManifest(dir) });
    } catch (error) {
      unreadable.push({ id: entry.name, reason: error.code === "ENOENT" ? "its manifest is missing" : error.message });
    }
  }
  const newestFirst = (a, b) => (a.id < b.id ? 1 : -1);
  return { backups: backups.sort(newestFirst), unreadable: unreadable.sort(newestFirst) };
}

/** Compares every file with the manifest. Returns what is wrong; [] when intact. */
export async function checkFiles(dir, manifest) {
  const problems = [];
  const present = new Set((await listFiles(dir)).filter((name) => !MANIFEST_FILES.includes(name)));
  for (const file of manifest.files) {
    if (!present.delete(file.path)) {
      problems.push(`${file.path} is missing`);
      continue;
    }
    const target = path.join(dir, file.path);
    if (!(await lstat(target)).isFile()) {
      problems.push(`${file.path} is not a regular file`);
      continue;
    }
    const bytes = await readFile(target);
    if (bytes.length !== file.bytes || checksum(bytes) !== file.sha256) problems.push(`${file.path} has changed`);
  }
  for (const name of present) problems.push(`${name} is not in the manifest`);
  return problems;
}

/** The newest backup whose files all still match, or null. */
export async function newestIntactBackup(root) {
  for (const backup of (await listBackups(root)).backups) {
    if ((await checkFiles(backup.dir, backup.manifest)).length === 0) return backup;
  }
  return null;
}

/**
 * Starts a backup under a hidden name. `finish` adds the manifest, checks every
 * file on disk against it and only then gives the folder its final name.
 */
export async function createPartial(root, id) {
  const dir = path.join(root, `.partial-${id}`);
  await mkdir(dir);
  await writeFile(path.join(dir, PARTIAL_MARKER), JSON.stringify({ format: FORMAT, id }));
  return {
    dir,
    discard: () => rm(dir, { force: true, recursive: true }),
    finish: async (details) => {
      const text = `${JSON.stringify({ format: FORMAT, version: VERSION, id, ...details }, null, 2)}\n`;
      await writeFile(path.join(dir, "manifest.json"), text, { flag: "wx" });
      await writeFile(path.join(dir, "manifest.json.sha256"), `${checksum(text)}  manifest.json\n`, { flag: "wx" });
      await rm(path.join(dir, PARTIAL_MARKER));
      const [problem] = await checkFiles(dir, await readManifest(dir, id));
      if (problem) throw new Error(`The new backup is damaged: ${problem}`);
      await rename(dir, path.join(root, id));
    },
  };
}

/** Removes what a killed run left behind. Call it with the lock held. */
export async function removeLeftovers(root) {
  let removed = 0;
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const [, id] = PARTIAL_NAME.exec(entry.name) ?? [];
    if (!id || !entry.isDirectory()) continue;
    const dir = path.join(root, entry.name);
    // The marker says whose folder it is until the manifest is complete.
    const own = await readFile(path.join(dir, PARTIAL_MARKER), "utf8")
      .then(JSON.parse, () => readManifest(dir, id))
      .catch(() => null);
    if (own?.format === FORMAT && own.id === id) await rm(dir, { force: true, recursive: true });
    // Without either, only an empty folder is safe to remove.
    else if (!(await rmdir(dir).then(() => true, () => false))) continue;
    removed += 1;
  }
  return removed;
}

/**
 * Deletes the backups beyond the newest `keep`. Only folders whose name and
 * manifest match are candidates, and one that holds anything the manifest does
 * not list stays.
 */
export async function removeOldBackups(root, keep = KEEP_BACKUPS) {
  const { backups, unreadable } = await listBackups(root);
  const removed = [];
  const skipped = unreadable.map(({ id, reason }) => `${id}: ${reason}`);
  for (const { dir, id, manifest } of backups.slice(keep)) {
    const listed = new Set([...MANIFEST_FILES, ...manifest.files.map((file) => file.path)]);
    if ((await listFiles(dir)).some((name) => !listed.has(name))) {
      skipped.push(`${id}: it holds files this tool did not write`);
      continue;
    }
    // The manifest goes last: if this is interrupted, the next run can still
    // tell whose folder it is and finish the job.
    for (const name of await readdir(dir)) {
      if (!MANIFEST_FILES.includes(name)) await rm(path.join(dir, name), { force: true, recursive: true });
    }
    await rm(dir, { force: true, recursive: true });
    removed.push(id);
  }
  return { kept: backups.length - removed.length, removed, skipped };
}

export async function recordAttempt(root, { at, failedStage = null }) {
  const temporary = path.join(root, `${STATUS_FILE}.new`);
  await writeFile(temporary, `${JSON.stringify({ lastAttemptAt: at.toISOString(), failedStage }, null, 2)}\n`);
  await rename(temporary, path.join(root, STATUS_FILE));
}

/**
 * What others may know about the backups: times, sizes and the name of the step
 * that failed. The newest backup is read from the folders, not from a note about
 * them, so a backup that has disappeared is not reported as present.
 * @returns {Promise<import("../../lib/shared/backup-health.ts").BackupReport>}
 */
export async function readBackupReport(root) {
  const attempt = await readFile(path.join(root, STATUS_FILE), "utf8").then(JSON.parse).catch(() => ({}));
  const report = {
    backups: 0,
    damaged: 0,
    failedStage: attempt.failedStage ?? null,
    lastAttemptAt: attempt.lastAttemptAt ?? null,
    lastBackup: null,
  };
  let found;
  try {
    found = await listBackups(root);
  } catch {
    return { ...report, failedStage: "backup folder" };
  }
  const [newest] = found.backups;
  if (newest) {
    const { files, seconds, startedAt } = newest.manifest;
    report.lastBackup = {
      at: startedAt,
      bytes: files.reduce((total, file) => total + file.bytes, 0),
      files: files.length,
      seconds,
    };
  }
  return { ...report, backups: found.backups.length, damaged: found.unreadable.length };
}
