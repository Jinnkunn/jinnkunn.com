// A paper's page keeps its address when the owner edits the list in Site Admin
// or goes back to an earlier version of it.

import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { paperSlugs } from "../../lib/publications/paper-pages.ts";
import { issueSiteAdminAppToken } from "../../lib/server/site-admin-app-token.ts";
import { resolvePagePreviewDocument } from "../../lib/site-admin/page-preview-document.ts";
import { PUBLICATION_BASELINE_PATH, publicationSnapshot } from "../../lib/shared/publication-snapshot.mjs";
import { readPublicationsDocument } from "../../packages/content-core/src/publications.ts";
import { registerNextModuleHooks } from "../helpers/next-module-hooks.mjs";
import { importServerModule } from "../helpers/server-module-hooks.mjs";

registerNextModuleHooks();
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    nextResolve(/^next\/(server|cache|headers)$/.test(specifier) ? `${specifier}.js` : specifier, context),
});

const ADMIN = "owner@example.test";
Object.assign(process.env, {
  CLOUDFLARE_ACCOUNT_ID: "isolated-fixture",
  CLOUDFLARE_API_TOKEN: "isolated-fixture",
  SITE_ADMIN_APP_TOKEN_SECRET: "secret-for-tests",
  SITE_ADMIN_AUDIT_D1_DATABASE_ID: "isolated-fixture",
  SITE_ADMIN_AUTH_MODE: "legacy",
  SITE_ADMIN_EMAILS: ADMIN,
  SITE_ADMIN_STORAGE: "db",
});
// The audit log is stubbed: no test request may reach a remote database.
globalThis.fetch = async () => Response.json({ success: true });
const { token } = issueSiteAdminAppToken(ADMIN, { environment: "staging" });
const { NextRequest } = await import("next/server");
const components = await importServerModule("app/api/site-admin/components/[name]/route.ts");
const versions = await importServerModule("app/api/site-admin/versions/route.ts");

const SOURCE = "components/publications.mdx";
const paper = (entryId, title) => ({ entryId, title, year: "2025", labels: [] });
const list = (...entries) => JSON.stringify({ version: 1, kind: "publications", frontmatter: '---\ntitle: "Publications"\n---', entries });

