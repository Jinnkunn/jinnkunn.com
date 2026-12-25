// The page, blog and teaching sitemaps list the pages of the active
// publication. Publishing content adds and removes pages without a release of
// the site, and the list compiled into the Worker dates from the last release.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { publicationSnapshot } from "../../lib/shared/publication-snapshot.mjs";
import { STATIC_POLICY_PATH } from "../../lib/shared/static-release.ts";
import { datePublishedFiles, materializePublicationSnapshot } from "../../scripts/_lib/publication-snapshot-files.mjs";
import { buildContentIndexes } from "../../scripts/build/prebuild.mjs";
import { ORIGIN, SECTIONS, nextServer, paths, sitemapPath, urls, useEdgeCache, useSite } from "../helpers/published-sitemap.mjs";
import { importServerModule } from "../helpers/server-module-hooks.mjs";
import { signInToStaging } from "../helpers/staging-visitor.mjs";

const REPO = new URL("../../", import.meta.url);
/** What this checkout would compile into a Worker: the pages of the last release. */
const compiled = JSON.parse(fs.readFileSync(new URL("content/generated/content-routes.json", REPO), "utf8"));
const compiledBaseline = JSON.parse(fs.readFileSync(new URL("content/generated/publication-baseline.json", REPO), "utf8"));

const day = (n) => new Date(Date.UTC(2026, 10, n, 12)).toISOString();
const mdx = (title, frontmatter = "") => `---\ntitle: ${title}\n${frontmatter}---\n\nText.\n`;
const HOME = JSON.stringify({ title: "Home", bodyMdx: "Hello." });
const item = (routePath, kind = "page") => ({ id: routePath, title: routePath, routePath, kind, text: "" });
const built = (routePath, lastmod) => ({ routePath, kind: "page", draft: false, protected: false, lastmod });
const listed = async (response) => urls(await response.text());

/**
 * Publishes these files as a content publication does: it writes them out,
 * gives each the time it was saved, and lets the build list the pages and date
 * them. The Worker, and what is compiled into it, stay as they are.
 */
function publishContent(t, site, sources, savedOn = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "published-sitemaps-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "content"));
  const baseline = publicationSnapshot(sources);
  materializePublicationSnapshot(root, baseline);
  datePublishedFiles(root, baseline, Object.entries(savedOn).map(([rel_path, on]) => ({
    rel_path, sha: createHash("sha1").update(sources[rel_path]).digest("hex"), updated_at: Date.parse(day(on)),
  })));
  const { routes, searchIndex } = buildContentIndexes(root);
  return site.publish({ index: searchIndex, built: routes, sources });
}

test("published sitemaps: a page published since the release is listed, and one taken down is not", async (t) => {
  const site = useSite(t);
  const first = {
    "home.json": HOME,
    "pages/bio.mdx": mdx("Bio"),
    "pages/teaching.mdx": mdx("Teaching"),
    "pages/teaching/old-course.mdx": mdx("Old course"),
    "posts/first.mdx": mdx("First", "date: 2026-10-01\n"),
  };
  publishContent(t, site, first, { "home.json": 3, "pages/bio.mdx": 5, "pages/teaching.mdx": 6, "pages/teaching/old-course.mdx": 7 });
  assert.deepEqual(await listed(await site.render("pages")), [
    { path: "/", lastmod: day(3) },
    { path: "/bio", lastmod: day(5) },
    // Not content: nothing says when these change.
    { path: "/calendar", lastmod: null },
    { path: "/sitemap", lastmod: null },
  ]);
  assert.deepEqual(await listed(await site.render("blog")), [
    { path: "/blog", lastmod: "2026-10-01T00:00:00.000Z" },
    { path: "/blog/first", lastmod: "2026-10-01T00:00:00.000Z" },
  ]);
  assert.deepEqual(await listed(await site.render("teaching")), [
    { path: "/teaching", lastmod: day(6) },
    { path: "/teaching/old-course", lastmod: day(7) },
  ]);
  // The Worker was compiled with other pages. They are not what is published.
  assert.ok(compiled.some(({ routePath, draft }) => routePath === "/works" && !draft));

  // The site owner publishes again. Nothing is built or released for the Worker.
  const takenDown = ["pages/bio.mdx", "pages/teaching/old-course.mdx", "posts/first.mdx"];
  const kept = Object.fromEntries(Object.entries(first).filter(([file]) => !takenDown.includes(file)));
  publishContent(t, site, {
    ...kept,
    "pages/talks.mdx": mdx("Talks"),
    "pages/teaching/new-course.mdx": mdx("New course"),
    "posts/second.mdx": mdx("Second", "date: 2026-11-20\n"),
  }, { "home.json": 3, "pages/talks.mdx": 21, "pages/teaching.mdx": 6, "pages/teaching/new-course.mdx": 22 });
  assert.deepEqual(await listed(await site.render("pages")), [
    { path: "/", lastmod: day(3) },
    { path: "/calendar", lastmod: null },
    { path: "/sitemap", lastmod: null },
    { path: "/talks", lastmod: day(21) },
  ]);
  assert.deepEqual(await listed(await site.render("blog")), [
    { path: "/blog", lastmod: "2026-11-20T00:00:00.000Z" },
    { path: "/blog/second", lastmod: "2026-11-20T00:00:00.000Z" },
  ]);
  assert.deepEqual(await listed(await site.render("teaching")), [
    { path: "/teaching", lastmod: day(6) },
    { path: "/teaching/new-course", lastmod: day(22) },
  ]);
});

