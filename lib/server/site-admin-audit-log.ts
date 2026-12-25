import "server-only";

import fs from "node:fs";
import path from "node:path";

import { getCloudflareContext } from "@opennextjs/cloudflare";

import { createD1Executor, type D1DatabaseLike } from "@/lib/server/d1-executor";
import { logError, logWarn } from "@/lib/server/error-log";

type SiteAdminAuditResult = "success" | "source_conflict" | "not_found" | "error";
type SiteAdminAuditAction =
  | "auth.denied"
  | "app-auth.token.issue"
  | "app-auth.token.renew"
  | "config.save"
  | "routes.override.save"
  | "routes.protected.save"
  | "deploy.trigger"
  | "deploy.promote-to-production"
  | "posts.create"
  | "posts.update"
  | "posts.delete"
  | "posts.move"
  | "pages.create"
  | "pages.update"
  | "pages.delete"
  | "pages.move"
  | "pages.tree.save"
  | "calendar.public.save"
  | "calendar.public.live.save"
  | "calendar.observations.sync"
  | "calendar.observations.cleanup"
  | "calendar.observations.publish-live"
  | "redirects.delete"
  | "assets.upload"
  | "assets.delete"
  | "versions.restore"
  | "release.job.create"
  | "release.job.smart"
  | "release.job.cancel"
  | "release.job.retry"
  | "publications.save"
  | "news.save"
  | "teaching.save"
  | "works.save"
  | "home.save"
  | "announcement.save"
  | "announcement.delete"
  | "now.save"
  | "now.history.update"
  | "now.history.delete"
  | "components.update";

