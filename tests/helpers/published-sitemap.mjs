// A site whose sitemaps are made from a publication: the Worker, its database,
// and Next.js answering with the real sitemap routes.

import { createHash } from "node:crypto";
import fs from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";

import { PUBLICATION_BASELINE_PATH, publicationSearchSnapshot, publicationSnapshot } from "../../lib/shared/publication-snapshot.mjs";
import { publicationPageDates } from "../../lib/shared/publication-sitemap.ts";
import { STATIC_POLICY_PATH } from "../../lib/shared/static-release.ts";
import { registerNextModuleHooks } from "./next-module-hooks.mjs";
import { importServerModule, registerServerModuleHooks } from "./server-module-hooks.mjs";

registerNextModuleHooks();
registerServerModuleHooks();
// Registered last, so it is asked first and a Worker built earlier is not loaded.
registerHooks({
  resolve(specifier, context, nextResolve) {
    // Next.js as the Worker calls it. Here it answers with the real routes.
    if (specifier === "../.open-next/worker.js") {
      return { url: "data:text/javascript,export default { fetch: (request) => globalThis.nextServer(request) };", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

export const ORIGIN = "https://site.example.test";
export const SECTIONS = ["pages", "blog", "publications", "teaching"];
export const sitemapPath = (section) => `/sitemap-${section}.xml`;

const routes = new Map();
for (const section of SECTIONS) {
  routes.set(sitemapPath(section), (await importServerModule(`app${sitemapPath(section)}/route.ts`)).GET);
}
const { default: worker } = await importServerModule("cloudflare/worker-entry.mjs");
const CONTEXT = Symbol.for("__cloudflare-context__");

/** Next.js with the four sitemaps, and nothing else. */
export const nextServer = (request) => {
  const route = routes.get(new URL(request.url).pathname);
  return route ? route(request) : new Response("Next.js", { status: 404 });
};

/** The live site: a Worker, its database, and the content it has published. */
export function useSite(t) {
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
  globalThis[CONTEXT] = { env };
  globalThis.nextServer = nextServer;
  process.env.SITE_ADMIN_STORAGE = "db";
  t.after(() => {
    delete globalThis[CONTEXT];
    delete globalThis.nextServer;
    delete process.env.SITE_ADMIN_STORAGE;
    db.close();
  });

  let count = 0;
  /**
   * Publishes content, as a content publication or a release does, and returns
   * the identity of what was published.
   *
   *   index    the search index of the build: one item for each public page
   *   built    the rows of that build's content-routes.json. A publisher that
   *            gave the content files their save times stores their dates.
   *   dates    in place of `built`, the stored dates as they are
   *   sources  published source files, such as the settings
   *   files    stored pages, by their path in the publication
   */
  const publish = ({ index = [], built, dates, sources = {}, files = {} } = {}) => {
    const id = `publication-${(count += 1)}`;
    const baseline = publicationSnapshot({ "components/publications.mdx": id, ...sources });
    const insert = db.prepare(`INSERT INTO static_shell_overlay_versions
      (snapshot_id, asset_path, body, content_type, content_sha, updated_at) VALUES (?, ?, ?, 'text/html; charset=utf-8', ?, 1)`);
    for (const [assetPath, body] of Object.entries({
      [STATIC_POLICY_PATH]: JSON.stringify({ rules: [] }),
      [PUBLICATION_BASELINE_PATH]: JSON.stringify({
        ...baseline,
        search: publicationSearchSnapshot(baseline, index),
        ...(built && { sitemap: publicationPageDates(baseline, built) }),
        ...(dates && { sitemap: dates }),
      }),
      "/__static/content-overlay-status.json": JSON.stringify({ publicationSnapshotSha: baseline.sha }),
      ...files,
    })) insert.run(id, assetPath, body, createHash("sha1").update(body).digest("hex"));
    db.prepare("INSERT OR REPLACE INTO static_shell_overlay_active VALUES ('worker', ?, NULL, 1)").run(id);
    return baseline.sha;
  };

  /** What Next.js renders for a sitemap. */
  const render = (section) => routes.get(sitemapPath(section))(new Request(`${ORIGIN}${sitemapPath(section)}`));
  /** What a visitor gets, through the Worker and what it has stored. */
  const visit = async (path, init) => {
    const waiting = [];
    const response = await worker.fetch(new Request(`${ORIGIN}${path}`, init), env, { waitUntil: (promise) => waiting.push(promise) });
    await Promise.all(waiting);
    return response;
  };
  return { db, env, publish, render, visit };
}

/** A Worker cache for the length of a test: what `caches.default` is in production. */
export function useEdgeCache(t) {
  const stored = new Map();
  const previous = Object.getOwnPropertyDescriptor(globalThis, "caches");
  Object.defineProperty(globalThis, "caches", { configurable: true, value: { default: {
    match: async (request) => stored.get(request.url)?.clone(),
    put: async (request, response) => void stored.set(request.url, response),
  } } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, "caches", previous);
    else delete globalThis.caches;
  });
  return stored;
}

/** The pages a sitemap lists, in its order, each with the date it gives or null. */
export function urls(xml) {
  return [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map(([, url]) => ({
    path: new URL(/<loc>(.*?)<\/loc>/.exec(url)[1]).pathname,
    lastmod: /<lastmod>(.*?)<\/lastmod>/.exec(url)?.[1] ?? null,
  }));
}

export const paths = async (response) => urls(await response.text()).map((url) => url.path);
