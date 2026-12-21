#!/usr/bin/env node
// Mirror D1 `content_files` rows from one environment to another.
//
// This is an explicit migration/recovery utility, not part of normal code
// promotion. Production-authored content is authoritative for the live site
// and must not be replaced automatically when staging code is promoted.
//
// The target can hold edits the source has never seen, so both sides are
// compared before anything is written. The script lists every file it would
// overwrite or delete, and refuses to discard newer or target-only content
// until the operator confirms that exact list:
//
//   CONFIRM_CONTENT_OVERWRITE=1 CONFIRM_CONTENT_PLAN=<plan id>
//
// Every version it replaces is kept in the target's `content_files_history`.

import { createHash } from "node:crypto";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { loadProjectEnv } from "../_lib/load-project-env.mjs";
import { d1DatabaseIdForEnv } from "../_lib/wrangler-d1.mjs";

const BINDING = "SITE_ADMIN_DB";
const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../..");
const CONTENT_COLUMNS = ["rel_path", "body", "is_binary", "sha", "size", "updated_at", "updated_by"];
// D1 caps bound parameters per query at 100. Seven columns per row means 14
// rows would fit; 10 leaves headroom if the column list ever grows.
const INSERT_CHUNK_ROWS = 10;
const PATH_CHUNK_SIZE = 50;
// A row this large cannot survive the D1 HTTP query body limit. Catching it
// during validation turns a mid-mirror explosion into a refusal to start.
const MAX_ROW_BODY_BYTES = 900_000;

function parseArgs(argv = process.argv.slice(2)) {
  const out = {
    dryRun: false,
    json: false,
    only: [],
    quiet: false,
    sourceEnv: "staging",
    targetEnv: "production",
  };
  for (const arg of argv) {
    if (arg === "--dry-run") out.dryRun = true;
    else if (arg === "--json") out.json = true;
    else if (arg === "--quiet") out.quiet = true;
    else if (arg.startsWith("--source-env=")) out.sourceEnv = arg.slice("--source-env=".length);
    else if (arg.startsWith("--target-env=")) out.targetEnv = arg.slice("--target-env=".length);
    else if (arg.startsWith("--only=")) {
      out.only.push(normalizeContentRel(arg.slice("--only=".length)));
    } else if (arg === "--remote") {
      // Kept for package-script readability. This script always targets remote D1.
    } else {
      console.error(`unknown arg: ${arg}`);
      console.error(
        "usage: node scripts/content/copy-content-db.mjs [--remote] [--source-env=staging] [--target-env=production] [--only=now.json] [--dry-run] [--json] [--quiet]",
      );
      process.exit(2);
    }
  }
  out.sourceEnv = normalizeEnv(out.sourceEnv, "source-env");
  out.targetEnv = normalizeEnv(out.targetEnv, "target-env");
  if (out.sourceEnv === out.targetEnv) {
    console.error("--source-env and --target-env must be different");
    process.exit(2);
  }
  out.only = [...new Set(out.only)].filter(Boolean).sort();
  return out;
}

function readEnv(name) {
  return String(process.env[name] || "").trim();
}

function readConfirmation() {
  return {
    overwrite: readEnv("CONFIRM_CONTENT_OVERWRITE") === "1",
    planId: readEnv("CONFIRM_CONTENT_PLAN"),
  };
}

function accountId() {
  return readEnv("CLOUDFLARE_ACCOUNT_ID") || readEnv("CF_ACCOUNT_ID");
}

function apiToken() {
  return readEnv("CLOUDFLARE_API_TOKEN") || readEnv("CF_API_TOKEN");
}

function databaseIdForEnv(env) {
  // Scans every d1 block for the env and matches on `binding`, so wrangler.toml
  // block order can never route this mirror at the wrong database.
  return d1DatabaseIdForEnv({ root: ROOT, env, binding: BINDING });
}

function normalizeEnv(value, label) {
  const raw = String(value || "").trim();
  if (raw === "staging" || raw === "production") return raw;
  console.error(`invalid --${label}: ${raw || "(empty)"}`);
  process.exit(2);
}

