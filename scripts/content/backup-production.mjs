#!/usr/bin/env node
// Copies what production holds to a private folder: the saved content with its
// history, the calendar, the pages it publishes, and every file in the media
// bucket. It only reads from production.
//
//   node scripts/content/backup-production.mjs --dir=<folder>
//
//   --dir       where the backups go; SITE_BACKUP_DIR by default. Protected pages
//               and password data end up there, so it must not be in a git checkout.
//   --if-due    make no new backup while the newest intact one is less than a week
//               old. The LaunchAgent asks every day, so a failed week is retried
//               the next morning.
//   --env-file  settings to read before the checkout's own `.env`
//   --repo      another checkout whose `.env` holds the credentials
//
// A run that fails leaves the earlier backups alone and no new folder. It logs
// counts, sizes and file names, never content. `npm run backup:prod:drill` proves
// that a backup can be restored; see docs/runbooks/production-backup.md.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { issueSiteAdminAppToken } from "../../lib/server/site-admin-app-token.ts";
import { versionedOverlay } from "../../lib/shared/static-release.ts";
import {
  compareTables,
  createD1Select,
  currentSiteRows,
  exportDatabase,
  readDatabase,
  rebuildDatabase,
  selectFrom,
} from "../_lib/backup-database.mjs";
import { assignPaths, copyBucket, listBucket } from "../_lib/backup-media.mjs";
import {
  backupId,
  checksum,
  createPartial,
  LOCK_FILE,
  newestIntactBackup,
  openRoot,
  recordAttempt,
  removeLeftovers,
  removeOldBackups,
} from "../_lib/backup-store.mjs";
import { parseArgs } from "../_lib/cli.mjs";
import { readActiveDeployment } from "../_lib/cloudflare-api.mjs";
import { loadProjectEnv } from "../_lib/load-project-env.mjs";
import { d1DatabaseIdForEnv } from "../_lib/wrangler-d1.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SITE_ORIGIN = "https://jinkunchen.com";
const MEDIA_ORIGIN = "https://cdn.jinkunchen.com";
const BUCKET = "jinnkunn";
const DAY_MS = 24 * 60 * 60 * 1000;
// Half a day less than a week, so that the daily check keeps to the same weekday.
const DUE_AFTER_MS = 6.5 * DAY_MS;

const log = (message) => console.log(`[backup-production] ${message}`);
const warn = (message) => console.warn(`[backup-production] warning: ${message}`);
const count = (number, noun) => `${number.toLocaleString("en-US")} ${noun}${number === 1 ? "" : "s"}`;
const megabytes = (bytes) => `${(bytes / 1e6).toFixed(1)} MB`;
const sizeOf = (files) => files.reduce((total, file) => total + file.bytes, 0);

const readEnv = (name) => String(process.env[name] ?? "").trim();

function requiredEnv(name) {
  const value = readEnv(name);
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

/** The system drops this lock when the process ends, however it ends. */
function lock(root) {
  const db = new DatabaseSync(path.join(root, LOCK_FILE));
  try {
    db.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    db.close();
    throw /locked/.test(error.message) ? new Error("Another backup is still running") : error;
  }
  return db;
}

/** A token for the Site Admin API that lasts five minutes, signed as the server signs the desktop app's. */
function adminToken() {
  const [login] = `${readEnv("SITE_ADMIN_EMAILS")},${readEnv("SITE_ADMIN_GITHUB_USERS")}`.split(/[\s,]+/).filter(Boolean);
  if (!login) return "";
  try {
    return issueSiteAdminAppToken(login, { environment: "production", ttlSeconds: 300 }).token;
  } catch {
    return "";
  }
}

/** Finds the Worker version production runs and the publication it serves. */
async function readSite(select, cloudflare) {
  const worker = await readActiveDeployment({
    ...cloudflare,
    workerName: readEnv("CLOUDFLARE_WORKER_NAME_PRODUCTION") || "jinnkunn-site",
  });
  if (!worker) throw new Error("Production has no active Worker version");
  if (!versionedOverlay(worker.versionMessage)) return {};
  const [active] = await select(
    "SELECT snapshot_id AS id FROM static_shell_overlay_active WHERE worker_version_id = ?",
    [worker.versionId],
  );
  if (!active) throw new Error("The active Worker version has no publication");
  return { snapshotId: active.id, workerVersionId: worker.versionId };
}

async function writeEntry(dir, relative, bytes, details = {}) {
  const target = path.join(dir, relative);
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, bytes);
  return { path: relative, bytes: Buffer.byteLength(bytes), sha256: checksum(bytes), ...details };
}