test("published sitemaps: a draft, a page behind a password and a page the settings hide stay out", async (t) => {
  const site = useSite(t);
  const rule = { id: "rule", path: "/private", mode: "prefix", token: "test", auth: "password" };
  const sources = {
    "home.json": HOME,
    "pages/bio.mdx": mdx("Bio"),
    "pages/unfinished.mdx": mdx("Unfinished", "draft: true\n"),
    "pages/private.mdx": mdx("Private"),
    "pages/private/notes.mdx": mdx("Notes"),
    "pages/hidden.mdx": mdx("Hidden"),
    "pages/hidden/inside.mdx": mdx("Inside"),
    "posts/unfinished-post.mdx": mdx("Unfinished post", "date: 2026-11-02\ndraft: true\n"),
    "filesystem/protected-routes.json": JSON.stringify([rule]),
    "filesystem/site-config.json": JSON.stringify({ content: { sitemapExcludes: ["/hidden"] } }),
  };
  publishContent(t, site, sources);
  assert.deepEqual(await paths(await site.render("pages")), ["/", "/bio", "/calendar", "/sitemap"]);
  // A draft does not date the list of posts either.
  assert.deepEqual(await listed(await site.render("blog")), [{ path: "/blog", lastmod: null }]);

  // The rule and the setting are part of what is published. Once the site owner
  // publishes without them, the pages are listed, with no release in between.
  publishContent(t, site, {
    ...sources,
    "pages/unfinished.mdx": mdx("Finished"),
    "filesystem/protected-routes.json": "[]",
    "filesystem/site-config.json": "{}",
  });
  assert.deepEqual(await paths(await site.render("pages")), [
    "/", "/bio", "/calendar", "/hidden", "/hidden/inside", "/private", "/private/notes", "/sitemap", "/unfinished",
  ]);
});

