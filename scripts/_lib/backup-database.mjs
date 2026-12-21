// Reads production's D1 for a backup and writes one SQL file that rebuilds it.
//
// Everything reads through a `select(sql, params)` function. The remote one
// sends single SELECT statements and refuses anything else, so a backup cannot
// change production. A rebuilt copy is read through the same code, which is what
// makes the two sets of checksums comparable.
//
// `wrangler d1 export` would be shorter, but D1 answers nothing else while an
// export runs, and production serves its public pages from this database.

import { createHash } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { DatabaseSync } from "node:sqlite";

const QUERY_ATTEMPTS = 4;
const MAX_READS = 4;
const MAX_BATCH_ROWS = 500;
const MAX_BATCH_BYTES = 2_000_000;
// D1 refuses a statement over 100 KB, and hex doubles a value. A row with more
// than this is inserted in parts.
const MAX_STATEMENT_BYTES = 40_000;

// Tables that keep a sha1 of each body next to it.
const STORED_CHECKSUMS = {
  content_files: "sha",
  content_files_history: "sha",
  static_shell_overlay_versions: "content_sha",
  static_shell_overlays: "content_sha",
};

const EVERY_ROW = { params: [], where: "1" };
const NO_ROWS = { params: [], where: "0" };

const quote = (name) => `"${name.replaceAll('"', '""')}"`;

/**
 * D1 over HTTP, reading only. Its errors never quote a response, because a
 * response can hold the text of a protected page.
 */
export function createD1Select({ accountId, apiToken, databaseId }) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;

  async function query(sql, params) {
    const response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ sql, params }),
      signal: AbortSignal.timeout(60_000),
    });
    const payload = await response.json().catch(() => null);
    const results = payload?.result?.[0]?.results;
    if (response.ok && payload.success && Array.isArray(results)) return results;
    const reason = payload?.errors?.[0]?.message;
    throw Object.assign(
      new Error(`Cloudflare D1 refused a read: HTTP ${response.status}${reason ? `, ${reason}` : ""}`),
      { permanent: response.status >= 400 && response.status < 500 && response.status !== 429 },
    );
  }

  return async function select(sql, params = []) {
    if (!/^SELECT\s/.test(sql) || sql.includes(";")) throw new Error("A backup may only read from production");
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await query(sql, params);
      } catch (error) {
        if (error.permanent || attempt === QUERY_ATTEMPTS) throw error;
        await pause(500 * attempt);
      }
    }
  };
}

/** The same interface for a local SQLite database. */
export const selectFrom = (db) => async (sql, params = []) => db.prepare(sql).all(...params);

/**
 * Picks the rows the site needs now. It leaves out the older publications that
 * are kept for rollbacks, and `release_*` rows, which belong to the release queue.
 */
export function currentSiteRows({ snapshotId, workerVersionId }) {
  const rows = workerVersionId
    ? {
        static_shell_overlay_active: { params: [workerVersionId], where: "worker_version_id = ?" },
        static_shell_overlay_snapshots: { params: [snapshotId], where: "id = ?" },
        static_shell_overlay_versions: { params: [snapshotId], where: "snapshot_id = ?" },
        static_shell_overlays: NO_ROWS,
      }
    : {
        // A Worker from before versioned publications reads the older table.
        static_shell_overlay_active: NO_ROWS,
        static_shell_overlay_snapshots: NO_ROWS,
        static_shell_overlay_versions: NO_ROWS,
      };
  return (table) => (table.startsWith("release_") ? NO_ROWS : (rows[table] ?? EVERY_ROW));
}

async function readSchema(select) {
  const objects = (await select("SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid"))
    .filter(({ name }) => !/^(sqlite_|_cf_)/.test(name));
  const tables = [];
  for (const { name, sql, type } of objects) {
    if (type !== "table") continue;
    // Neither kind is in use, and both need their own way of reading rows.
    if (/^CREATE\s+VIRTUAL\s/i.test(sql) || /\bWITHOUT\s+ROWID\b[^)]*$/i.test(sql)) {
      throw new Error(`Table ${name} has a layout the backup cannot copy yet`);
    }
    const columns = await select("SELECT name, type, pk FROM pragma_table_info(?)", [name]);
    const keys = columns.filter((column) => column.pk > 0);
    tables.push({
      columns: columns.map((column) => column.name),
      name,
      // `INTEGER PRIMARY KEY` is another name for the rowid.
      rowidIsColumn: keys.length === 1 && keys[0].type.toUpperCase() === "INTEGER",
      sql,
    });
  }
  return { others: objects.filter(({ type }) => type !== "table"), tables };
}

