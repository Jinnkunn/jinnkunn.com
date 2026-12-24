// SQLite-backed implementation of the canonical DocumentRepository contract.
// ContentStore remains available as a compatibility facade for older callers.

import { createHash } from "node:crypto";

import {
  clampHistoryLimit,
  DocumentConflictError,
  DocumentNotFoundError,
  normalizeDocumentPath,
  type DocumentEntry,
  type DocumentRepository,
  type DocumentVersion,
} from "@jinnkunn/document-repository";
import {
  contentStoreFromDocumentRepository,
  type ContentStore,
} from "./content-store.ts";

export type DbStatement = { sql: string; args?: unknown[] };
export type DbResult = {
  rows: Record<string, unknown>[];
  rowsAffected: number;
};

export interface DbExecutor {
  execute(opts: DbStatement): Promise<DbResult>;
}

export interface TransactionalDbExecutor extends DbExecutor {
  batch(statements: DbStatement[]): Promise<DbResult[]>;
}

export type DbContentStoreConfig = {
  executor: TransactionalDbExecutor;
  /** Request-scoped actor recorded on writes and history rows. */
  getActor?: () => string | null | undefined;
};

function sha1HexBytes(input: Uint8Array): string {
  return createHash("sha1").update(input).digest("hex");
}

function utf8Bytes(input: string): Uint8Array {
  return new Uint8Array(Buffer.from(input, "utf8"));
}

function bytesToUtf8(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("utf8");
}

// SQLite's hex() result avoids relying on the varying BLOB result shapes
// returned by D1 and libSQL runtimes.
function hexToBytes(hex: string): Uint8Array {
  return new Uint8Array(Buffer.from(hex, "hex"));
}

/** The documents in a folder, with or without those in its subfolders. */
function inFolder(prefix: string, recursive = false): { where: string; args: unknown[] } {
  const folder = `${normalizeDocumentPath(prefix)}/`;
  return recursive
    ? { where: "rel_path LIKE ?", args: [`${folder}%`] }
    : {
        where: "rel_path LIKE ? AND instr(substr(rel_path, ?), '/') = 0",
        args: [`${folder}%`, folder.length + 1],
      };
}

function isUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && code.includes("CONSTRAINT")) return true;
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" && /UNIQUE constraint failed/i.test(message);
}

function isMissingHistoryTable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /no such table:\s*(main\.)?content_files_history/i.test(message);
}