test("published sitemaps: the published rules and settings apply to every page of the publication", async (t) => {
  const { publish, render } = useSite(t);
  const deep = "/teaching/2026/fall/course/week/one";
  // Addresses that are never listed, whatever is published at them.
  const never = ["/auth", "/site-admin", "/site-admin/pages", "/api/search", `/${"0123456789abcdef".repeat(2)}`];
  const index = [item("/members"), item("/members/area"), item("/teaching"), item("/teaching/archive"), item(deep), ...never.map((at) => item(at))];
  // The build leaves a page behind a password out of its search index. The
  // sitemap asks the rules itself, as it did before it read a publication.
  publish({ index, sources: {
    "filesystem/protected-routes.json": JSON.stringify([{ id: "rule", path: "/members", mode: "prefix", token: "test", auth: "github" }]),
  } });
  assert.deepEqual(await paths(await render("pages")), ["/", "/calendar", "/sitemap"]);
  // Very deep teaching pages are left out unless the settings say otherwise.
  assert.deepEqual(await paths(await render("teaching")), ["/teaching", "/teaching/archive"]);
  publish({ index, sources: { "filesystem/site-config.json": JSON.stringify({ content: { sitemapAutoExclude: { enabled: false } } }) } });
  assert.deepEqual(await paths(await render("teaching")), ["/teaching", deep, "/teaching/archive"]);
  assert.deepEqual(await paths(await render("pages")), ["/", "/calendar", "/members", "/members/area", "/sitemap"]);

  // An older setting names a page by its id. The Teaching page has had this one
  // since it was imported, and the pages below it are found through it.
  const manifest = JSON.parse(fs.readFileSync(new URL("content/generated/routes-manifest.json", REPO), "utf8"));
  const teaching = manifest.find(({ routePath }) => routePath === "/teaching").id;
  publish({ index, sources: { "filesystem/site-config.json": JSON.stringify({ content: { sitemapExcludes: [teaching] } }) } });
  assert.deepEqual(await paths(await render("teaching")), []);
});

test("published sitemaps: a page has the date its publication stored, or none", async (t) => {
  const { publish, render } = useSite(t);
  const index = [item("/chen"), item("/blog/older", "post"), item("/blog/newer", "post"), item("/teaching")];
  const rows = [built("/chen", day(4)), built("/blog/older", day(2)), built("/blog/newer", day(9)), built("/teaching", null)];
  const sha = publish({ index, built: rows });
  assert.deepEqual(await listed(await render("pages")), [
    { path: "/", lastmod: null },
    { path: "/calendar", lastmod: null },
    { path: "/chen", lastmod: day(4) },
    { path: "/sitemap", lastmod: null },
  ]);
  // The list of posts changes when its newest post does.
  assert.deepEqual(await listed(await render("blog")), [
    { path: "/blog", lastmod: day(9) },
    { path: "/blog/newer", lastmod: day(9) },
    { path: "/blog/older", lastmod: day(2) },
  ]);
  assert.deepEqual(await listed(await render("teaching")), [{ path: "/teaching", lastmod: null }]);

  // A publication made before dates were stored still lists its pages. The date
  // compiled into the Worker for the same address is of another text.
  assert.ok(compiled.find(({ routePath }) => routePath === "/chen").lastmod);
  publish({ index });
  assert.deepEqual((await listed(await render("pages"))).find(({ path: at }) => at === "/chen"), { path: "/chen", lastmod: null });
  assert.deepEqual(await listed(await render("blog")), [
    { path: "/blog", lastmod: null },
    { path: "/blog/newer", lastmod: null },
    { path: "/blog/older", lastmod: null },
  ]);

  // Dates that were computed for other content say nothing about this one.
  publish({ index, dates: { version: 1, snapshotSha: sha, lastmod: { "/chen": day(4) } } });
  assert.deepEqual((await listed(await render("pages"))).find(({ path: at }) => at === "/chen"), { path: "/chen", lastmod: null });
});

test("published sitemaps: answer as before, and say which publication they list", async (t) => {
  const { publish, render } = useSite(t);
  const sha = publish({ index: [item("/bio"), item("/blog/post", "post"), item("/teaching"), item("/publications")] });
  for (const section of SECTIONS) {
    const response = await render(section);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/xml; charset=utf-8");
    assert.equal(response.headers.get("cache-control"), "public, max-age=3600, stale-while-revalidate=86400");
    assert.equal(response.headers.get("x-publication-snapshot"), sha);
    const xml = await response.text();
    assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/);
    assert.ok(urls(xml).length > 0, `${section} lists nothing`);
    assert.ok(xml.includes(`<loc>${ORIGIN}/`));
  }
});