async function backUp({ previous, root, setStage, startedAt }) {
  setStage("database");
  const cloudflare = { accountId: requiredEnv("CLOUDFLARE_ACCOUNT_ID"), apiToken: requiredEnv("CLOUDFLARE_API_TOKEN") };
  const databaseId = d1DatabaseIdForEnv({ root: ROOT, env: "production" });
  const select = createD1Select({ ...cloudflare, databaseId });
  const id = backupId(startedAt);
  const partial = await createPartial(root, id);
  try {
    let site;
    const { files: saved, sql, tables } = await exportDatabase({
      resolveRows: async () => currentSiteRows((site = await readSite(select, cloudflare))),
      select,
    });
    if (saved.length === 0) throw new Error("Production returned no saved content");
    const rows = Object.values(tables).reduce((total, table) => total + table.rows, 0);
    log(`database: ${count(rows, "row")} from ${count(Object.keys(tables).length, "table")}, ${count(saved.length, "content file")}`);
    for (const [name, { bodiesMatchingStoredSha, rows: stored }] of Object.entries(tables)) {
      if (bodiesMatchingStoredSha < stored) {
        warn(`${count(stored - bodiesMatchingStoredSha, "row")} of ${name} did not match its own checksum in production`);
      }
    }
    const files = [await writeEntry(partial.dir, "database.sql", sql)];
    const paths = assignPaths(saved.map(({ relPath }) => relPath));
    for (const [index, { bytes, relPath }] of saved.entries()) {
      files.push(await writeEntry(partial.dir, `content/${paths[index]}`, bytes, { relPath }));
    }

    setStage("media");
    const bucket = await listBucket({
      cloudflare: { ...cloudflare, bucket: BUCKET },
      siteAdmin: { origin: SITE_ORIGIN, token: adminToken() },
    });
    const media = await copyBucket({ dir: partial.dir, files: bucket.files, origin: MEDIA_ORIGIN, previous });
    const downloaded = media.entries.length - media.reused;
    log(`media: ${count(media.entries.length, "file")}, ${downloaded} downloaded, ${media.reused} unchanged (list from ${bucket.source})`);
    files.push(...media.entries);

    setStage("check");
    const db = rebuildDatabase(await readFile(path.join(partial.dir, "database.sql"), "utf8"));
    try {
      const [problem] = compareTables(tables, (await readDatabase(selectFrom(db))).tables);
      if (problem) throw new Error(`The SQL file does not rebuild the same database: ${problem}`);
    } finally {
      db.close();
    }
    const seconds = Math.round((Date.now() - startedAt) / 1000);
    await partial.finish({
      startedAt: startedAt.toISOString(),
      seconds,
      database: { id: databaseId, ...site, tables },
      media: { bucket: BUCKET, listedBy: bucket.source, emptyFolders: media.folders },
      files,
    });
    log(`saved ${id}: ${count(files.length, "file")}, ${megabytes(sizeOf(files))}, ${seconds} s`);
  } catch (error) {
    await partial.discard();
    throw error;
  }
}

async function main() {
  process.umask(0o077);
  const args = parseArgs(process.argv.slice(2));
  const unknown = Object.keys(args).find((name) => !["dir", "env-file", "if-due", "repo"].includes(name));
  if (unknown) throw new Error(`Unknown option --${unknown}`);
  if (args["env-file"]) loadProjectEnv({ files: [args["env-file"]] });
  for (const checkout of [ROOT, args.repo].filter(Boolean)) loadProjectEnv({ cwd: checkout });

  const startedAt = new Date();
  const root = await openRoot(args.dir || requiredEnv("SITE_BACKUP_DIR"));
  const held = lock(root);
  let stage = "clean-up";
  try {
    const leftovers = await removeLeftovers(root);
    if (leftovers > 0) log(`removed ${count(leftovers, "unfinished backup")}`);
    const previous = await newestIntactBackup(root);
    if (args["if-due"] && previous && startedAt - new Date(previous.manifest.startedAt) < DUE_AFTER_MS) {
      log(`no new backup needed: ${previous.id} is less than a week old`);
    } else {
      await backUp({ previous, root, setStage: (next) => (stage = next), startedAt });
      stage = "clean-up";
    }
    const { kept, removed, skipped } = await removeOldBackups(root);
    for (const problem of skipped) warn(`left alone: ${problem}`);
    log(`keeping ${count(kept, "backup")}, removed ${removed.length}`);
    await recordAttempt(root, { at: startedAt });
  } catch (error) {
    // The first error is the one to report, for example a full disk.
    await recordAttempt(root, { at: startedAt, failedStage: stage }).catch(() => {});
    throw error;
  } finally {
    held.close();
  }
}

main().catch((error) => {
  console.error(`[backup-production] failed: ${error.message}`);
  process.exitCode = 1;
});
