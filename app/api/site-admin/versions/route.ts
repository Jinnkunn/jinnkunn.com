import type { NextRequest } from "next/server";
import { clampHistoryLimit } from "@jinnkunn/document-repository";

import {
  apiError,
  apiPayloadOk,
  readSiteAdminJsonCommand,
  withSiteAdminContext,
} from "@/lib/server/site-admin-api";
import {
  getSiteAdminSourceStore,
  isSiteAdminSourceConflictError,
} from "@/lib/server/site-admin-source-store";
import { writeSiteAdminAuditLog } from "@/lib/server/site-admin-audit-log";
import { groupEditingSessions } from "@/lib/site-admin/editing-sessions";
import type { ParseResult } from "@/lib/site-admin/request-types";
import { normalizeSiteAdminVersionPath } from "@/lib/site-admin/version-path";
import { keepPublishedAddresses } from "@/lib/publications/saved-source";

export const runtime = "nodejs";

const RATE_LIMIT = { namespace: "site-admin-versions", maxRequests: 40 };
const PUBLICATIONS_PATH = "content/components/publications.mdx";

type RestoreCommand = {
  path: string;
  commitSha: string;
  expectedFileSha?: string;
};

function parseRestoreCommand(
  body: Record<string, unknown>,
): ParseResult<RestoreCommand> {
  const path = normalizeSiteAdminVersionPath(body.path);
  const commitSha = typeof body.commitSha === "string" ? body.commitSha.trim() : "";
  const expectedFileSha =
    typeof body.expectedFileSha === "string" ? body.expectedFileSha.trim() : undefined;
  if (!path) return { ok: false, error: "unsupported content path", status: 400 };
  if (!/^[a-f0-9]{7,40}$/i.test(commitSha)) {
    return { ok: false, error: "commitSha is invalid", status: 400 };
  }
  return { ok: true, value: { path, commitSha, expectedFileSha } };
}

export async function GET(req: NextRequest) {
  return withSiteAdminContext(
    req,
    async () => {
      const url = new URL(req.url);
      const path = normalizeSiteAdminVersionPath(url.searchParams.get("path"));
      const commitSha = String(url.searchParams.get("commitSha") || "").trim();
      const limitRaw = Number(url.searchParams.get("limit") || "12");
      const limit = Number.isFinite(limitRaw) ? clampHistoryLimit(limitRaw) : 12;
      const sessionsRaw = url.searchParams.get("sessions");
      if (!path) {
        return apiError("unsupported content path", {
          status: 400,
          code: "BAD_REQUEST",
        });
      }
      const store = getSiteAdminSourceStore();
      if (commitSha && !/^[a-f0-9]{7,40}$/i.test(commitSha)) {
        return apiError("commitSha is invalid", { status: 400, code: "BAD_REQUEST" });
      }
      const [current, history, version] = await Promise.all([
        store.readTextFile(path),
        // A long edit can hold more saves than any page, so whole edits need
        // every version.
        store.listTextFileHistory(path, sessionsRaw === null ? limit : Infinity),
        commitSha ? store.readTextFileAtCommit(path, commitSha) : Promise.resolve(null),
      ]);
      const sourceVersion = { fileSha: current?.sha ?? "" };
      if (sessionsRaw === null) return apiPayloadOk({ path, sourceVersion, history, version });
      const sessions = groupEditingSessions(history);
      const count = Math.max(1, Math.floor(Number(sessionsRaw)) || 12);
      return apiPayloadOk({
        path,
        sourceVersion,
        sessions: sessions.slice(0, count),
        hasOlder: sessions.length > count,
        version,
      });
    },
    { rateLimit: RATE_LIMIT },
  );
}

export async function POST(req: NextRequest) {
  return withSiteAdminContext(
    req,
    async (ctx) => {
      const parsed = await readSiteAdminJsonCommand(req, parseRestoreCommand);
      if (!parsed.ok) return parsed.res;
      const { path, commitSha, expectedFileSha } = parsed.value;
      const store = getSiteAdminSourceStore();
      const version = await store.readTextFileAtCommit(path, commitSha);
      if (!version) {
        return apiError("version not found", {
          status: 404,
          code: "VERSION_NOT_FOUND",
        });
      }
      // Papers in an earlier version keep the addresses they have now. A version
      // too old to be read as a list is restored as it was.
      const content = path === PUBLICATIONS_PATH
        ? await keepPublishedAddresses(
            version.content,
            async () => (await store.readTextFile(path))?.content ?? null,
          ).catch(() => version.content)
        : version.content;
      try {
        const write = await store.writeTextFile({
          relPath: path,
          content,
          expectedSha: expectedFileSha,
          message: `chore(site-admin): restore ${path} from ${commitSha.slice(0, 7)}`,
        });
        await writeSiteAdminAuditLog({
          actor: ctx.login,
          action: "versions.restore",
          endpoint: "/api/site-admin/versions",
          method: "POST",
          status: 200,
          result: "success",
          code: "OK",
          message: "",
          metadata: { path, commitSha, restoredFileSha: write.fileSha },
        });
        return apiPayloadOk({
          path,
          content,
          restoredFrom: {
            commitSha: version.commitSha,
            fileSha: version.sha,
          },
          sourceVersion: {
            fileSha: write.fileSha,
            commitSha: write.commitSha,
          },
        });
      } catch (err) {
        if (isSiteAdminSourceConflictError(err)) {
          return apiError("Source changed. Reload latest and try again.", {
            status: 409,
            code: "SOURCE_CONFLICT",
            extras: { currentSha: err.currentSha, expectedSha: err.expectedSha },
          });
        }
        throw err;
      }
    },
    { rateLimit: RATE_LIMIT },
  );
}