/** Rowid ranges that each fit one response. */
async function readRanges(select, table, { params, where }) {
  const size = table.columns.map((name) => `COALESCE(length(CAST(${quote(name)} AS BLOB)), 0)`).join(" + ");
  const rows = await select(
    `SELECT rowid AS id, ${size} AS bytes FROM ${quote(table.name)} WHERE ${where} ORDER BY rowid`,
    params,
  );
  const ranges = [];
  for (const { bytes, id } of rows) {
    const range = ranges.at(-1);
    if (range && range.rows < MAX_BATCH_ROWS && range.bytes + bytes <= MAX_BATCH_BYTES) {
      range.last = id;
      range.rows += 1;
      range.bytes += bytes;
    } else {
      ranges.push({ bytes, first: id, last: id, rows: 1 });
    }
  }
  return ranges;
}

function decodeValue(table, { length, type, value }) {
  if (type === "null") return { bytes: Buffer.alloc(0), type };
  if (type === "real") {
    const text = String(value);
    return { bytes: Buffer.from(/[.e]/.test(text) ? text : `${text}.0`), type };
  }
  const bytes = Buffer.from(String(value), type === "blob" ? "hex" : "utf8");
  if (bytes.length !== length) throw new Error(`A value in ${table.name} did not arrive intact`);
  return { bytes, type };
}

/** Every chosen row as `{ id, values }`, in rowid order. */
async function* readRows(select, table, { params, where }) {
  const fields = table.columns.map((name, index) => {
    const column = quote(name);
    // Hex keeps bytes exact, and text keeps integers above 2^53 exact.
    return `typeof(${column}) AS t${index}, length(CAST(${column} AS BLOB)) AS n${index},
      CASE typeof(${column}) WHEN 'blob' THEN hex(${column}) WHEN 'integer' THEN CAST(${column} AS TEXT) ELSE ${column} END AS v${index}`;
  });
  const sql = `SELECT rowid AS id, ${fields.join(", ")} FROM ${quote(table.name)}
    WHERE ${where} AND rowid BETWEEN ? AND ? ORDER BY rowid`;
  for (const { first, last } of await readRanges(select, table, { params, where })) {
    for (const row of await select(sql, [...params, first, last])) {
      const values = table.columns.map((_, index) =>
        decodeValue(table, { length: row[`n${index}`], type: row[`t${index}`], value: row[`v${index}`] }));
      yield { id: row.id, values };
    }
  }
}

function literal(type, bytes) {
  if (type === "null") return "NULL";
  if (type === "text") return `CAST(X'${bytes.toString("hex")}' AS TEXT)`;
  if (type === "blob") return `X'${bytes.toString("hex")}'`;
  return bytes.toString();
}

function partEnd({ bytes, type }, start, room) {
  let end = Math.min(bytes.length, start + room);
  // Never cut a UTF-8 character in two.
  if (type === "text" && end < bytes.length) while (end > start && (bytes[end] & 0xc0) === 0x80) end -= 1;
  return end;
}

function rowStatements(table, { id, values }) {
  const name = quote(table.name);
  const columns = table.columns.map(quote);
  const literals = [];
  const appends = [];
  let room = MAX_STATEMENT_BYTES;
  // Smallest first, so that only the large values are ever split.
  const bySize = [...values.entries()].sort(([, a], [, b]) => a.bytes.length - b.bytes.length);
  for (const [index, value] of bySize) {
    let end = partEnd(value, 0, room);
    room -= end;
    literals[index] = literal(value.type, value.bytes.subarray(0, end));
    while (end < value.bytes.length) {
      const start = end;
      end = partEnd(value, start, MAX_STATEMENT_BYTES);
      const part = literal(value.type, value.bytes.subarray(start, end));
      appends.push(
        `UPDATE ${name} SET ${columns[index]} = CAST(${columns[index]} || ${part} AS ${value.type.toUpperCase()}) WHERE rowid = ${id};`,
      );
    }
  }
  if (!table.rowidIsColumn) {
    columns.unshift("rowid");
    literals.unshift(id);
  }
  return [`INSERT INTO ${name} (${columns.join(", ")}) VALUES (${literals.join(", ")});`, ...appends];
}