export type SiteAdminAuditEvent = {
  action: SiteAdminAuditAction;
  result: SiteAdminAuditResult;
  actor: string;
  endpoint: string;
  method: string;
  status: number;
  code?: string;
  message?: string;
  metadata?: Record<string, unknown>;
};

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function escapeMessage(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function normalizeEvent(input: SiteAdminAuditEvent): Required<SiteAdminAuditEvent> & { at: string } {
  return {
    action: input.action,
    result: input.result,
    actor: asString(input.actor) || "unknown",
    endpoint: asString(input.endpoint) || "/api/site-admin/unknown",
    method: asString(input.method || "POST").toUpperCase() || "POST",
    status: Number.isFinite(Number(input.status)) ? Math.trunc(Number(input.status)) : 0,
    code: asString(input.code),
    message: escapeMessage(asString(input.message)),
    metadata:
      input.metadata && typeof input.metadata === "object" && !Array.isArray(input.metadata)
        ? input.metadata
        : {},
    at: new Date().toISOString(),
  };
}

/** Mirrored in migrations/016_site_admin_audit_logs.sql. */
const CREATE_TABLE_SQL = `CREATE TABLE IF NOT EXISTS site_admin_audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  result TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  method TEXT NOT NULL,
  status INTEGER NOT NULL,
  code TEXT,
  message TEXT,
  metadata_json TEXT
)`;
const CREATE_INDEX_SQL =
  "CREATE INDEX IF NOT EXISTS idx_site_admin_audit_logs_at ON site_admin_audit_logs (at)";

const DAY_MS = 24 * 60 * 60 * 1000;
/** A calendar sync alone adds about a hundred rows a day, so rows do not stay for good. */
export const AUDIT_RETENTION_DAYS = 365;

/** The environment's own database, where the content is. Absent outside a Worker. */
function siteDatabase(): D1DatabaseLike | null {
  try {
    const env = getCloudflareContext().env as unknown as { SITE_ADMIN_DB?: D1DatabaseLike };
    return env.SITE_ADMIN_DB ?? null;
  } catch {
    return null;
  }
}

/** When each database is next due for a clean-up. A Worker holds one and keeps it. */
const nextCleanUp = new WeakMap<D1DatabaseLike, number>();

async function writeToDatabase(db: D1DatabaseLike, event: ReturnType<typeof normalizeEvent>): Promise<void> {
  const store = createD1Executor(db);
  const insert = {
    sql: `INSERT INTO site_admin_audit_logs (
      at, actor, action, result, endpoint, method, status, code, message, metadata_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    args: [
      event.at,
      event.actor,
      event.action,
      event.result,
      event.endpoint,
      event.method,
      event.status,
      event.code || null,
      event.message || null,
      JSON.stringify(event.metadata || {}),
    ],
  };
  try {
    await store.execute(insert);
  } catch (error: unknown) {
    // The first event in a database makes the table, so no release has to wait for a migration.
    if (!String(error).includes("no such table")) throw error;
    await store.execute({ sql: CREATE_TABLE_SQL });
    await store.execute({ sql: CREATE_INDEX_SQL });
    await store.execute(insert);
  }

  const now = Date.parse(event.at);
  if (now < (nextCleanUp.get(db) ?? 0)) return;
  nextCleanUp.set(db, now + DAY_MS);
  try {
    await store.execute({
      sql: "DELETE FROM site_admin_audit_logs WHERE at < ?",
      args: [new Date(now - AUDIT_RETENTION_DAYS * DAY_MS).toISOString()],
    });
  } catch (error: unknown) {
    // The event itself is saved. Old rows get another chance tomorrow.
    logWarn({ source: "site-admin-audit", message: "could not remove old audit events", detail: error });
  }
}

function localAuditLogPath(): string {
  return path.join(process.cwd(), "content", "generated", "site-admin-audit.log.jsonl");
}

function writeToLocalFile(event: ReturnType<typeof normalizeEvent>): void {
  const file = localAuditLogPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(event)}\n`, "utf8");
}

type GlobalScopeLike = {
  navigator?: { userAgent?: unknown };
  WebSocketPair?: unknown;
  caches?: { default?: unknown };
};

/**
 * Detect workerd. There is no writable filesystem there, so the local
 * file sink is not a fallback at all — `appendFileSync` throws and the
 * event would be discarded behind a warning. Exported for tests, which
 * pass a synthetic global instead of faking the real runtime.
 */
export function isWorkersRuntimeLike(scope: unknown = globalThis): boolean {
  const g = (scope || {}) as GlobalScopeLike;
  const userAgent = g.navigator?.userAgent;
  if (typeof userAgent === "string" && userAgent.includes("Cloudflare-Workers")) return true;
  if (typeof g.WebSocketPair === "function") return true;
  return Boolean(g.caches && typeof g.caches === "object" && "default" in g.caches);
}

export type SiteAdminAuditWriteResult =
  | { ok: true; sink: "d1" | "file" }
  | { ok: false; reason: "d1-write-failed" | "d1-unconfigured" | "file-write-failed" };

function reportLostEvent(
  event: ReturnType<typeof normalizeEvent>,
  message: string,
  detail?: unknown,
): void {
  logError({
    source: "site-admin-audit",
    message,
    detail,
    meta: {
      at: event.at,
      action: event.action,
      result: event.result,
      actor: event.actor,
      endpoint: event.endpoint,
      method: event.method,
      status: event.status,
      code: event.code,
    },
  });
}

/**
 * Keeps a record of who changed what. On a Worker it goes into the
 * environment's own database, next to the content, so the backups hold it too.
 * Anywhere else (local development, tests) it goes into a local file.
 */
export async function writeSiteAdminAuditLog(
  input: SiteAdminAuditEvent,
): Promise<SiteAdminAuditWriteResult> {
  const event = normalizeEvent(input);
  const db = siteDatabase();
  if (db) {
    try {
      await writeToDatabase(db, event);
      return { ok: true, sink: "d1" };
    } catch (error: unknown) {
      if (isWorkersRuntimeLike()) {
        reportLostEvent(event, "audit event dropped: the database write failed and workerd has no file sink", error);
        return { ok: false, reason: "d1-write-failed" };
      }
      logWarn({
        source: "site-admin-audit",
        message: "database write failed, falling back to local file sink",
        detail: error,
        meta: { action: event.action, result: event.result },
      });
    }
  } else if (isWorkersRuntimeLike()) {
    reportLostEvent(event, "audit event dropped: the site database is not bound and workerd has no file sink");
    return { ok: false, reason: "d1-unconfigured" };
  }

  try {
    writeToLocalFile(event);
    return { ok: true, sink: "file" };
  } catch (error: unknown) {
    reportLostEvent(event, "audit event dropped: local file sink failed", error);
    return { ok: false, reason: "file-write-failed" };
  }
}
