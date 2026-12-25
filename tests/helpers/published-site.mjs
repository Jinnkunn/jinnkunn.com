import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";

import { PUBLICATION_BASELINE_PATH, publicationSnapshot } from "../../lib/shared/publication-snapshot.mjs";
import { STATIC_POLICY_PATH } from "../../lib/shared/static-release.ts";
import { registerServerModuleHooks } from "./server-module-hooks.mjs";

// The built Next.js server, which the Worker calls for everything it does not
// answer itself. Here it only reports that it was reached, unless a test says
// what Next.js answers.
const NEXT_SERVER = `data:text/javascript,export default {
  fetch: async (request) => (globalThis.nextServer || (() => new Response("Next.js", { status: 404 })))(request),
};`;

registerServerModuleHooks();
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "../.open-next/worker.js") return { url: NEXT_SERVER, shortCircuit: true };
    return nextResolve(specifier === "next/navigation" ? "next/navigation.js" : specifier, context);
  },
  // Next imports JSON without the attribute that Node asks for.
  load(url, context, nextLoad) {
    const isJson = url.endsWith(".json");
    return nextLoad(url, isJson ? { ...context, importAttributes: { type: "json" } } : context);
  },
});
const { default: worker } = await import("../../cloudflare/worker-entry.mjs");

export const ORIGIN = "https://site.example.test";
export const SECRET = "fixture-secret";

export const reachedNext = async (response) => response.status === 404 && (await response.text()) === "Next.js";

/**
 * A site with one publication, and what a visitor gets from it. `next` is what
 * Next.js answers a request with, where a test needs more than "it was reached".
 */
export function publishedSite(t, { sources = {}, rules = [], bundledRules = [], workerVersion = "worker", next } = {}) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  if (next) {
    globalThis.nextServer = next;
    t.after(() => delete globalThis.nextServer);
  }
  for (const file of ["001_content_files.sql", "004_static_shell_overlays.sql", "010_static_shell_overlay_active.sql"]) {
    db.exec(readFileSync(new URL(`../../migrations/${file}`, import.meta.url), "utf8"));
  }
  const publish = (snapshotId, published, policy = { rules }, files = {}) => {
    const baseline = publicationSnapshot(published);
    const insert = db.prepare(`INSERT INTO static_shell_overlay_versions
      (snapshot_id, asset_path, body, content_type, content_sha, updated_at) VALUES (?, ?, ?, 'text/plain', ?, 1)`);
    for (const [assetPath, body] of Object.entries({
      "/__static/index.html": "<h1>Home</h1>",
      [STATIC_POLICY_PATH]: JSON.stringify(policy),
      [PUBLICATION_BASELINE_PATH]: JSON.stringify(baseline),
      "/__static/content-overlay-status.json": JSON.stringify({ publicationSnapshotSha: baseline.sha }),
      ...files,
    })) insert.run(snapshotId, assetPath, body, createHash("sha1").update(body).digest("hex"));
    db.prepare("INSERT OR REPLACE INTO static_shell_overlay_active VALUES (?, ?, NULL, 1)").run(workerVersion, snapshotId);
  };
  publish("first", sources);
  /** What Site Admin saves, before anybody publishes it. */
  const save = (path, text) => db.prepare(`INSERT OR REPLACE INTO content_files
    (rel_path, body, sha, size, updated_at) VALUES (?, ?, 'fixture', 0, 1)`).run(path, Buffer.from(text));

  const statement = (sql, params = []) => ({
    bind: (...values) => statement(sql, values),
    first: async () => db.prepare(sql).get(...params) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...params) }),
  });
  const env = {
    STATIC_SHELL_OVERLAY: "1",
    SITE_WORKER_VERSION: { id: "worker" },
    SITE_PROTECTED_ROUTE_SECRET: SECRET,
    SITE_ADMIN_DB: { prepare: (sql) => statement(sql) },
    ASSETS: {
      fetch: async (request) => new URL(request.url).pathname === STATIC_POLICY_PATH
        ? Response.json({ rules: bundledRules })
        : new Response(null, { status: 404 }),
    },
  };
  const visit = (path, init) => worker.fetch(new Request(`${ORIGIN}${path}`, init), env, {});
  return { env, publish, save, visit };
}

/** Runs `render` the way the Next.js server renders a page of this site. */
export async function onServer({ env }, render) {
  const context = Symbol.for("__cloudflare-context__");
  globalThis[context] = { env };
  process.env.SITE_ADMIN_STORAGE = "db";
  try {
    return await render();
  } finally {
    delete globalThis[context];
    delete process.env.SITE_ADMIN_STORAGE;
  }
}