function toIsoTime(value: unknown): string | null {
  const time = Number(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : null;
}

function assertExpectedVersion(input: {
  expectedVersion: DocumentVersion | null | undefined;
  actualVersion: DocumentVersion | null;
}): void {
  if (input.expectedVersion === undefined) return;
  const creating = input.expectedVersion === null || input.expectedVersion === "";
  if (creating ? input.actualVersion !== null : input.expectedVersion !== input.actualVersion) {
    throw new DocumentConflictError({
      expectedVersion: input.expectedVersion,
      actualVersion: input.actualVersion,
    });
  }
}

const COLUMNS = "rel_path, body, sha, size, is_binary, updated_at, updated_by";

// Statements that put stored text on record. Each runs in one batch with the
// change it belongs to, and names the version it is about, so a change that
// loses a race leaves nothing behind. Binary files are left out: the product
// shows no binary revisions, and copies would duplicate large assets in D1.

/** The current text with its own time and author, unless it is on record. */
function keepCurrentText(documentPath: string, version: DocumentVersion): DbStatement {
  return {
    sql: `INSERT INTO content_files_history (${COLUMNS})
          SELECT ${COLUMNS}
            FROM content_files AS live
           WHERE live.rel_path = ? AND live.sha = ? AND live.is_binary = 0
             AND NOT EXISTS (
                   SELECT 1 FROM content_files_history AS kept
                    WHERE kept.rel_path = live.rel_path AND kept.sha = live.sha
                 )`,
    args: [documentPath, version],
  };
}

function recordSave(
  documentPath: string,
  version: DocumentVersion,
  savedAt: number,
): DbStatement {
  return {
    sql: `INSERT INTO content_files_history (${COLUMNS})
          SELECT ${COLUMNS}
            FROM content_files
           WHERE rel_path = ? AND sha = ? AND updated_at = ? AND is_binary = 0`,
    args: [documentPath, version, savedAt],
  };
}

/** The text about to go, with the time of the deletion and who did it. */
function recordDeletion(
  documentPath: string,
  version: DocumentVersion,
  deletedAt: number,
  deletedBy: string | null,
): DbStatement {
  return {
    sql: `INSERT INTO content_files_history (${COLUMNS})
          SELECT rel_path, body, sha, size, is_binary, ?, ?
            FROM content_files
           WHERE rel_path = ? AND sha = ? AND is_binary = 0`,
    args: [deletedAt, deletedBy, documentPath, version],
  };
}

/** Copies every version to a new address. The old rows stay as they are. */
function copyHistory(from: string, to: string, version: DocumentVersion): DbStatement {
  return {
    sql: `INSERT INTO content_files_history (${COLUMNS})
          SELECT ?, body, sha, size, is_binary, updated_at, updated_by
            FROM content_files_history AS earlier
           WHERE earlier.rel_path = ?
             AND EXISTS (SELECT 1 FROM content_files WHERE rel_path = ? AND sha = ?)
             AND NOT EXISTS (
                   SELECT 1 FROM content_files_history AS kept
                    WHERE kept.rel_path = ?
                      AND kept.updated_at = earlier.updated_at
                      AND kept.sha = earlier.sha
                 )
           ORDER BY earlier.id`,
    args: [to, from, from, version, to],
  };
}

function deleteVersion(documentPath: string, version: DocumentVersion): DbStatement {
  return {
    sql: "DELETE FROM content_files WHERE rel_path = ? AND sha = ?",
    args: [documentPath, version],
  };
}

export function createDbDocumentRepository(
  config: DbContentStoreConfig,
): DocumentRepository {
  const { executor, getActor } = config;

  async function getRow(documentPath: string): Promise<{
    body: Uint8Array;
    sha: string;
    size: number;
    updatedAt: number;
  } | null> {
    const result = await executor.execute({
      sql: `SELECT lower(hex(body)) AS body_hex, sha, size, updated_at
              FROM content_files
             WHERE rel_path = ?`,
      args: [documentPath],
    });
    const row = result.rows[0];
    if (!row) return null;
    return {
      body: hexToBytes(String(row.body_hex || "")),
      sha: String(row.sha || ""),
      size: Number(row.size),
      updatedAt: Number(row.updated_at),
    };
  }

  async function conflictAt(
    documentPath: string,
    expectedVersion: DocumentVersion | null,
  ): Promise<DocumentConflictError> {
    const fresh = await getRow(documentPath);
    return new DocumentConflictError({
      expectedVersion,
      actualVersion: fresh?.sha ?? null,
    });
  }

  async function save(change: DbStatement, statements: DbStatement[]): Promise<DbResult> {
    try {
      const results = await executor.batch(statements);
      return results[statements.indexOf(change)];
    } catch (error) {
      // Only a database without the history migration saves without a record.
      if (!isMissingHistoryTable(error)) throw error;
      return executor.execute(change);
    }
  }

  async function writeBytes(input: {
    path: string;
    body: Uint8Array;
    isBinary: boolean;
    expectedVersion: DocumentVersion | null | undefined;
  }) {
    const documentPath = normalizeDocumentPath(input.path);
    const existing = await getRow(documentPath);
    assertExpectedVersion({
      expectedVersion: input.expectedVersion,
      actualVersion: existing?.sha ?? null,
    });

    const sha = sha1HexBytes(input.body);
    if (existing?.sha === sha) {
      return { path: documentPath, version: sha, state: "committed" as const };
    }

    const savedAt = Date.now();
    const values = [
      input.body,
      sha,
      input.body.byteLength,
      input.isBinary ? 1 : 0,
      savedAt,
      getActor?.() ?? null,
    ];
    const change: DbStatement = existing
      ? {
          sql: `UPDATE content_files
                   SET body = ?, sha = ?, size = ?, is_binary = ?, updated_at = ?, updated_by = ?
                 WHERE rel_path = ? AND sha = ?`,
          args: [...values, documentPath, existing.sha],
        }
      : {
          sql: `INSERT INTO content_files (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?)`,
          args: [documentPath, ...values],
        };

    let result: DbResult | undefined;
    try {
      result = await save(change, [
        ...(existing ? [keepCurrentText(documentPath, existing.sha)] : []),
        change,
        recordSave(documentPath, sha, savedAt),
      ]);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
    if (!result?.rowsAffected) {
      throw await conflictAt(documentPath, input.expectedVersion ?? existing?.sha ?? null);
    }

    return { path: documentPath, version: sha, state: "committed" as const };
  }

  return {
    kind: "d1",

    async list(prefix, options) {
      const { where, args } = inFolder(prefix, options?.recursive);
      const result = await executor.execute({
        sql: `SELECT rel_path, sha, size, updated_at FROM content_files WHERE ${where}`,
        args,
      });
      const entries: DocumentEntry[] = result.rows.map((row) => {
        const documentPath = String(row.rel_path);
        const updatedAt = Number(row.updated_at);
        return {
          name: documentPath.slice(documentPath.lastIndexOf("/") + 1),
          path: documentPath,
          version: String(row.sha),
          size: Number(row.size),
          ...(Number.isFinite(updatedAt) ? { updatedAt } : {}),
        };
      });
      entries.sort((left, right) => left.path.localeCompare(right.path));
      return entries;
    },

    async stat(input) {
      const documentPath = normalizeDocumentPath(input);
      const result = await executor.execute({
        sql: `SELECT sha, size, updated_at
                FROM content_files
               WHERE rel_path = ?`,
        args: [documentPath],
      });
      const row = result.rows[0];
      if (!row) return { exists: false };
      const updatedAt = Number(row.updated_at);
      return {
        exists: true,
        version: String(row.sha),
        size: Number(row.size),
        ...(Number.isFinite(updatedAt) ? { updatedAt } : {}),
      };
    },

    async readText(input) {
      const documentPath = normalizeDocumentPath(input);
      const row = await getRow(documentPath);
      return row
        ? { path: documentPath, content: bytesToUtf8(row.body), version: row.sha }
        : null;
    },

    async readTexts(prefix, options) {
      const { where, args } = inFolder(prefix, options?.recursive);
      const result = await executor.execute({
        sql: `SELECT rel_path, sha, hex(body) AS body_hex
                FROM content_files
               WHERE ${where} AND is_binary = 0`,
        args,
      });
      return result.rows
        .map((row) => ({
          path: String(row.rel_path),
          content: bytesToUtf8(hexToBytes(String(row.body_hex || ""))),
          version: String(row.sha),
        }))
        .sort((left, right) => left.path.localeCompare(right.path));
    },

    async readBinary(input) {
      const documentPath = normalizeDocumentPath(input);
      const row = await getRow(documentPath);
      return row
        ? { path: documentPath, data: row.body, version: row.sha }
        : null;
    },

    async writeText(input, content, options) {
      return writeBytes({
        path: input,
        body: utf8Bytes(content),
        isBinary: false,
        expectedVersion: options?.expectedVersion,
      });
    },

    async writeBinary(input, data, options) {
      return writeBytes({
        path: input,
        body: data,
        isBinary: true,
        expectedVersion: options?.expectedVersion,
      });
    },

    async delete(input, options) {
      const documentPath = normalizeDocumentPath(input);
      const existing = await getRow(documentPath);
      if (!existing) throw new DocumentNotFoundError(documentPath);
      assertExpectedVersion({
        expectedVersion: options?.expectedVersion,
        actualVersion: existing.sha,
      });
      const version = existing.sha;
      const [, , deleted] = await executor.batch([
        keepCurrentText(documentPath, version),
        recordDeletion(documentPath, version, Date.now(), getActor?.() ?? null),
        deleteVersion(documentPath, version),
      ]);
      if (!deleted.rowsAffected) {
        throw await conflictAt(documentPath, options?.expectedVersion ?? version);
      }
      return { path: documentPath, version, state: "committed" as const };
    },

    async move(input, target, options) {
      const from = normalizeDocumentPath(input);
      const to = normalizeDocumentPath(target);
      const existing = await getRow(from);
      if (!existing) throw new DocumentNotFoundError(from);
      assertExpectedVersion({
        expectedVersion: options?.expectedVersion,
        actualVersion: existing.sha,
      });
      const version = existing.sha;
      let results: DbResult[];
      try {
        results = await executor.batch([
          keepCurrentText(from, version),
          {
            sql: `INSERT INTO content_files (${COLUMNS})
                  SELECT ?, body, sha, size, is_binary, ?, ?
                    FROM content_files
                   WHERE rel_path = ? AND sha = ?`,
            args: [to, Date.now(), getActor?.() ?? null, from, version],
          },
          copyHistory(from, to, version),
          deleteVersion(from, version),
        ]);
      } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        throw await conflictAt(to, null);
      }
      if (!results[3].rowsAffected) {
        throw await conflictAt(from, options?.expectedVersion ?? version);
      }
      return { path: to, version, state: "committed" as const };
    },

    async listHistory(input, limit = 12) {
      const documentPath = normalizeDocumentPath(input);
      try {
        // Saves of the same text in a row are one version: deleting and
        // restoring a document adds a row each time without changing the text.
        const result = await executor.execute({
          sql: `SELECT sha, updated_at, updated_by
                  FROM (SELECT id, sha, updated_at, updated_by,
                               LAG(sha) OVER (ORDER BY updated_at, id) AS previous_sha
                          FROM content_files_history
                         WHERE rel_path = ?)
                 WHERE sha IS NOT previous_sha
                 ORDER BY updated_at DESC, id DESC
                 LIMIT ?`,
          // SQLite reads a negative limit as no limit.
          args: [documentPath, limit === Infinity ? -1 : clampHistoryLimit(limit)],
        });
        return result.rows.map((row) => {
          const version = String(row.sha || "");
          return {
            version,
            shortVersion: version.slice(0, 7),
            createdAt: toIsoTime(row.updated_at),
            actor: row.updated_by == null ? "" : String(row.updated_by),
            message: "",
          };
        });
      } catch (error) {
        if (isMissingHistoryTable(error)) return [];
        throw error;
      }
    },

    async readRevision(input, version) {
      const documentPath = normalizeDocumentPath(input);
      const normalizedVersion = String(version || "").trim().toLowerCase();
      if (!/^[a-f0-9]{7,40}$/.test(normalizedVersion)) return null;
      try {
        const result = await executor.execute({
          sql: `SELECT lower(hex(body)) AS body_hex, sha
                  FROM content_files_history
                 WHERE rel_path = ?
                   AND substr(sha, 1, ?) = ?
                 ORDER BY id DESC
                 LIMIT 1`,
          args: [documentPath, normalizedVersion.length, normalizedVersion],
        });
        const row = result.rows[0];
        if (!row) return null;
        return {
          path: documentPath,
          content: bytesToUtf8(hexToBytes(String(row.body_hex || ""))),
          version: String(row.sha),
        };
      } catch (error) {
        if (isMissingHistoryTable(error)) return null;
        throw error;
      }
    },

    async listDeleted(prefix, limit = 100) {
      const folder = normalizeDocumentPath(prefix);
      // "0" is the character after "/", so this range is exactly the folder's
      // contents. Unlike LIKE, it can use the index.
      const range = [`${folder}/`, `${folder}0`];
      const result = await executor.execute({
        // A document's last row is its deletion. After a move, the same row is
        // also on record at the new address. A deletion always follows an
        // earlier row with the same text; where there is none, the document
        // went before deletions were recorded, and its last row is a save.
        sql: `SELECT gone.rel_path, gone.sha, gone.updated_at, gone.updated_by,
                     lower(hex(substr(gone.body, 1, 4096))) AS opening_hex,
                     EXISTS (SELECT 1 FROM content_files_history AS saved
                              WHERE saved.rel_path = gone.rel_path
                                AND saved.sha = gone.sha AND saved.id < gone.id) AS recorded
                FROM content_files_history AS gone
               WHERE gone.id IN (SELECT MAX(id) FROM content_files_history
                                  WHERE rel_path >= ? AND rel_path < ?
                                  GROUP BY rel_path)
                 AND NOT EXISTS (SELECT 1 FROM content_files AS live
                                  WHERE live.rel_path = gone.rel_path)
                 AND NOT EXISTS (SELECT 1 FROM content_files_history AS moved
                                  WHERE moved.rel_path >= ? AND moved.rel_path < ?
                                    AND moved.rel_path <> gone.rel_path
                                    AND moved.updated_at = gone.updated_at
                                    AND moved.sha = gone.sha)
               ORDER BY gone.id DESC
               LIMIT ?`,
        args: [...range, ...range, limit],
      });
      return result.rows.map((row) => {
        const recorded = Number(row.recorded) === 1;
        return {
          path: String(row.rel_path),
          version: String(row.sha),
          deletedAt: recorded ? toIsoTime(row.updated_at) : null,
          actor: recorded && row.updated_by != null ? String(row.updated_by) : "",
          opening: bytesToUtf8(hexToBytes(String(row.opening_hex || ""))),
        };
      });
    },
  };
}

/** Historical entry point retained while callers migrate to DocumentRepository. */
export function createDbContentStore(config: DbContentStoreConfig): ContentStore {
  return contentStoreFromDocumentRepository(createDbDocumentRepository(config));
}