test("published sitemaps: without the active publication there is no sitemap, never the compiled list", async (t) => {
  const { db, env, publish, render, visit } = useSite(t);
  // Nothing has been published for this Worker.
  for (const section of SECTIONS) await assert.rejects(render(section), /Active published sitemap is unavailable/);
  // The Worker does not even ask Next.js.
  for (const section of SECTIONS) assert.equal((await visit(sitemapPath(section))).status, 503);

  // A publication that cannot say which pages it has.
  publish({ index: [item("/bio")] });
  db.prepare("UPDATE static_shell_overlay_versions SET body = json_remove(body, '$.search') WHERE asset_path = '/__admin/publication-baseline.json'").run();
  await assert.rejects(render("pages"), /Published search is unavailable/);

  const database = env.SITE_ADMIN_DB;
  env.SITE_ADMIN_DB = { prepare: () => { throw new Error("database is down"); } };
  await assert.rejects(render("pages"), /database is down/);
  delete env.SITE_ADMIN_DB;
  await assert.rejects(render("pages"), /Content database is unavailable/);
  env.SITE_ADMIN_DB = database;
});

test("published sitemaps: without a publication store the pages are those of the build", async (t) => {
  const { getSitemapSectionUrls } = await importServerModule("lib/server/sitemap-routes.ts");
  const context = Symbol.for("__cloudflare-context__");
  t.after(() => {
    delete process.env.SITE_ADMIN_STORAGE;
    delete globalThis[context];
  });
  const expectBuild = async () => {
    for (const section of SECTIONS.filter((name) => name !== "publications")) {
      const response = await nextServer(new Request(`${ORIGIN}${sitemapPath(section)}`));
      assert.equal(response.headers.get("x-publication-snapshot"), compiledBaseline.sha);
      assert.equal(response.headers.get("cache-control"), "public, max-age=3600, stale-while-revalidate=86400");
      const expected = getSitemapSectionUrls(section).map(({ routePath, lastmod }) => ({ path: routePath, lastmod: lastmod ?? null }));
      assert.ok(expected.length > 1);
      assert.deepEqual(await listed(response), expected);
    }
  };
  // Local development and `next start`: content is read from files.
  assert.equal(process.env.SITE_ADMIN_STORAGE, undefined);
  await expectBuild();
  assert.ok((await paths(await nextServer(new Request(`${ORIGIN}/sitemap-pages.xml`)))).includes("/works"));

  // A local database that nothing was ever published to, and a Worker that does
  // not serve publications.
  process.env.SITE_ADMIN_STORAGE = "db";
  globalThis[context] = { env: { SITE_ADMIN_DB: { prepare: () => { throw new Error("no such table: static_shell_overlays"); } } } };
  await expectBuild();
});

test("published sitemaps: a new publication replaces the stored copy at once", async (t) => {
  const site = useSite(t);
  useEdgeCache(t);
  for (const [section, before, after] of [
    ["pages", "/bio", "/talks"],
    ["blog", "/blog/first", "/blog/second"],
    ["teaching", "/teaching/old-course", "/teaching/new-course"],
  ]) {
    const visit = async () => {
      const response = await site.visit(sitemapPath(section));
      return { cache: response.headers.get("x-edge-cache"), has: (await paths(response)).filter((at) => at === before || at === after) };
    };
    site.publish({ index: [item(before)] });
    assert.deepEqual(await visit(), { cache: "MISS", has: [before] }, section);
    assert.deepEqual(await visit(), { cache: "HIT", has: [before] }, section);
    site.publish({ index: [item(after)] });
    assert.deepEqual(await visit(), { cache: "MISS", has: [after] }, section);

    // Next.js still renders the older list while the next publication starts.
    const older = await site.render(section);
    globalThis.nextServer = async () => older.clone();
    site.publish({ index: [item(before), item(after)] });
    assert.equal((await visit()).cache, null, "an older list is not stored for the new publication");
    globalThis.nextServer = nextServer;
    assert.deepEqual(await visit(), { cache: "MISS", has: [before, after].sort() }, section);
  }
});

