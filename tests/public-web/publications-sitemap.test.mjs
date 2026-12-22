// /sitemap-publications.xml lists the papers of the active publication, because
// publishing content adds papers without a new release of the site.

import assert from "node:assert/strict";
import fs from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { PUBLICATION_BASELINE_PATH, publicationSearchSnapshot, publicationSnapshot } from "../../lib/shared/publication-snapshot.mjs";
import { STATIC_POLICY_PATH } from "../../lib/shared/static-release.ts";
import { registerNextModuleHooks } from "../helpers/next-module-hooks.mjs";
import { importServerModule, registerServerModuleHooks } from "../helpers/server-module-hooks.mjs";

registerNextModuleHooks();
registerServerModuleHooks();
// Registered last, so it is asked first and a Worker built earlier is not loaded.
registerHooks({
  resolve(specifier, context, nextResolve) {
    // Next.js as the Worker calls it. Here it answers with the real route.
    if (specifier === "../.open-next/worker.js") {
      return { url: "data:text/javascript,export default { fetch: (request) => globalThis.nextServer(request) };", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
const { GET } = await importServerModule("app/sitemap-publications.xml/route.ts");
const { default: worker } = await importServerModule("cloudflare/worker-entry.mjs");

const URL_ = "https://site.example.test/sitemap-publications.xml";
const listItem = (...routes) => ({
  id: "publications", title: "Publications", routePath: "/publications", kind: "page", text: "",
  publications: routes.map((route, index) => ({ anchor: `paper-${index}`, title: `Paper ${index}`, year: "2026", text: "", ...(route ? { route } : {}) })),
});
const WRITTEN = { id: "written", title: "Paper 1", routePath: "/publications/written", kind: "page", text: "" };
const BIO = { id: "bio", title: "BIO", routePath: "/bio", kind: "page", text: "" };

/** The live site: a Worker, its database, and a content publication. */
function useSite(t) {
  const db = new DatabaseSync(":memory:");
  for (const file of ["004_static_shell_overlays.sql", "010_static_shell_overlay_active.sql"]) {
    db.exec(fs.readFileSync(new URL(`../../migrations/${file}`, import.meta.url), "utf8"));
  }
  const statement = (sql, params = []) => ({
    bind: (...values) => statement(sql, values),
    first: async () => db.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...params) }),
  });
  const env = {
    STATIC_SHELL_OVERLAY: "1",
    SITE_WORKER_VERSION: { id: "worker" },
    SITE_ADMIN_DB: { prepare: (sql) => statement(sql) },
    ASSETS: { fetch: async (request) => new URL(request.url).pathname === STATIC_POLICY_PATH
      ? Response.json({ rules: [] }) : new Response(null, { status: 404 }) },
  };
  const context = Symbol.for("__cloudflare-context__");
  globalThis[context] = { env };
  process.env.SITE_ADMIN_STORAGE = "db";
  t.after(() => {
    delete globalThis[context];
    delete process.env.SITE_ADMIN_STORAGE;
    db.close();
  });
  let count = 0;
  const publish = (...index) => {
    const id = `publication-${(count += 1)}`;
    const baseline = publicationSnapshot({ "components/publications.mdx": id });
    const insert = db.prepare(`INSERT INTO static_shell_overlay_versions
      (snapshot_id, asset_path, body, content_type, content_sha, updated_at) VALUES (?, ?, ?, 'text/plain', '', 1)`);
    insert.run(id, STATIC_POLICY_PATH, JSON.stringify({ rules: [] }));
    insert.run(id, PUBLICATION_BASELINE_PATH, JSON.stringify({ ...baseline, search: publicationSearchSnapshot(baseline, index) }));
    insert.run(id, "/__static/content-overlay-status.json", JSON.stringify({ publicationSnapshotSha: baseline.sha }));
    db.prepare("INSERT OR REPLACE INTO static_shell_overlay_active VALUES ('worker', ?, NULL, 1)").run(id);
    return baseline.sha;
  };
  return { env, publish };
}

function urls(xml) {
  return [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map(([, url]) => ({
    path: new URL(/<loc>(.*?)<\/loc>/.exec(url)[1]).pathname,
    dated: url.includes("<lastmod>"),
  }));
}
const paths = async (response) => urls(await response.text()).map((url) => url.path);

test("publications sitemap: has every paper page of the active publication", async (t) => {
  const { publish } = useSite(t);
  const sha = publish(listItem("/publications/published-after-the-release", "/publications/written", undefined), WRITTEN, BIO);
  const response = await GET(new Request(URL_));
  assert.equal(response.headers.get("x-publication-snapshot"), sha);
  assert.match(response.headers.get("content-type"), /xml/);
  assert.deepEqual(urls(await response.text()).filter(({ path }) => path !== "/publications"), [
    // Nothing records when a generated page changed, so it claims no date.
    { path: "/publications/published-after-the-release", dated: false },
    { path: "/publications/written", dated: false },
  ]);
  publish(BIO);
  assert.deepEqual(await paths(await GET(new Request(URL_))), [], "nothing is left when /publications is not public");
});

test("publications sitemap: leaves out what a rule protects or the settings exclude", async (t) => {
  const { publish } = useSite(t);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "publications-sitemap-"));
  const cwd = process.cwd();
  t.after(() => {
    process.chdir(cwd);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const settings = path.join(root, "content/filesystem");
  fs.mkdirSync(settings, { recursive: true });
  fs.writeFileSync(path.join(settings, "protected-routes.json"), JSON.stringify([
    { id: "rule", path: "/publications/protected", mode: "exact", token: "test", auth: "password" },
  ]));
  fs.writeFileSync(path.join(settings, "site-config.json"), JSON.stringify({ content: { sitemapExcludes: ["/publications/excluded"] } }));
  process.chdir(root);
  publish(listItem("/publications/protected", "/publications/excluded", "/publications/open"));
  assert.deepEqual(await paths(await GET(new Request(URL_))), ["/publications", "/publications/open"]);
});

test("publications sitemap: a database error is not hidden behind an older list", async (t) => {
  const { env } = useSite(t);
  await assert.rejects(GET(new Request(URL_)), /unavailable/);
  env.SITE_ADMIN_DB = { prepare: () => { throw new Error("database is down"); } };
  await assert.rejects(GET(new Request(URL_)), /database is down/);
});

test("publications sitemap: a new publication replaces the stored copy at once", async (t) => {
  const { env, publish } = useSite(t);
  const stored = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "caches");
  Object.defineProperty(globalThis, "caches", { configurable: true, value: { default: {
    match: async (request) => stored.get(request.url)?.clone(),
    put: async (request, response) => void stored.set(request.url, response),
  } } });
  globalThis.nextServer = GET;
  t.after(() => {
    delete globalThis.nextServer;
    if (previous) Object.defineProperty(globalThis, "caches", previous);
    else delete globalThis.caches;
  });
  const visit = async () => {
    const waiting = [];
    const response = await worker.fetch(new Request(URL_), env, { waitUntil: (promise) => waiting.push(promise) });
    await Promise.all(waiting);
    return { cache: response.headers.get("x-edge-cache"), paths: await paths(response) };
  };
  publish(listItem("/publications/first"));
  assert.deepEqual(await visit(), { cache: "MISS", paths: ["/publications", "/publications/first"] });
  assert.equal((await visit()).cache, "HIT");
  publish(listItem("/publications/first", "/publications/second"));
  assert.deepEqual(await visit(), { cache: "MISS", paths: ["/publications", "/publications/first", "/publications/second"] });

  // Next.js still renders the older list while the next publication starts.
  const older = await GET(new Request(URL_));
  globalThis.nextServer = async () => older.clone();
  publish(listItem("/publications/first", "/publications/second", "/publications/third"));
  assert.equal((await visit()).cache, null, "an older list is not stored for the new publication");
  globalThis.nextServer = GET;
  assert.equal((await visit()).paths.length, 4);
});