function normalizeContentRel(value) {
  const raw = String(value || "")
    .trim()
    .replace(/^\/+/, "")
    .replace(/^content\//, "");
  const parts = raw.split("/").filter(Boolean);
  if (
    parts.length === 0 ||
    parts.some((part) => part === "." || part === ".." || part.includes("\0"))
  ) {
    throw new Error(`invalid --only path: ${value}`);
  }
  return parts.join("/");
}

async function cfD1Query({ env, sql, params = [] }) {
  const cfAccount = accountId();
  const token = apiToken();
  if (!cfAccount) throw new Error("Missing CLOUDFLARE_ACCOUNT_ID");
  if (!token) throw new Error("Missing CLOUDFLARE_API_TOKEN");
  const databaseId = databaseIdForEnv(env);
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cfAccount)}/d1/database/${encodeURIComponent(databaseId)}/query`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ sql, params }),
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`Cloudflare D1 returned non-JSON: ${text.slice(0, 240)}`);
  }
  if (!response.ok || payload?.success === false) {
    const errors = Array.isArray(payload?.errors)
      ? payload.errors.map((item) => item.message).join("; ")
      : text;
    throw new Error(`Cloudflare D1 query failed (${response.status}): ${errors}`);
  }
  const result = payload?.result;
  if (Array.isArray(result)) {
    const failed = result.find((entry) => entry?.success === false);
    if (failed) throw new Error(`Cloudflare D1 query failed: ${JSON.stringify(failed)}`);
    return result[0]?.results ?? [];
  }
  return result?.results ?? [];
}

export function normalizeRow(row) {
  const relPath = String(row.rel_path || "");
  const bodyHex = String(row.body_hex || "");
  const sha = String(row.sha || "");
  const rawUpdatedAt = row.updated_at;
  const updatedAtNumber = Number(rawUpdatedAt);
  const updatedAtParsed =
    Number.isFinite(updatedAtNumber) ? updatedAtNumber : Date.parse(String(rawUpdatedAt || ""));
  if (!relPath || relPath.includes("\0")) throw new Error(`invalid rel_path: ${relPath}`);
  if (!/^[0-9a-f]*$/i.test(bodyHex)) throw new Error(`invalid body hex for ${relPath}`);
  if (!sha) throw new Error(`missing sha for ${relPath}`);
  return {
    relPath,
    bodyHex: bodyHex.toLowerCase(),
    isBinary: Number(row.is_binary || 0) ? 1 : 0,
    sha,
    size: Number(row.size || 0),
    // Null when unreadable: a made-up time would make this row look newest.
    updatedAt: Number.isFinite(updatedAtParsed) ? updatedAtParsed : null,
    updatedBy: row.updated_by === null || row.updated_by === undefined ? null : String(row.updated_by),
  };
}

// Every reason this mirror could refuse a row, checked across the whole set
// before the first write. The old order — delete the target table, then
// discover a binary row mid-insert — left production content_files empty and
// made every retry fail at exactly the same point.
export function assertMirrorableRows(rows) {
  for (const row of rows) {
    if (row.isBinary) {
      throw new Error(`Refusing to mirror binary content row via text params: ${row.relPath}`);
    }
    if (row.bodyHex.length % 2 !== 0) {
      throw new Error(`Refusing to mirror truncated body hex: ${row.relPath}`);
    }
    const byteLength = row.bodyHex.length / 2;
    if (byteLength > MAX_ROW_BODY_BYTES) {
      throw new Error(
        `Refusing to mirror oversized row (${byteLength}B > ${MAX_ROW_BODY_BYTES}B): ${row.relPath}`,
      );
    }
    // `size` is display metadata, so a legacy row whose size drifted from its
    // body is copied as-is; only a nonsensical value is worth refusing.
    if (!Number.isFinite(row.size) || row.size < 0) {
      throw new Error(`Refusing to mirror row with invalid size: ${row.relPath}`);
    }
  }
  return rows;
}

function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function placeholders(items) {
  return items.map(() => "?").join(", ");
}

// Both sides are read the same way, so a file only counts as different when
// what is stored for it is.
async function readContentRows({ env, only, query }) {
  const rows = await query({
    env,
    sql: `SELECT rel_path,
                 lower(hex(body)) AS body_hex,
                 is_binary,
                 sha,
                 size,
                 updated_at,
                 updated_by
            FROM content_files
            ${only.length ? `WHERE rel_path IN (${placeholders(only)})` : ""}
           ORDER BY rel_path`,
    params: only,
  });
  return rows.map(normalizeRow);
}

function sameContent(left, right) {
  return (
    left.bodyHex === right.bodyHex && left.sha === right.sha && left.isBinary === right.isBinary
  );
}

// Equal or missing save times prove nothing, so they never count as "the
// source is newer".
function newerSide(source, target) {
  if (!(source.updatedAt > 0) || !(target.updatedAt > 0)) return "unclear";
  if (source.updatedAt === target.updatedAt) return "unclear";
  return source.updatedAt > target.updatedAt ? "source" : "target";
}

// The exact set of writes a mirror would make. Files that already match are
// left alone, so nothing changes that the printed list does not name.
export function planMirror({ only = [], sourceEnv, sourceRows, targetEnv, targetRows }) {
  const sourcePaths = new Set(sourceRows.map((row) => row.relPath));
  const targetByPath = new Map(targetRows.map((row) => [row.relPath, row]));
  const create = [];
  const overwrite = [];
  for (const source of sourceRows) {
    const target = targetByPath.get(source.relPath);
    if (!target) create.push(source);
    else if (!sameContent(source, target)) {
      overwrite.push({ newer: newerSide(source, target), source, target });
    }
  }
  const writes = {
    sourceEnv,
    targetEnv,
    only,
    create,
    overwrite,
    // `--only` is a targeted overwrite; it must not touch rows it never read.
    delete: only.length > 0 ? [] : targetRows.filter((row) => !sourcePaths.has(row.relPath)),
  };
  return {
    ...writes,
    // Changes with any edit to a listed file on either side.
    id: createHash("sha256").update(JSON.stringify(writes)).digest("hex").slice(0, 12),
    unchanged: sourceRows.length - create.length - overwrite.length,
  };
}

// Same contract as the production release guard: a flag for the intent, plus
// the id of what was reviewed, so neither a leftover export nor an edit saved
// after the review can approve a different set of files.
export function evaluateMirrorGuard({ confirmation = {}, plan }) {
  const { sourceEnv, targetEnv } = plan;
  const newerOnTarget = plan.overwrite.filter((item) => item.newer === "target").length;
  const unclear = plan.overwrite.filter((item) => item.newer === "unclear").length;
  const risks = [];
  if (newerOnTarget) risks.push(`newer on ${targetEnv} than on ${sourceEnv}: ${newerOnTarget}`);
  if (unclear) risks.push(`different, and save times do not show which is newer: ${unclear}`);
  if (plan.delete.length) risks.push(`only on ${targetEnv}, would be deleted: ${plan.delete.length}`);

  const reasons = [];
  if (risks.length > 0) {
    if (!confirmation.overwrite) reasons.push("CONFIRM_CONTENT_OVERWRITE=1 is required");
    if (!confirmation.planId) {
      reasons.push(`CONFIRM_CONTENT_PLAN=${plan.id} is required`);
    } else if (confirmation.planId !== plan.id) {
      reasons.push(`CONFIRM_CONTENT_PLAN does not match the current plan ${plan.id}`);
    }
  }
  return { ok: reasons.length === 0, risks, reasons };
}

// Copies the target's current rows into its history, exactly as stored. The
// runtime store records each save, but it skips binary rows and tolerates a
// failed history write, and mirrored rows were never recorded, so this can be
// the only copy. A version history already holds is not added twice, which
// also makes a retry harmless.
async function archiveTargetRows({ env, query, relPaths }) {
  const columns = CONTENT_COLUMNS.join(", ");
  for (const group of chunk(relPaths, PATH_CHUNK_SIZE)) {
    try {
      await query({
        env,
        sql: `INSERT INTO content_files_history (${columns})
              SELECT ${columns}
                FROM content_files AS live
               WHERE live.rel_path IN (${placeholders(group)})
                 AND NOT EXISTS (
                       SELECT 1
                         FROM content_files_history AS kept
                        WHERE kept.rel_path = live.rel_path
                          AND kept.updated_at = live.updated_at
                          AND kept.sha = live.sha
                          AND CAST(kept.body AS BLOB) = CAST(live.body AS BLOB)
                     )`,
        params: group,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(
        `Could not keep the current ${env} versions in content_files_history, so content_files was not changed: ${message}`,
      );
    }
  }
}

// Carries out a plan: keep the versions about to go, write the source rows,
// then remove what the source no longer has. D1 rejects bound parameters on
// multi-statement SQL, so these steps cannot share a transaction. In this
// order an interrupted mirror leaves stale-but-complete content rather than an
// empty table, with every replaced version already in history, and a retry
// converges.
export async function mirrorRows({ plan, query }) {
  const env = plan.targetEnv;
  const written = [...plan.create, ...plan.overwrite.map((item) => item.source)];
  const deletedPaths = plan.delete.map((row) => row.relPath);
  const replacedPaths = [...plan.overwrite.map((item) => item.target.relPath), ...deletedPaths];
  assertMirrorableRows(written);

  await archiveTargetRows({ env, query, relPaths: replacedPaths });

  const rowSql = `(${placeholders(CONTENT_COLUMNS)})`;
  for (const group of chunk(written, INSERT_CHUNK_ROWS)) {
    try {
      await query({
        env,
        sql: `INSERT OR REPLACE INTO content_files (${CONTENT_COLUMNS.join(", ")})
              VALUES ${group.map(() => rowSql).join(", ")}`,
        params: group.flatMap((row) => [
          row.relPath,
          Buffer.from(row.bodyHex, "hex").toString("utf8"),
          row.isBinary,
          row.sha,
          row.size,
          row.updatedAt ?? Date.now(),
          row.updatedBy,
        ]),
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      throw new Error(`Failed to mirror ${group.map((row) => row.relPath).join(", ")}: ${message}`);
    }
  }

  for (const group of chunk(deletedPaths, PATH_CHUNK_SIZE)) {
    await query({
      env,
      sql: `DELETE FROM content_files WHERE rel_path IN (${placeholders(group)})`,
      params: group,
    });
  }
  return { archived: replacedPaths.length, copied: written.length, deleted: deletedPaths.length };
}

function summarizeRows(rows) {
  let posts = 0;
  let pages = 0;
  for (const row of rows) {
    if (row.relPath.startsWith("posts/")) posts += 1;
    if (row.relPath.startsWith("pages/")) pages += 1;
  }
  return { rows: rows.length, posts, pages };
}

function formatTime(updatedAt) {
  const date = new Date(updatedAt ?? Number.NaN);
  return updatedAt > 0 && !Number.isNaN(date.getTime()) ? date.toISOString() : null;
}

function describePlan(plan) {
  return {
    id: plan.id,
    create: plan.create.map((row) => row.relPath),
    overwrite: plan.overwrite.map(({ newer, source, target }) => ({
      path: source.relPath,
      newer,
      sourceUpdatedAt: formatTime(source.updatedAt),
      targetUpdatedAt: formatTime(target.updatedAt),
    })),
    delete: plan.delete.map((row) => ({
      path: row.relPath,
      targetUpdatedAt: formatTime(row.updatedAt),
    })),
    unchanged: plan.unchanged,
  };
}

// `!` marks the files that need a confirmation.
function planLines({ mode, plan, sourceEnv, targetEnv }) {
  const verdicts = {
    source: `${sourceEnv} is newer`,
    target: `${targetEnv} is newer`,
    unclear: "cannot tell which is newer",
  };
  const time = (value) => value ?? "unknown time";
  return [
    `[copy-content-db] plan ${plan.id} ${sourceEnv} → ${targetEnv} (${mode}): ${plan.create.length} new, ${plan.overwrite.length} overwritten, ${plan.delete.length} deleted, ${plan.unchanged} unchanged`,
    ...plan.create.map((relPath) => `    create     ${relPath}`),
    ...plan.overwrite.map(
      (item) =>
        `  ${item.newer === "source" ? " " : "!"} overwrite  ${item.path}  ${verdicts[item.newer]} (${sourceEnv} ${time(item.sourceUpdatedAt)}, ${targetEnv} ${time(item.targetUpdatedAt)})`,
    ),
    ...plan.delete.map(
      (item) =>
        `  ! delete     ${item.path}  only on ${targetEnv} (saved ${time(item.targetUpdatedAt)})`,
    ),
  ];
}

function refusalLines({ dryRun, guard, targetEnv }) {
  return [
    `[copy-content-db] ${dryRun ? "a real run would be refused" : "refused, nothing was changed"}: files marked ! hold ${targetEnv} content this mirror would discard`,
    ...[...guard.risks, ...guard.reasons].map((line) => `  - ${line}`),
    "  Check the list, then run the same command again with both variables set.",
  ];
}

function resultLine({ dryRun, mode, source, sourceEnv, targetEnv }, { archived, copied, deleted }) {
  return `[copy-content-db] ${dryRun ? "would copy" : "copied"} ${copied} of ${source.rows} content_files rows ${sourceEnv} → ${targetEnv} (${mode}, posts=${source.posts}, pages=${source.pages}, deleted=${deleted}, kept in history=${archived})`;
}

export async function copyContentDb({
  args,
  confirmation,
  query = cfD1Query,
  stderr = console.error,
  stdout = console.log,
}) {
  const { dryRun, json, only, quiet, sourceEnv, targetEnv } = args;
  const sourceRows = await readContentRows({ env: sourceEnv, only, query });
  if (sourceRows.length === 0) {
    throw new Error(
      only.length
        ? `No matching ${sourceEnv} content_files rows for ${only.join(", ")}`
        : `Refusing to mirror empty ${sourceEnv} content_files`,
    );
  }
  const found = new Set(sourceRows.map((row) => row.relPath));
  const missing = only.filter((relPath) => !found.has(relPath));
  if (missing.length > 0) {
    throw new Error(`Missing ${sourceEnv} content_files rows: ${missing.join(", ")}`);
  }

  // Validate before touching the target, even on a dry run, so `--dry-run`
  // answers "would this promotion succeed?" and not just "what would it copy?".
  assertMirrorableRows(sourceRows);

  const targetRows = await readContentRows({ env: targetEnv, only, query });
  const plan = planMirror({ only, sourceEnv, sourceRows, targetEnv, targetRows });
  const guard = evaluateMirrorGuard({ confirmation, plan });
  const refused = !dryRun && !guard.ok;
  const summary = {
    ok: !refused,
    dryRun,
    mode: only.length ? "selected" : "full",
    only,
    sourceEnv,
    targetEnv,
    copied: 0,
    deleted: 0,
    archived: 0,
    source: summarizeRows(sourceRows),
    plan: describePlan(plan),
    guard,
  };

  // The list has to be out before anything changes. `--json` reserves stdout
  // for the final document, and `--quiet` never hides a refusal.
  if (refused || (!quiet && !(json && dryRun))) {
    const lines = planLines(summary);
    if (dryRun) {
      lines.push(
        resultLine(summary, {
          archived: plan.overwrite.length + plan.delete.length,
          copied: plan.create.length + plan.overwrite.length,
          deleted: plan.delete.length,
        }),
      );
    }
    if (!guard.ok) lines.push(...refusalLines(summary));
    (json || refused ? stderr : stdout)(lines.join("\n"));
  }

  if (!dryRun && !refused) {
    Object.assign(summary, await mirrorRows({ plan, query }));
    if (!json && !quiet) stdout(resultLine(summary, summary));
  }
  if (json) stdout(JSON.stringify(summary, null, 2));
  return summary;
}

async function main() {
  // Read first: `.env` overrides the shell below, and a confirmation stored in
  // a file would approve runs nobody reviewed.
  const confirmation = readConfirmation();
  loadProjectEnv({ cwd: ROOT, override: true });
  const summary = await copyContentDb({ args: parseArgs(), confirmation });
  if (!summary.ok) process.exitCode = 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    console.error(err?.stack || String(err));
    process.exit(1);
  });
}