test("published sitemaps: staging lists its pages for a signed-in visitor only", async (t) => {
  const site = useSite(t);
  useEdgeCache(t);
  // Pages that staging has published and production has not.
  site.publish({ index: [item("/bio"), item("/blog/first", "post"), item("/teaching"), item("/publications")] });
  const asked = [];
  globalThis.nextServer = (request) => {
    asked.push(new URL(request.url).pathname);
    return nextServer(request);
  };
  const addresses = ["/sitemap.xml", ...SECTIONS.map(sitemapPath)];

  // Without the staging setting this is production: everyone reads them, and
  // the Worker keeps a copy.
  for (const section of SECTIONS) {
    const first = await site.visit(sitemapPath(section));
    assert.equal(first.status, 200, section);
    assert.equal(first.headers.get("cache-control"), "public, max-age=3600, stale-while-revalidate=86400", section);
    assert.equal(first.headers.get("x-edge-cache"), "MISS", section);
    assert.ok((await paths(first)).length > 0, section);
    assert.equal((await site.visit(sitemapPath(section))).headers.get("x-edge-cache"), "HIT", section);
  }
  assert.ok((await paths(await site.visit("/sitemap-pages.xml"))).includes("/bio"));

  const cookie = await signInToStaging(site.env);
  asked.length = 0;
  for (const method of ["GET", "HEAD"]) {
    for (const address of [...addresses, "/%73itemap-pages.xml", "/api/auth/%2e%2e/%2e%2e/sitemap-pages.xml"]) {
      const response = await site.visit(address, { method });
      assert.equal(response.status, 302, `${method} ${address}`);
      const signIn = new URL(response.headers.get("location"));
      assert.equal(signIn.origin + signIn.pathname, `${ORIGIN}/api/auth/signin`, address);
      assert.equal(response.headers.get("cache-control"), "private, no-store", address);
      // Neither the list nor the copy that the Worker kept.
      assert.equal(response.headers.get("x-edge-cache"), null, address);
      assert.equal(response.headers.get("x-publication-snapshot"), null, address);
      assert.equal(await response.text(), "", address);
    }
  }
  assert.equal(new URL((await site.visit("/sitemap-pages.xml")).headers.get("location")).searchParams.get("callbackUrl"), "/sitemap-pages.xml");
  assert.deepEqual(asked, [], "Next.js is not asked for a visitor who is not signed in.");

  // Signed in, a sitemap is what it was before: the list, for this visitor only.
  for (const section of SECTIONS) {
    const response = await site.visit(sitemapPath(section), { headers: { cookie } });
    assert.equal(response.status, 200, section);
    assert.equal(response.headers.get("content-type"), "application/xml; charset=utf-8", section);
    assert.equal(response.headers.get("cache-control"), "private, no-store", section);
    assert.equal(response.headers.get("x-edge-cache"), null, section);
    assert.deepEqual(await paths(response), await paths(await site.render(section)), section);
  }
  assert.deepEqual(asked, SECTIONS.map(sitemapPath));
});

test("published sitemaps: the /sitemap page is the one stored with the active publication", async (t) => {
  const { env, publish, visit } = useSite(t);
  const html = (...pages) => `<!doctype html><main>${pages.map((at) => `<a href="${at}">${at}</a>`).join("")}</main>`;
  // The build has a /sitemap page of its own, made from the pages of the release.
  env.ASSETS = { fetch: async (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === STATIC_POLICY_PATH) return Response.json({ rules: [] });
    return pathname === "/__static/sitemap.html" ? new Response(html("/works")) : new Response(null, { status: 404 });
  } };
  const first = publish({ files: { "/__static/sitemap.html": html("/bio") } });
  let response = await visit("/sitemap");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-static-overlay"), "1");
  assert.equal(response.headers.get("x-publication-snapshot"), first);
  assert.equal(await response.text(), html("/bio"));

  // Every publication builds the page again from its own pages.
  const second = publish({ files: { "/__static/sitemap.html": html("/talks") } });
  response = await visit("/sitemap");
  assert.equal(response.headers.get("x-publication-snapshot"), second);
  assert.equal(await response.text(), html("/talks"));

  // A publication without the page does not fall back to the build's copy.
  publish();
  response = await visit("/sitemap");
  assert.equal(response.status, 404);
  assert.doesNotMatch(await response.text(), /works/);
});
