import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import { computeProtectedRouteCookie } from "../../cloudflare/protected-route-cookie.mjs";
import { cvUrlFromSiteConfig, normalizeCvUrl } from "../../lib/shared/cv-link.ts";
import { PUBLICATION_BASELINE_PATH, publicationSnapshot } from "../../lib/shared/publication-snapshot.mjs";
import { BASELINE_SECURITY_HEADERS } from "../../lib/shared/security-headers.mjs";
import { STATIC_POLICY_PATH } from "../../lib/shared/static-release.ts";
import { registerServerModuleHooks } from "../helpers/server-module-hooks.mjs";

// The built Next.js server, which the Worker calls for everything it does not
// answer itself. Here it only reports that it was reached.
const NEXT_SERVER = `data:text/javascript,export default {
  fetch: async () => new Response("Next.js", { status: 404 }),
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
const { default: CvPage } = await import("../../app/cv/page.ts");

const ORIGIN = "https://site.example.test";
const SECRET = "fixture-secret";
const cvFile = (digit) => `https://cdn.jinkunchen.com/uploads/2026/12/${digit.repeat(64)}.pdf`;
const CV = cvFile("a");
const PASSWORD_RULE = { id: "cv-password", key: "path", path: "/cv", mode: "exact", auth: "password" };
const GITHUB_RULE = { ...PASSWORD_RULE, id: "cv-github", auth: "github" };

/** A site with one publication, and what a visitor gets from it. */
function site(t, { cvUrl, rules = [], bundledRules = [], workerVersion = "worker" } = {}) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  for (const file of ["004_static_shell_overlays.sql", "010_static_shell_overlay_active.sql"]) {
    db.exec(readFileSync(new URL(`../../migrations/${file}`, import.meta.url), "utf8"));
  }
  const publish = (snapshotId, siteConfig, policy = { rules }) => {
    const baseline = publicationSnapshot({ "filesystem/site-config.json": JSON.stringify(siteConfig) });
    const insert = db.prepare(`INSERT INTO static_shell_overlay_versions
      (snapshot_id, asset_path, body, content_type, content_sha, updated_at) VALUES (?, ?, ?, 'text/plain', '', 1)`);
    insert.run(snapshotId, "/__static/index.html", "<h1>Home</h1>");
    insert.run(snapshotId, STATIC_POLICY_PATH, JSON.stringify(policy));
    insert.run(snapshotId, PUBLICATION_BASELINE_PATH, JSON.stringify(baseline));
    insert.run(snapshotId, "/__static/content-overlay-status.json", JSON.stringify({ publicationSnapshotSha: baseline.sha }));
    db.prepare("INSERT OR REPLACE INTO static_shell_overlay_active VALUES (?, ?, NULL, 1)").run(workerVersion, snapshotId);
  };
  publish("first", cvUrl === undefined ? {} : { cvUrl });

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
  const visit = (path = "/cv", init) => worker.fetch(new Request(`${ORIGIN}${path}`, init), env, {});
  return { env, publish, visit };
}

const reachedNext = async (response) => response.status === 404 && (await response.text()) === "Next.js";

test("/cv leads to the published CV and the redirect is not stored", async (t) => {
  const { visit } = site(t, { cvUrl: CV });
  for (const [path, init] of [["/cv"], ["/cv/"], ["/cv?from=email"], ["/cv", { method: "HEAD" }]]) {
    const response = await visit(path, init);
    assert.equal(response.status, 302, path);
    assert.equal(response.headers.get("location"), CV, path);
    assert.equal(response.headers.get("cache-control"), "no-store", path);
    for (const [name, value] of BASELINE_SECURITY_HEADERS) assert.equal(response.headers.get(name), value, name);
  }
});

test("/cv leads to a new file as soon as it is published", async (t) => {
  const { publish, visit } = site(t, { cvUrl: CV });
  publish("second", { cvUrl: cvFile("b") });
  assert.equal((await visit()).headers.get("location"), cvFile("b"));
  publish("third", {});
  assert.ok(await reachedNext(await visit()));
});

test("without a CV, Next.js answers /cv", async (t) => {
  // Only a PDF uploaded in Media counts, so a stored address cannot send visitors elsewhere.
  for (const cvUrl of [undefined, "", "https://elsewhere.example/cv.pdf", "/uploads/2026/12/photo.png", 7]) {
    const { visit } = site(t, { cvUrl });
    assert.ok(await reachedNext(await visit()), String(cvUrl));
  }
});

