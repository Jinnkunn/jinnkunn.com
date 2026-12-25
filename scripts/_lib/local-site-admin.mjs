// A complete Site Admin on this computer: the built Worker, a database that holds
// the repository's content, a first publication, and a browser that is signed in.
//
// Nothing here reaches the real site. The Worker has no network, the browser can
// find no host, and every address of the site is answered from this process. The
// database lives in memory, so each start begins from the repository's content.

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { convertV4MiniflareOptions, Log, LogLevel, Miniflare } from "miniflare";
import { addClasses, classDates, fillTopics } from "../../app/site-admin/site-admin-course-model.ts";
import { formFromEditablePayload, sourceForEditedContent } from "../../app/site-admin/site-admin-document-model.ts";
import { emptyNewDocument, newDocumentSlug, sourceForNewContent } from "../../app/site-admin/site-admin-new-document.ts";
import {
  isPublicationSource, PUBLICATION_BASELINE_PATH, publicationSearchSnapshot, publicationSnapshot,
} from "../../lib/shared/publication-snapshot.mjs";
import { STATIC_POLICY_PATH } from "../../lib/shared/static-release.ts";
import { publishableProtectedPolicy } from "../build/export-static-shell-assets.mjs";
import { launchBrowser } from "./playwright.mjs";
import { createNextAuthSessionCookie } from "./site-admin-auth-cookie.mjs";
import {
  prepareOverlayGeneration, readOverlayPointer, switchOverlayPointer, validateOverlayCandidate,
} from "./versioned-overlay.mjs";

// The admin offers to publish only at the site's own addresses, so its window is
// told that it is at production's. The browser can find no host at all, that one
// included: the local Worker answers each request for it.
const HOST = "jinkunchen.com";
export const LOCAL_ADMIN_ORIGIN = `https://${HOST}`;
// The Worker runs without the staging gate, so what it publishes counts as production's.
const SITE_ENV = "production";
const WORKER_VERSION = "local-site-admin";
const BUILD_ENV = {
  ...process.env, SITE_ADMIN_STORAGE: "local", CONTENT_SYNC_MODE: "stubs", SKIP_SYNC: "0", WRANGLER_SEND_METRICS: "false",
};
// Made-up values: the admin asks for them, and no request with them leaves this computer.
const BINDINGS = {
  SITE_ADMIN_STORAGE: "db", SITE_ADMIN_AUTH_MODE: "legacy", SITE_ADMIN_EMAILS: "editor@example.test",
  NEXTAUTH_SECRET: "local-site-admin-not-a-real-secret", NEXTAUTH_URL: LOCAL_ADMIN_ORIGIN,
  SITE_WORKER_VERSION: { id: WORKER_VERSION }, STATIC_SHELL_OVERLAY: "1",
  CLOUDFLARE_ACCOUNT_ID: "local", CLOUDFLARE_API_TOKEN: "local-not-a-real-token", CLOUDFLARE_WORKER_NAME: WORKER_VERSION,
  MEDIA_PUBLIC_BASE_URL: "https://cdn.jinkunchen.com",
};

const sha1 = (text) => createHash("sha1").update(text).digest("hex");

/** @param quiet keep what the command prints, and show it only when the command fails */
function run(command, args, { env = BUILD_ENV, quiet = false } = {}) {
  const result = spawnSync(command, args, { stdio: quiet ? "pipe" : "inherit", env, encoding: "utf8" });
  if (result.status === 0) return;
  if (quiet) console.error(`${result.stdout}\n${result.stderr}`.trim().slice(-2000));
  throw new Error(`${command} ${args.join(" ")} failed.`);
}

/** The statements of a migration, one at a time: D1 runs one statement for each call. */
function statements(sql) {
  return sql.replace(/--[^\n]*$/gm, "").split(/;[ \t]*$/m).map((part) => part.trim()).filter(Boolean);
}

/** The content folder in the shape of the table the admin reads. */
function savedContent(root) {
  const from = path.join(root, "content");
  const files = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      const rel = path.relative(from, file);
      if (entry.isDirectory()) {
        if (rel !== "generated") walk(file);
      } else if (/\.(mdx|json)$/.test(entry.name)) {
        files.push([rel, fs.readFileSync(file, "utf8")]);
      }
    }
  };
  walk(from);
  return files;
}

/**
 * A course with a whole term of classes, written by the admin's own functions.
 * Its name, dates and topics are made up. The repository's content has no
 * course of its own, and the course editor is the largest screen there is.
 */