/**
 * Reads the chosen rows of every table once.
 * @returns the SQL that rebuilds them, a row count and checksum per table, and
 *   the saved content as plain files.
 */
export async function readDatabase(select, rowsFor = () => EVERY_ROW) {
  const { others, tables } = await readSchema(select);
  const statements = ["PRAGMA defer_foreign_keys=TRUE;", ...tables.map(({ sql }) => `${sql};`)];
  const summaries = {};
  const files = [];
  for (const table of tables) {
    const hash = createHash("sha256");
    const rows = rowsFor(table.name);
    const summary = { rows: 0 };
    const cell = (row, column) => row.values[table.columns.indexOf(column)].bytes;
    const storedSha = STORED_CHECKSUMS[table.name];
    if (storedSha) summary.bodiesMatchingStoredSha = 0;
    for await (const row of readRows(select, table, rows)) {
      summary.rows += 1;
      hash.update(`${row.id}\n`);
      for (const { bytes, type } of row.values) hash.update(`${type}:${bytes.length}:`).update(bytes);
      if (storedSha) {
        const sha = createHash("sha1").update(cell(row, "body")).digest("hex");
        if (cell(row, storedSha).toString() === sha) summary.bodiesMatchingStoredSha += 1;
      }
      if (table.name === "content_files") {
        files.push({ bytes: cell(row, "body"), relPath: cell(row, "rel_path").toString() });
      }
      statements.push(...rowStatements(table, row));
    }
    if (rows !== EVERY_ROW) {
      const [{ total }] = await select(`SELECT COUNT(*) AS total FROM ${quote(table.name)}`);
      summary.rowsLeftOut = total - summary.rows;
    }
    summaries[table.name] = { ...summary, sha256: hash.digest("hex") };
  }
  const sql = [...statements, ...others.map((object) => `${object.sql};`), ""].join("\n");
  return { files, sql, tables: summaries };
}

/**
 * Reads until two complete reads in a row are equal. Content can be saved at any
 * time, and this way a backup never mixes two states of the site.
 * @param resolveRows async function that returns the `rowsFor` of `readDatabase`
 */
export async function exportDatabase({ resolveRows, select }) {
  let previous = null;
  for (let read = 1; read <= MAX_READS; read += 1) {
    const current = await readDatabase(select, await resolveRows());
    if (current.sql === previous?.sql) return current;
    previous = current;
  }
  throw new Error(`Production changed during each of ${MAX_READS} reads`);
}

/** Builds a new SQLite database from a backup's SQL file. The caller closes it. */
export function rebuildDatabase(sql, file = ":memory:") {
  const db = new DatabaseSync(file);
  try {
    db.exec(`BEGIN;\n${sql}\nCOMMIT;`);
    const problems = [
      ...db.prepare("PRAGMA integrity_check").all().map((row) => row.integrity_check).filter((line) => line !== "ok"),
      ...db.prepare("PRAGMA foreign_key_check").all().map((row) => `a row in ${row.table} lost its parent`),
    ];
    if (problems.length > 0) throw new Error(`The rebuilt database is damaged: ${problems[0]}`);
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** What differs between two sets of table summaries; [] when they are equal. */
export function compareTables(expected, actual) {
  const problems = [];
  for (const name of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
    const want = expected[name];
    const got = actual[name];
    if (!want || !got) problems.push(`table ${name} is ${want ? "missing" : "unexpected"}`);
    else if (want.rows !== got.rows) problems.push(`table ${name} has ${got.rows} rows instead of ${want.rows}`);
    else if (want.sha256 !== got.sha256) problems.push(`table ${name} holds different data`);
  }
  return problems;
}