// The content store keeps the first database it gets, as a Worker has only one.
const db = new DatabaseSync(":memory:");
for (const file of ["001_content_files", "002_content_files_history", "004_static_shell_overlays"]) {
  db.exec(fs.readFileSync(new URL(`../../migrations/${file}.sql`, import.meta.url), "utf8"));
}
const prepare = (sql, values = []) => ({
  all: async () => {
    const statement = db.prepare(sql);
    if (statement.columns().length > 0) return { results: statement.all(...values), success: true };
    return { meta: { changes: Number(statement.run(...values).changes) }, results: [], success: true };
  },
  bind: (...bound) => prepare(sql, bound.map((value) => (value instanceof ArrayBuffer ? new Uint8Array(value) : value))),
});
// D1 runs a batch as one transaction.
const batch = async (statements) => {
  db.exec("BEGIN");
  try {
    const results = [];
    for (const statement of statements) results.push(await statement.all());
    db.exec("COMMIT");
    return results;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
};
globalThis[Symbol.for("__cloudflare-context__")] = { env: { SITE_ADMIN_DB: { batch, prepare } } };

/** Site Admin with an empty database. */
function useSiteAdmin() {
  db.exec("DELETE FROM content_files; DELETE FROM content_files_history; DELETE FROM static_shell_overlays;");

  const call = async (handler, route, method, body) => {
    const response = await handler(new NextRequest(`https://staging.example.test/api/site-admin/${route}`, {
      method, body: body && JSON.stringify(body), headers: { authorization: `Bearer ${token}` },
    }), { params: Promise.resolve({ name: "publications" }) });
    const { ok, data, error } = await response.json();
    assert.ok(ok, `${method} ${route}: ${error}`);
    return data;
  };
  const open = () => call(components.GET, "components/publications", "GET");
  return {
    create: (source) => db.prepare("INSERT INTO content_files (rel_path, body, is_binary, sha, size, updated_at) VALUES (?, ?, 0, ?, ?, 1)")
      .run(SOURCE, source, "0".repeat(40), source.length),
    publish: () => {
      const { body } = db.prepare("SELECT body FROM content_files WHERE rel_path = ?").get(SOURCE);
      const snapshot = publicationSnapshot({ [SOURCE]: typeof body === "string" ? body : Buffer.from(body).toString("utf8") });
      db.prepare("INSERT OR REPLACE INTO static_shell_overlays (asset_path, body, content_type, content_sha, updated_at) VALUES (?, ?, 'application/json', '', 1)")
        .run(PUBLICATION_BASELINE_PATH, JSON.stringify(snapshot));
    },
    save: async (edit) => {
      const { source, version } = await open();
      const doc = readPublicationsDocument(source);
      await call(components.PATCH, "components/publications", "PATCH", { source: JSON.stringify({ ...doc, entries: edit(doc.entries) }), version });
    },
    history: async () => (await call(versions.GET, `versions?path=content/${SOURCE}`, "GET")).history,
    restore: (commitSha) => call(versions.POST, "versions", "POST", { path: `content/${SOURCE}`, commitSha }),
    addresses: async () => Object.fromEntries(paperSlugs(readPublicationsDocument((await open()).source).entries)),
    titles: async () => readPublicationsDocument((await open()).source).entries.map(({ title }) => title),
  };
}

test("saving a new title keeps the address of a published paper", async () => {
  const admin = useSiteAdmin();
  admin.create(list(paper("a", "First Title")));
  admin.publish();
  await admin.save(([first]) => [{ ...first, title: "Second Title" }, paper("b", "First Title")]);
  assert.deepEqual(await admin.titles(), ["Second Title", "First Title"]);
  assert.deepEqual(await admin.addresses(), { a: "first-title", b: "first-title-2025" });
  // A later save and publication change nothing about that.
  admin.publish();
  await admin.save((entries) => entries.map((entry) => ({ ...entry, title: `${entry.title}, Revised` })));
  assert.deepEqual(await admin.addresses(), { a: "first-title", b: "first-title-2025" });
});

test("going back to an earlier version keeps the addresses that are live now", async () => {
  const admin = useSiteAdmin();
  admin.create(list(paper("a", "Working Title")));
  await admin.save((entries) => entries.map((entry) => ({ ...entry, highlights: ["oral"] })));
  const [earlier] = await admin.history();
  await admin.save(([entry]) => [{ ...entry, title: "Final Title" }]);
  admin.publish();
  assert.deepEqual(await admin.addresses(), { a: "final-title" });
  await admin.restore(earlier.commitSha);
  assert.deepEqual(await admin.titles(), ["Working Title"]);
  assert.deepEqual(await admin.addresses(), { a: "final-title" });
});

test("the page preview shows a paper's details above the text, as the site does", () => {
  const sources = {
    "pages/publications.mdx": "---\ntitle: Publications\n---\n\n<PublicationsBlock />\n",
    [SOURCE]: list(paper("a", "First Title"), paper("b", "Another Paper")),
  };
  const preview = (slug, title, published = sources) => resolvePagePreviewDocument(
    { title, source: "", document: { kind: "pages", slug, source: `---\ntitle: ${title}\n---\n\nText.\n` } }, published).paper?.entryId;
  assert.equal(preview("publications/notes", "First Title"), "a");
  assert.equal(preview("publications/another-paper", "My Notes"), "b");
  assert.equal(preview("publications/notes", "Something Else"), undefined);
  assert.equal(preview("works/notes", "First Title"), undefined);
  assert.equal(preview("publications/notes", "First Title", { ...sources, "pages/publications.mdx": "---\ntitle: Publications\ndraft: true\n---\n\n<PublicationsBlock />\n" }), undefined);
  assert.equal(preview("publications/notes", "First Title", {}), undefined);
});