function sampleCourse() {
  const names = { code: "DEMO 1000", term: "Winter 2027", school: "Example University" };
  const empty = { ...emptyNewDocument("courses", "2027-01-04"), title: "A made-up course", visible: true, course: names };
  const form = formFromEditablePayload("pages", "", { source: sourceForNewContent(empty, "2027-01-04") });
  const { dates } = classDates("2027-01-05", "2027-04-08", [2, 4]);
  const schedule = fillTopics(addClasses([], dates), 0, dates.map((_, index) => `Made-up topic ${index + 1}`));
  const details = [{ label: "Lectures", text: "Tuesday and Thursday, 10:05 to 11:25, Room 100" }];
  const source = sourceForEditedContent("pages", { ...form, course: { ...form.course, details, schedule } });
  return [`pages/${newDocumentSlug(empty)}.mdx`, source];
}

/**
 * @param {{ build?: boolean, root?: string }} options
 *   build: run `npm run build:cf` first. Without it the last build is used.
 */
export async function startLocalSiteAdmin({ build = true, root = process.cwd() } = {}) {
  if (build) run("npm", ["run", "build:cf"]);
  if (!fs.existsSync(path.join(root, ".open-next/worker.js"))) {
    throw new Error("There is no build of the Worker here yet. Run again without --skip-build.");
  }
  const bundle = fs.mkdtempSync(path.join(os.tmpdir(), "jinnkunn-local-site-admin-"));
  let worker;
  let browser;
  let heart;
  const stop = async () => {
    clearInterval(heart);
    await browser?.close().catch(() => {});
    await worker?.dispose();
    fs.rmSync(bundle, { recursive: true, force: true });
  };
  try {
    // Bundles the Worker as an upload would, without uploading it.
    run(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "versions", "upload", "--env", "staging", "--dry-run", "--outdir", bundle], {
      env: { ...BUILD_ENV, WRANGLER_LOG_PATH: path.join(bundle, "wrangler.log") }, quiet: true,
    });
    // wrangler ships Miniflare 5, which takes a new options shape; keep the v4
    // shape and convert it, as scripts/qa/local-publication-worker.mjs does.
    worker = new Miniflare(convertV4MiniflareOptions({
      modulesRoot: bundle, modules: [{ type: "ESModule", path: path.join(bundle, "worker-entry.js") }],
      compatibilityDate: "2026-04-22", compatibilityFlags: ["nodejs_compat"], host: "127.0.0.1", port: 0, log: new Log(LogLevel.ERROR),
      // Mirror wrangler.toml [assets]: exact-path HTML only, no 404 fallback.
      assets: {
        directory: path.join(root, ".open-next/assets"), binding: "ASSETS",
        routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true },
        assetConfig: { html_handling: "none", not_found_handling: "none" },
      },
      bindings: BINDINGS, d1Databases: { SITE_ADMIN_DB: "local-site-admin", SITE_ADMIN_RELEASE_DB: "local-site-admin" },
      r2Buckets: { SITE_ASSETS: "local-site-admin" }, cf: false,
      outboundService: () => new Response("The local Site Admin has no network", { status: 502 }),
    }));
    const address = await worker.ready;
    const db = await worker.getD1Database("SITE_ADMIN_DB");
    for (const file of fs.readdirSync(path.join(root, "migrations")).sort()) {
      for (const sql of statements(fs.readFileSync(path.join(root, "migrations", file), "utf8"))) await db.prepare(sql).run();
    }
    const yesterday = Date.now() - 86_400_000;
    for (const [file, body] of [...savedContent(root), sampleCourse()]) {
      await db.prepare(
        "INSERT INTO content_files (rel_path, body, sha, size, is_binary, updated_at, updated_by) VALUES (?, CAST(? AS BLOB), ?, ?, 0, ?, 'local')",
      ).bind(file, body, sha1(body), Buffer.byteLength(body), yesterday).run();
    }
    const query = ({ sql, params = [] }) => db.prepare(sql).bind(...params).all();
    const git = spawnSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" });
    const code = { sha: /^[a-f0-9]{40}$/.test(git.stdout?.trim()) ? git.stdout.trim() : "0".repeat(40), branch: "main" };

    /** Makes what is saved now the published site. Its pages are placeholders: nothing is built here. */
    async function publish(note) {
      const saved = await db.prepare("SELECT rel_path, hex(body) AS body FROM content_files").all();
      const sources = Object.fromEntries(saved.results
        .map((row) => [row.rel_path, Buffer.from(row.body, "hex").toString("utf8")])
        .filter(([file]) => isPublicationSource(file)));
      const baseline = publicationSnapshot(sources);
      const policy = JSON.parse(fs.readFileSync(path.join(root, ".open-next/assets/__static/protected-routes-policy.json"), "utf8"));
      const index = JSON.parse(fs.readFileSync(path.join(root, "content/generated/search-index.json"), "utf8"));
      const assets = [
        ["/__static/index.html", "<h1>The local Site Admin's home page</h1>", "text/html"],
        ["/__static/news.html", "<h1>News</h1>", "text/html"],
        [STATIC_POLICY_PATH, JSON.stringify(publishableProtectedPolicy(policy)), "application/json"],
      ];
      const rows = [
        ...assets,
        [PUBLICATION_BASELINE_PATH, JSON.stringify({ ...baseline, search: publicationSearchSnapshot(baseline, index) }), "application/json"],
        ["/__static/content-overlay-status.json", JSON.stringify({
          ok: true, env: SITE_ENV, sourceSha: code.sha, sourceBranch: code.branch, workerCodeSha: code.sha,
          fileCount: assets.length, snapshotSha: "b".repeat(40), publicationSnapshotSha: baseline.sha,
        }), "application/json"],
      ].map(([asset_path, body, content_type]) => ({ asset_path, body, content_type, updated_at: Date.now(), content_sha: sha1(body) }));
      const status = validateOverlayCandidate(rows, { env: SITE_ENV, workerCodeSha: code.sha, publicationSha: baseline.sha });
      const next = await prepareOverlayGeneration({ query, env: SITE_ENV, git: code, rows, status, note });
      const current = await readOverlayPointer(query, SITE_ENV, WORKER_VERSION);
      await switchOverlayPointer({ query, env: SITE_ENV, workerVersionId: WORKER_VERSION, expectedId: current.id, nextId: next.id });
      await db.prepare(
        "INSERT INTO release_history (id, recorded_at, source, env, deployed_version_id, detail_json) VALUES (?, ?, 'content', ?, ?, ?)",
      ).bind(next.id, Date.now(), SITE_ENV, WORKER_VERSION, JSON.stringify({ publicVerification: { snapshotSha: baseline.sha } })).run();
      return baseline.sha;
    }
    await publish("starting point");

    // The admin offers to publish only while a release runner reports in.
    const beat = () => db.prepare(
      `INSERT INTO release_agents (agent_id, status, capabilities_json, last_seen_at, updated_at) VALUES ('local', 'idle', '{}', ?, ?)
       ON CONFLICT(agent_id) DO UPDATE SET last_seen_at = excluded.last_seen_at, updated_at = excluded.updated_at`,
    ).bind(Date.now(), Date.now()).run();
    await beat();
    heart = setInterval(() => beat().catch(() => {}), 20_000);

    const auth = await createNextAuthSessionCookie({ env: BINDINGS, maxAge: 8 * 60 * 60 });
    if (!auth.ok) throw new Error(auth.reason);
    browser = await launchBrowser({ args: ["--host-resolver-rules=MAP * ~NOTFOUND"] });

    let windows = 0;
    /** A signed-in window. `errors` collects what went wrong in the page while it was open. */
    async function open({ width = 1440, height = 900, colorScheme = "light", address: start = "/site-admin" } = {}) {
      const phone = width < 700;
      // The admin limits how many requests one visitor's address may make in a minute.
      // Cloudflare names that address on the real site. Here each window is its own visitor.
      const visitor = `192.0.2.${(windows++ % 250) + 1}`;
      const context = await browser.newContext({
        viewport: { width, height }, colorScheme, timezoneId: "America/Halifax", isMobile: phone, hasTouch: phone, deviceScaleFactor: 2,
      });
      const errors = [];
      await context.route("**/*", async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.protocol === "data:" || url.protocol === "blob:") return route.continue();
        if (url.host !== HOST) return route.abort("blockedbyclient");
        const response = await route.fetch({
          url: `${address.origin}${url.pathname}${url.search}`, maxRedirects: 0,
          headers: {
            ...request.headers(), cookie: auth.cookie, host: HOST, "cf-connecting-ip": visitor,
            ...(request.method() === "GET" ? {} : { origin: LOCAL_ADMIN_ORIGIN }),
          },
        }).catch((error) => { errors.push(`${request.method()} ${url.pathname}: ${String(error).slice(0, 120)}`); });
        if (!response) return route.abort();
        if (response.status() >= 500 || response.status() === 429) errors.push(`${request.method()} ${url.pathname}: ${response.status()}`);
        await route.fulfill({ response }).catch(() => {});
      });
      const page = await context.newPage();
      page.setDefaultTimeout(10_000);
      page.on("pageerror", (error) => errors.push(`script: ${String(error).slice(0, 160)}`));
      page.on("console", (message) => {
        if (message.type() === "error" && !/ERR_BLOCKED|Failed to load resource/.test(message.text())) {
          errors.push(`console: ${message.text().slice(0, 160)}`);
        }
      });
      if (start) await page.goto(`${LOCAL_ADMIN_ORIGIN}${start}`, { waitUntil: "commit" });
      return { page, context, errors };
    }

    return { db, open, origin: LOCAL_ADMIN_ORIGIN, publish, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
