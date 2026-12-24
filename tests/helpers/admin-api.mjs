// The real Site Admin routes on a database in memory, with the real schema.
// Import this before the routes: they read these settings when they load.

import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { after, mock } from "node:test";

import { createClient } from "@libsql/client";

import { issueSiteAdminAppToken } from "../../lib/server/site-admin-app-token.ts";
import { registerNextModuleHooks } from "./next-module-hooks.mjs";
import { registerServerModuleHooks } from "./server-module-hooks.mjs";

registerNextModuleHooks();
registerServerModuleHooks();
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    nextResolve(/^next\/(server|cache|headers)$/.test(specifier) ? `${specifier}.js` : specifier, context),
});

export const ADMIN = "owner@example.test";
Object.assign(process.env, {
  CLOUDFLARE_ACCOUNT_ID: "fixture",
  CLOUDFLARE_API_TOKEN: "fixture",
  SITE_ADMIN_APP_TOKEN_SECRET: "secret-for-tests",
  SITE_ADMIN_AUDIT_D1_DATABASE_ID: "fixture",
  SITE_ADMIN_AUTH_MODE: "legacy",
  SITE_ADMIN_EMAILS: ADMIN,
  SITE_ADMIN_STORAGE: "db",
});
// The audit log is written over HTTP. No test request may leave the machine.
mock.method(globalThis, "fetch", async () => Response.json({ success: true }));

// One database for the whole file: the routes keep their binding once they have it.
export const client = createClient({ url: ":memory:" });
after(() => client.close());
for (const name of ["001_content_files.sql", "002_content_files_history.sql"]) {
  await client.executeMultiple(await readFile(new URL(`../../migrations/${name}`, import.meta.url), "utf8"));
}
const asD1 = (result) => ({ results: result.rows, meta: { changes: result.rowsAffected }, success: true });
const prepare = (sql, args = []) => ({
  sql,
  args,
  bind: (...values) => prepare(sql, values),
  all: async () => asD1(await client.execute({ sql, args })),
});
globalThis[Symbol.for("__cloudflare-context__")] = {
  env: { SITE_ADMIN_DB: { prepare, batch: async (statements) => (await client.batch(statements)).map(asD1) } },
};

const { NextRequest } = await import("next/server");
const { token } = issueSiteAdminAppToken(ADMIN, { environment: "staging" });
export async function call(handler, path, { body, method = body ? "POST" : "GET", params, signedIn = true } = {}) {
  const request = new NextRequest(`https://staging.example.test/api/site-admin/${path}`, {
    body: body && JSON.stringify(body),
    headers: signedIn ? { authorization: `Bearer ${token}` } : {},
    method,
  });
  const response = await handler(request, { params: Promise.resolve(params) });
  const payload = await response.json();
  return { status: response.status, code: payload.code, data: payload.data, error: payload.error };
}

/** A document that was copied into the database, so no save is on record. */
export async function importFile(path, body) {
  const sha = createHash("sha1").update(body).digest("hex");
  await client.execute({
    sql: `INSERT INTO content_files (rel_path, body, is_binary, sha, size, updated_at, updated_by)
          VALUES (?, ?, 0, ?, ?, ?, 'importer')`,
    args: [path, body, sha, Buffer.byteLength(body), Date.UTC(2026, 3, 27)],
  });
  return sha;
}
