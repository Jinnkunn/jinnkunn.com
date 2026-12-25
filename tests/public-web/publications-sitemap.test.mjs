// /sitemap-publications.xml lists the papers of the active publication, because
// publishing content adds papers without a new release of the site.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { nextServer, paths, sitemapPath, urls, useEdgeCache, useSite } from "../helpers/published-sitemap.mjs";

const URL_ = sitemapPath("publications");
const listItem = (...routes) => ({
  id: "publications", title: "Publications", routePath: "/publications", kind: "page", text: "",
  publications: routes.map((route, index) => ({ anchor: `paper-${index}`, title: `Paper ${index}`, year: "2026", text: "", ...(route ? { route } : {}) })),
});
const WRITTEN = { id: "written", title: "Paper 1", routePath: "/publications/written", kind: "page", text: "" };
const BIO = { id: "bio", title: "BIO", routePath: "/bio", kind: "page", text: "" };

test("publications sitemap: has every paper page of the active publication", async (t) => {
  const { publish, render } = useSite(t);
  const WHEN = "2026-11-07T12:00:00.000Z";
  const built = (routePath, lastmod) => ({ routePath, kind: "page", draft: false, protected: false, lastmod });
  const sha = publish({
    index: [listItem("/publications/published-after-the-release", "/publications/written", undefined), WRITTEN, BIO],
    built: [built("/publications", WHEN), built("/publications/published-after-the-release", null), built("/publications/written", WHEN)],
  });
  const response = await render("publications");
  assert.equal(response.headers.get("x-publication-snapshot"), sha);
  assert.match(response.headers.get("content-type"), /xml/);
  assert.deepEqual(urls(await response.text()), [
    { path: "/publications", lastmod: WHEN },
    // Nothing records when a generated page changed, so it claims no date.
    { path: "/publications/published-after-the-release", lastmod: null },
    { path: "/publications/written", lastmod: WHEN },
  ]);
  publish({ index: [BIO] });
  assert.deepEqual(await paths(await render("publications")), [], "nothing is left when /publications is not public");
});

test("publications sitemap: leaves out what a published rule protects or the published settings exclude", async (t) => {
  const { publish, render } = useSite(t);
  const rules = (...protectedPaths) => JSON.stringify(protectedPaths.map((route, index) => (
    { id: `rule-${index}`, path: route, mode: "exact", token: "test", auth: "password" })));
  const settings = (...sitemapExcludes) => JSON.stringify({ content: { sitemapExcludes } });
  const index = [listItem("/publications/protected", "/publications/excluded", "/publications/open")];
  publish({ index, sources: {
    "filesystem/protected-routes.json": rules("/publications/protected"),
    "filesystem/site-config.json": settings("/publications/excluded"),
  } });
  assert.deepEqual(await paths(await render("publications")), ["/publications", "/publications/open"]);

  // The settings compiled into the Worker are those of the last release.
  // Whoever published since then may have changed them.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "publications-sitemap-"));
  const cwd = process.cwd();
  t.after(() => {
    process.chdir(cwd);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const compiled = path.join(root, "content/filesystem");
  fs.mkdirSync(compiled, { recursive: true });
  fs.writeFileSync(path.join(compiled, "protected-routes.json"), rules("/publications/protected"));
  fs.writeFileSync(path.join(compiled, "site-config.json"), settings("/publications/excluded"));
  process.chdir(root);
  publish({ index, sources: { "filesystem/site-config.json": settings("/publications/open") } });
  assert.deepEqual(await paths(await render("publications")),
    ["/publications", "/publications/excluded", "/publications/protected"]);
});

test("publications sitemap: a database error is not hidden behind an older list", async (t) => {
  const { env, render } = useSite(t);
  await assert.rejects(render("publications"), /unavailable/);
  env.SITE_ADMIN_DB = { prepare: () => { throw new Error("database is down"); } };
  await assert.rejects(render("publications"), /database is down/);
});

test("publications sitemap: a new publication replaces the stored copy at once", async (t) => {
  const site = useSite(t);
  const { publish, render } = site;
  useEdgeCache(t);
  const visit = async () => {
    const response = await site.visit(URL_);
    return { cache: response.headers.get("x-edge-cache"), paths: await paths(response) };
  };
  publish({ index: [listItem("/publications/first")] });
  assert.deepEqual(await visit(), { cache: "MISS", paths: ["/publications", "/publications/first"] });
  assert.equal((await visit()).cache, "HIT");
  publish({ index: [listItem("/publications/first", "/publications/second")] });
  assert.deepEqual(await visit(), { cache: "MISS", paths: ["/publications", "/publications/first", "/publications/second"] });

  // Next.js still renders the older list while the next publication starts.
  const older = await render("publications");
  globalThis.nextServer = async () => older.clone();
  publish({ index: [listItem("/publications/first", "/publications/second", "/publications/third")] });
  assert.equal((await visit()).cache, null, "an older list is not stored for the new publication");
  globalThis.nextServer = nextServer;
  assert.equal((await visit()).paths.length, 4);
});