test("a password rule on /cv applies before the redirect", async (t) => {
  const { visit } = site(t, { cvUrl: CV, rules: [PASSWORD_RULE] });
  for (const path of ["/cv", "/cv/", "/%63v"]) {
    const locked = await visit(path);
    const prompt = new URL(locked.headers.get("location"));
    assert.equal(prompt.pathname, "/auth", path);
    assert.equal(prompt.searchParams.get("rid"), PASSWORD_RULE.id, path);
  }
  const cookie = (value) => ({ headers: { cookie: `site_auth_${PASSWORD_RULE.id}=${value}` } });
  assert.match((await visit("/cv", cookie("0".repeat(64)))).headers.get("location"), /\/auth\?/);
  const unlocked = await visit("/cv", cookie(await computeProtectedRouteCookie(PASSWORD_RULE.id, SECRET)));
  assert.equal(unlocked.headers.get("location"), CV);
});

test("a GitHub rule on /cv is left to the Next.js sign-in", async (t) => {
  const deployed = site(t, { cvUrl: CV, rules: [GITHUB_RULE], bundledRules: [GITHUB_RULE] });
  assert.ok(await reachedNext(await deployed.visit()));
  // The deployed build does not know this rule yet, so nobody can sign in.
  const newer = await site(t, { cvUrl: CV, rules: [GITHUB_RULE] }).visit();
  assert.equal(newer.status, 403);
  assert.equal(newer.headers.get("location"), null);
});

test("/cv is unavailable, not missing, when the publication cannot be read", async (t) => {
  const broken = site(t, { cvUrl: CV });
  broken.env.SITE_ADMIN_DB = { prepare: () => { throw new Error("database is down"); } };
  assert.equal((await broken.visit()).status, 503);
  assert.equal((await site(t, { cvUrl: CV, workerVersion: "another-worker" }).visit()).status, 503);
  const unreadableRules = site(t);
  unreadableRules.publish("unreadable", { cvUrl: CV }, {});
  assert.equal((await unreadableRules.visit()).status, 503);
});

test("a client-side navigation to /cv becomes a page load", async (t) => {
  const response = await site(t, { cvUrl: CV }).visit("/cv", { headers: { rsc: "1" } });
  assert.equal(response.status, 409);
  assert.equal(response.headers.get("location"), null);
});

test("the Next.js page follows the published setting too", async (t) => {
  const outcome = async (options) => {
    const context = Symbol.for("__cloudflare-context__");
    globalThis[context] = { env: site(t, options).env };
    process.env.SITE_ADMIN_STORAGE = "db";
    try {
      await CvPage();
      return "rendered";
    } catch (error) {
      return error.digest;
    } finally {
      delete globalThis[context];
      delete process.env.SITE_ADMIN_STORAGE;
    }
  };
  assert.equal(await outcome({ cvUrl: CV }), `NEXT_REDIRECT;replace;${CV};307;`);
  assert.equal(await outcome({}), "NEXT_HTTP_ERROR_FALLBACK;404");
});

test("a CV is a PDF uploaded in Media", () => {
  const local = `/uploads/2026/12/${"c".repeat(16)}.pdf`;
  for (const url of [CV, local]) assert.equal(normalizeCvUrl(` ${url} `), url);
  for (const empty of ["", "  ", undefined, null]) assert.equal(normalizeCvUrl(empty), "");
  for (const other of [
    CV.replace("https:", "http:"), CV.replace("jinkunchen.com", "jinkunchen.com.example"),
    `${CV}?download=1`, `${CV}\nhttps://elsewhere.example/`, CV.replace(".pdf", ".png"), "javascript:alert(1)", "//elsewhere.example/cv.pdf",
  ]) assert.equal(normalizeCvUrl(other), null, other);

  assert.equal(cvUrlFromSiteConfig(JSON.stringify({ cvUrl: CV })), CV);
  for (const source of [null, undefined, "", "{}", "null", JSON.stringify({ cvUrl: "https://elsewhere.example/cv.pdf" })]) {
    assert.equal(cvUrlFromSiteConfig(source), "");
  }
});
