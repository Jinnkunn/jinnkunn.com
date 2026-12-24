// The console opens with these lists. Each query is a trip to the database of
// about 20 ms, so their number must not grow with the number of documents.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test, { after, mock } from "node:test";

import { createD1Executor } from "../../lib/server/d1-executor.ts";
import { createDbDocumentRepository } from "../../lib/server/db-content-store.ts";
import { issueSiteAdminAppToken } from "../../lib/server/site-admin-app-token.ts";
import { registerNextModuleHooks } from "../helpers/next-module-hooks.mjs";
import { registerServerModuleHooks } from "../helpers/server-module-hooks.mjs";

registerNextModuleHooks();
registerServerModuleHooks();
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    nextResolve(/^next\/(server|cache|headers)$/.test(specifier) ? `${specifier}.js` : specifier, context),
});

const ADMIN = "owner@example.test";
Object.assign(process.env, {
  SITE_ADMIN_APP_TOKEN_SECRET: "secret-for-tests",
  SITE_ADMIN_AUTH_MODE: "legacy",
  SITE_ADMIN_EMAILS: ADMIN,
  SITE_ADMIN_STORAGE: "db",
});
mock.method(globalThis, "fetch", async () => Response.json({ success: true }));

const db = new DatabaseSync(":memory:");
after(() => db.close());
for (const name of ["001_content_files.sql", "002_content_files_history.sql"]) {
  db.exec(await readFile(new URL(`../../migrations/${name}`, import.meta.url), "utf8"));
}
let queries = [];
const prepare = (sql, values = []) => ({
  all: async () => {
    queries.push(sql);
    const statement = db.prepare(sql);
    if (statement.columns().length > 0) return { results: statement.all(...values), success: true };
    return { meta: { changes: Number(statement.run(...values).changes) }, results: [], success: true };
  },
  bind: (...bound) => prepare(sql, bound.map((value) => (value instanceof ArrayBuffer ? new Uint8Array(value) : value))),
});
const binding = { batch: (statements) => Promise.all(statements.map((item) => item.all())), prepare };
globalThis[Symbol.for("__cloudflare-context__")] = { ctx: { waitUntil() {} }, env: { SITE_ADMIN_DB: binding } };

const { NextRequest } = await import("next/server");
const routes = {
  components: (await import("../../app/api/site-admin/components/route.ts")).GET,
  "components/news": (await import("../../app/api/site-admin/components/[name]/route.ts")).GET,
  "pages?drafts=1": (await import("../../app/api/site-admin/pages/route.ts")).GET,
  "posts?drafts=1": (await import("../../app/api/site-admin/posts/route.ts")).GET,
};
const { token } = issueSiteAdminAppToken(ADMIN, { environment: "staging" });
async function read(path) {
  queries = [];
  const request = new NextRequest(`https://staging.example.test/api/site-admin/${path}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const response = await routes[path](request, { params: Promise.resolve({ name: path.split("/")[1] }) });
  assert.equal(response.status, 200, path);
  return { data: (await response.json()).data, queries: queries.length };
}

const repository = createDbDocumentRepository({ executor: createD1Executor(binding) });
const write = (path, content) => repository.writeText(path, content, { expectedVersion: null });

const NEWS = "---\ntitle: News\n---\n\n<NewsEntry entryId=\"news-one\" date=\"2026-08-01\">\nA first update.\n</NewsEntry>\n";
await write("components/news.mdx", NEWS);
await write("pages/notes/hidden.mdx", "---\ntitle: Hidden\ndraft: true\n---\n\nText.\n");
await write("pages/updates.mdx", "---\ntitle: Updates\n---\n\n<NewsBlock limit={3} />\n");
await write("pages/teaching/demo1/2027-winter.mdx", "---\ntitle: Tables\ncourse:\n  code: DEMO 1\n  term: Winter 2027\n  schedule:\n    - date: 2027-01-05\n      topic: Keys\n---\n");
await write("posts/first.mdx", "---\ntitle: First\ndate: 2026-01-02\n---\n\nText.\n");

test("lists hold every document, its title and its version", async () => {
  const pages = await read("pages?drafts=1");
  assert.deepEqual(pages.data.pages.map(({ slug, title, draft }) => [slug, title, draft]).sort(),
    [["notes/hidden", "Hidden", true], ["teaching/demo1/2027-winter", "Tables", false], ["updates", "Updates", false]]);
  // Every term of a course has the same title.
  assert.deepEqual(pages.data.pages.filter((page) => page.course).map(({ slug, course }) => [slug, course]),
    [["teaching/demo1/2027-winter", { code: "DEMO 1", term: "Winter 2027", school: "" }]]);
  const { version } = await repository.readText("pages/updates.mdx");
  assert.equal(pages.data.pages.find(({ slug }) => slug === "updates").version, version);
  // A list that carried every text would be slow again on a slow line.
  assert.ok(pages.data.pages.every((page) => !("source" in page)));
  const posts = await read("posts?drafts=1");
  assert.deepEqual(posts.data.posts.map(({ slug, title }) => [slug, title]), [["first", "First"]]);
  assert.ok(posts.data.posts.every((post) => !("source" in post)));
});

test("a collection comes with its entries, its text and the pages that show it", async () => {
  const { data } = await read("components");
  assert.equal(data.summaries.news.count, 1);
  assert.equal(data.summaries.news.source, NEWS);
  assert.equal(data.summaries.works.count, 0);
  const item = await read("components/news");
  assert.equal(item.data.source, NEWS);
  for (const usage of [data.usage.news, item.data.usage]) {
    assert.deepEqual(usage.map(({ sourcePath }) => sourcePath), ["content/pages/updates.mdx"]);
  }
});

test("more documents do not mean more queries", async () => {
  const count = async () => {
    const counts = {};
    for (const path of Object.keys(routes)) counts[path] = (await read(path)).queries;
    return counts;
  };
  const few = await count();
  for (let index = 0; index < 20; index += 1) {
    await write(`pages/more/page-${index}.mdx`, `---\ntitle: Page ${index}\n---\n\nText.\n`);
    await write(`posts/post-${index}.mdx`, `---\ntitle: Post ${index}\ndate: 2026-02-03\n---\n\nText.\n`);
  }
  assert.equal((await read("pages?drafts=1")).data.count, 23);
  assert.equal((await read("posts?drafts=1")).data.count, 21);
  const many = await count();
  assert.deepEqual(many, few);
  assert.ok(many["pages?drafts=1"] <= 2, `pages: ${many["pages?drafts=1"]} queries`);
  assert.ok(many["posts?drafts=1"] <= 2, `posts: ${many["posts?drafts=1"]} queries`);
  // The four collections, Home, the pages and the posts, one query each.
  assert.ok(many.components <= 8, `components: ${many.components} queries`);
  assert.ok(many["components/news"] <= 5, `components/news: ${many["components/news"]} queries`);
});
