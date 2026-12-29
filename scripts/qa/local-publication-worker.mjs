import assert from "node:assert/strict";
import { createHash, randomFillSync } from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { convertV4MiniflareOptions, Log, LogLevel, Miniflare } from "miniflare";
import { toContentDocumentPath } from "@jinnkunn/document-repository/path";
import { ASSET_FILENAME_HEADER, MAX_PDF_BYTES, PDF_MIME_TYPE } from "../../lib/shared/pdf-assets.ts";
import { PUBLICATION_BASELINE_PATH, publicationSearchSnapshot, publicationSnapshot } from "../../lib/shared/publication-snapshot.mjs";
import { publicationPageDates } from "../../lib/shared/publication-sitemap.ts";
import { PAGE_ACCESS_SOURCE } from "../../lib/shared/protected-route.ts";
import { BASELINE_SECURITY_HEADERS } from "../../lib/shared/security-headers.mjs";
import { privatePasswordShellPath, STATIC_POLICY_PATH } from "../../lib/shared/static-release.ts";
import { publishableProtectedPolicy } from "../build/export-static-shell-assets.mjs";
import { activateVerifiedOverlay, prepareOverlayGeneration, switchOverlayPointer, validateOverlayCandidate } from "../_lib/versioned-overlay.mjs";
import { createNextAuthSessionCookie } from "../_lib/site-admin-auth-cookie.mjs";
import { assertPackagedReleaseAssets } from "../content/publish-content.mjs";
import { verifyPublicCalendarFeeds } from "../_lib/verify-public-calendar.mjs";

const root = process.cwd();
const origin = "https://staging.publication-fixture.test";
const code = { sha: "a".repeat(40), branch: "main" };
const workerVersionId = "fixture-worker";
const env = "staging";
const guidePath = "/fixture-private-guide";
const guidePassword = "isolated-test-password";
const privateGuide = "Private guide from the active publication";
const rssPostPath = "posts/release-qa-feed.mdx";
const unpublishedHeadline = "Saved article with no publication";
const sitemapDates = { page: "2026-11-05T12:00:00.000Z", post: "2026-11-09T12:00:00.000Z" };
const localEnv = { ...process.env, SITE_ADMIN_STORAGE: "local", CONTENT_SYNC_MODE: "stubs", SKIP_SYNC: "0", WRANGLER_SEND_METRICS: "false" };

function run(command, args, env = localEnv) {
  const result = spawnSync(command, args, { stdio: "inherit", env });
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} failed.`);
}

function rssPostSource(title) {
  return ["---", `title: ${title}`, "date: 2026-04-22", "draft: false", "---", "", "Local release QA article.", ""].join("\n");
}

function fixture(announcement, text, {
  passwordRule, additionalRules = [], monochrome = false, cvUrl,
} = {}) {
  const sources = {
    [rssPostPath]: rssPostSource(text),
    "filesystem/announcements.json": JSON.stringify({ version: 1, items: announcement ? [announcement] : [] }),
    "filesystem/site-config.json": JSON.stringify({ cvUrl, appearance: { monochrome: { enabled: monochrome, scope: "all-public" } } }),
  };
  const policy = JSON.parse(fs.readFileSync(".open-next/assets/__static/protected-routes-policy.json", "utf8"));
  const rules = [passwordRule, ...additionalRules].filter(Boolean);
  if (rules.length) {
    sources[PAGE_ACCESS_SOURCE] = JSON.stringify(rules);
    policy.rules.push(...rules);
  }
  const baseline = publicationSnapshot(sources);
  const name = text.toLowerCase().replace(/[^a-z]+/g, "-");
  const paperRoute = `/publications/${name}`;
  // A page, an article and a course that only this publication has. No build lists them.
  const pageRoute = `/published-${name}`;
  const postRoute = `/blog/${name}`;
  const courseRoute = `/teaching/${name}`;
  const index = [
    { id: "fixture", routePath: "/news", title: text, kind: "page" },
    { id: "papers", routePath: "/publications", title: "Publications", kind: "page", publications: [{ title: text, route: paperRoute }] },
    { id: "page", routePath: pageRoute, title: text, kind: "page" },
    { id: "post", routePath: postRoute, title: text, kind: "post" },
    { id: "course", routePath: courseRoute, title: text, kind: "page" },
  ];
  // What a publisher stores after it gave the content files their save times.
  // Nothing dates /news, as when no save of its file is on record.
  const dated = (routePath, lastmod) => ({ routePath, kind: "page", draft: false, protected: false, lastmod });
  const pageDates = publicationPageDates(baseline, [dated(pageRoute, sitemapDates.page), dated(postRoute, sitemapDates.post), dated("/news", null)]);
  const assetPath = `/_next/static/${name}.js`;
  const sitemapPage = `<h1>Sitemap</h1><a href="${pageRoute}">${text}</a>`;
  const assets = [
    ["/__static/index.html", `<h1>${text}</h1><script src="${assetPath}"></script>`, "text/html"],
    ["/__static/news.html", `<h1>${text}</h1>`, "text/html"],
    ["/__static/sitemap.html", sitemapPage, "text/html"],
    [assetPath, `/* ${text} */`, "text/javascript"],
    passwordRule
      ? [privatePasswordShellPath(guidePath), `<h1>${privateGuide}</h1>`, "text/html"]
      : [`/__static${guidePath}.html`, "<h1>Public guide before the rule is published</h1>", "text/html"],
    [STATIC_POLICY_PATH, JSON.stringify(publishableProtectedPolicy(policy)), "application/json"],
  ];
  const rows = [
    ...assets,
    [PUBLICATION_BASELINE_PATH, JSON.stringify({ ...baseline, search: publicationSearchSnapshot(baseline, index), sitemap: pageDates }), "application/json"],
    ["/__static/content-overlay-status.json", JSON.stringify({ ok: true, env, workerCodeSha: code.sha, fileCount: assets.length,
      snapshotSha: "b".repeat(40), publicationSnapshotSha: baseline.sha }), "application/json"],
  ].map(([asset_path, body, content_type]) => ({ asset_path, body, content_type, updated_at: Date.now(), content_sha: createHash("sha1").update(body).digest("hex") }));
  return { rows, baseline, assetPath, paperRoute, pageRoute, postRoute, courseRoute, sitemapPage, rssTitle: text,
    status: validateOverlayCandidate(rows, { env, workerCodeSha: code.sha, publicationSha: baseline.sha }) };
}

async function waitUntil(time) {
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, time - Date.now() + 30)));
}

async function main() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "jinnkunn-local-publication-"));
  let worker;
  try {
    if (!process.argv.includes("--skip-build")) run("npm", ["run", "build:cf"]);
    assertPackagedReleaseAssets();
    // Every build makes the /sitemap page from its own pages, and a publication
    // stores the copy of its build.
    assert.ok(fs.existsSync(".open-next/assets/__static/sitemap.html"), "The build did not export the /sitemap page.");
    run(process.execPath, ["node_modules/wrangler/bin/wrangler.js", "versions", "upload", "--env", "staging", "--dry-run", "--outdir", tmp], {
      ...localEnv, WRANGLER_LOG_PATH: path.join(tmp, "wrangler.log"),
    });
    const bindings = {
      SITE_ADMIN_STORAGE: "db", SITE_ADMIN_AUTH_MODE: "legacy", SITE_ADMIN_EMAILS: "editor@example.test",
      NEXTAUTH_SECRET: "local-publication-fixture-not-a-real-secret", NEXTAUTH_URL: origin,
      SITE_WORKER_VERSION: { id: workerVersionId }, STAGING_GATE: "1", STATIC_SHELL_OVERLAY: "1",
    };
    // wrangler 4.171 ships Miniflare 5, which takes a new options shape; keep
    // the v4 shape here and convert it rather than tracking a beta schema.
    worker = new Miniflare(convertV4MiniflareOptions({ modulesRoot: tmp, modules: [{ type: "ESModule", path: path.join(tmp, "worker-entry.js") }], compatibilityDate: "2026-04-22",
      compatibilityFlags: ["nodejs_compat"], host: "127.0.0.1", port: 0,
      log: new Log(LogLevel.WARN),
      // Mirror wrangler.toml [assets]: exact-path HTML only, no 404 fallback.
      assets: { directory: path.join(root, ".open-next/assets"), binding: "ASSETS", routerConfig: { has_user_worker: true, invoke_user_worker_ahead_of_assets: true },
        assetConfig: { html_handling: "none", not_found_handling: "none" } },
      bindings, d1Databases: { SITE_ADMIN_DB: "local-publication-fixture" }, r2Buckets: { SITE_ASSETS: "local-publication-fixture" }, cf: false,
      outboundService: () => new Response("External network is disabled for local publication QA", { status: 502 }),
    }));
    const db = await worker.getD1Database("SITE_ADMIN_DB");
    for (const file of ["001_content_files.sql", "002_content_files_history.sql", "003_calendar_public.sql", "004_static_shell_overlays.sql",
      "007_calendar_observations.sql", "009_release_control_plane.sql", "010_static_shell_overlay_active.sql", "011_calendar_observation_revision.sql",
      "012_calendar_projection_exclusions.sql", "013_calendar_collector_logins.sql"]) {
      // D1.exec executes a statement per line; preserve the migration's multi-line DDL.
      for (const sql of fs.readFileSync(path.join(root, "migrations", file), "utf8").replace(/^--.*$/gm, "").split(/;[ \t]*$/m).map((part) => part.trim()).filter(Boolean)) await db.prepare(sql).run();
    }
    const query = ({ sql, params = [] }) => db.prepare(sql).bind(...params).all();
    const auth = await createNextAuthSessionCookie({ env: bindings });
    assert.ok(auth.ok);
    const request = (route, authenticated = true, headers = {}, method = "GET") => worker.dispatchFetch(`${origin}${route}`, {
      method, redirect: "manual", headers: { ...(authenticated ? { cookie: auth.cookie } : {}), ...headers },
    });
    async function adminPayload(path) {
      const response = await request(path);
      const payload = await response.json();
      assert.equal(response.status, 200, payload.error ?? path);
      return payload.data ?? payload;
    }
    const anonymous = await request("/", false);
    assert.equal(anonymous.status, 302, `Anonymous staging request: ${(await anonymous.text()).slice(0, 480)}`);
    assert.match(anonymous.headers.get("location") || "", /\/api\/auth\/signin/);
    assert.equal(anonymous.headers.get("x-robots-tag"), "noindex, nofollow");
    assert.equal((await request("/api/site-admin/status", false)).status, 401);
    assert.equal((await request("/__static/index.html")).status, 404);
    assert.equal((await request("/api/site-announcement", false)).status, 401);
    const calendarDate = Date.now();
    const futureAt = (days) => new Date(calendarDate + days * 86_400_000).toISOString();
    const calendarFixture = JSON.stringify({
      generatedAt: futureAt(0),
      range: { startsAt: futureAt(0), endsAt: futureAt(10) },
      events: [1, 8].map((days) => ({
        id: "same-calendar-fixture-series", visibility: "busy", title: "Private fixture",
        description: "Private fixture body", startsAt: futureAt(days),
        endsAt: new Date(Date.parse(futureAt(days)) + 3_600_000).toISOString(),
      })),
    });
    await db.prepare("INSERT INTO content_files (rel_path, body, sha, size, updated_at) VALUES (?, ?, ?, ?, ?)")
      .bind(toContentDocumentPath("content/calendar-public.json"), calendarFixture, createHash("sha1").update(calendarFixture).digest("hex"),
        Buffer.byteLength(calendarFixture), calendarDate).run();
    await db.prepare("UPDATE calendar_observation_revision SET revision = 42, updated_at = ? WHERE id = 1").bind(futureAt(0)).run();
    const calendar = await verifyPublicCalendarFeeds((path) => request(path), { retryDelays: [0], requireVerifiedAt: true });
    assert.deepEqual(calendar, { revision: 42, events: 2, busy: 2, verifiedAt: futureAt(0) });
    for (const path of ["/api/public/calendar", "/api/public/calendar/calendar.ics"]) {
      const head = await request(path, true, {}, "HEAD");
      assert.equal(head.status, 200, "Calendar feed accepts HEAD for a version-only probe.");
      assert.equal(head.headers.get("x-calendar-revision"), "42");
      assert.equal(head.headers.get("x-calendar-verified-at"), futureAt(0));
      assert.equal(await head.text(), "");
    }
    const accessEndpoint = "/api/site-admin/routes";
    const accessBefore = await adminPayload(accessEndpoint);
    const accessSave = await worker.dispatchFetch(`${origin}${accessEndpoint}`, {
      method: "POST",
      headers: { cookie: auth.cookie, origin, "content-type": "application/json" },
      body: JSON.stringify({
        kind: "protected", path: guidePath, pageId: "", mode: "prefix", auth: "password",
        password: guidePassword,
        expectedProtectedRoutesSha: accessBefore.sourceVersion.protectedRoutesSha,
      }),
    });
    assert.equal(accessSave.status, 200, await accessSave.text());
    const accessDraft = await adminPayload(accessEndpoint);
    const accessRule = accessDraft.protectedRoutes.find((rule) => rule.path === guidePath);
    assert.equal(accessRule?.auth, "password");
    assert.equal(Object.hasOwn(accessRule, "token"), false);
    assert.notEqual(accessDraft.sourceVersion.protectedRoutesSha, accessBefore.sourceVersion.protectedRoutesSha);

    const start = Date.now() + 2_500, end = start + 2_000;
    const notice = { id: "fixture-notice", title: "Timed update", status: "published", bodyMdx: "Public only during the schedule.",
      startsAt: new Date(start).toISOString(), endsAt: new Date(end).toISOString() };
    const old = fixture(notice, "Verified live news");
    const previous = await prepareOverlayGeneration({ query, env, git: code, ...old, note: "fixture live" });
    await switchOverlayPointer({ query, env, workerVersionId, expectedId: "", nextId: previous.id });
    const activationSecond = 1_765_000_000_000;
    const activationDate = new Date(activationSecond).toUTCString();
    const setActivationTime = (ms) => db.prepare("UPDATE static_shell_overlay_active SET updated_at = ? WHERE worker_version_id = ?")
      .bind(activationSecond + ms, workerVersionId).run();
    await setActivationTime(100);
    const versionedHome = await request("/");
    const earlierEtag = versionedHome.headers.get("etag");
    assert.ok(earlierEtag);
    assert.equal(versionedHome.headers.get("last-modified"), null);
    await versionedHome.body?.cancel();
    assert.equal((await request("/", true, { rsc: "1" })).status, 409);
    const unchangedHome = await request("/", true, { "if-none-match": earlierEtag });
    assert.equal(unchangedHome.status, 304);
    const savedArticle = rssPostSource(unpublishedHeadline);
    await db.prepare(`INSERT INTO content_files (rel_path, body, sha, size, updated_at)
      VALUES (?, CAST(? AS BLOB), ?, ?, ?)`)
      .bind(rssPostPath, savedArticle, createHash("sha1").update(savedArticle).digest("hex"), Buffer.byteLength(savedArticle), Date.now()).run();
    async function assertLive(expected) {
      const home = await request("/");
      assert.equal(home.status, 200);
      assert.equal(home.headers.get("x-static-overlay"), "1");
      assert.equal(home.headers.get("x-publication-snapshot"), expected.baseline.sha);
      // Overlay HTML is built by the Worker itself, so its only source of
      // baseline hardening is worker-entry's single edge exit.
      for (const [name, value] of BASELINE_SECURITY_HEADERS) {
        assert.equal(home.headers.get(name), value, `overlay HTML ${name}`);
      }
      assert.equal(await home.text(), expected.rows[0].body);
      const asset = await request(expected.assetPath);
      assert.equal(asset.status, 200);
      assert.equal(await asset.text(), expected.rows.find((row) => row.asset_path === expected.assetPath).body);
      const search = await request("/api/search?q=news");
      assert.equal(search.status, 200);
      assert.equal(search.headers.get("x-publication-snapshot"), expected.baseline.sha);
      for (const path of ["/rss.xml", "/blog/rss.xml"]) {
        const feed = await request(path);
        assert.equal(feed.status, 200, path);
        assert.equal(feed.headers.get("x-publication-snapshot"), expected.baseline.sha, path);
        const body = await feed.text();
        assert.ok(body.includes(`<title>${expected.rssTitle}</title>`), path);
        assert.ok(!body.includes(unpublishedHeadline), path);
      }
      // Each sitemap lists the pages of the active publication, with the dates
      // stored with it. The pages this build was made from are not among them.
      for (const [path, listed] of Object.entries({
        "/sitemap-publications.xml": [["/publications", null], [expected.paperRoute, null]],
        "/sitemap-pages.xml": [["/", null], ["/calendar", null], ["/news", null], [expected.pageRoute, sitemapDates.page], ["/sitemap", null]],
        // The list of posts is as new as its newest post.
        "/sitemap-blog.xml": [["/blog", sitemapDates.post], [expected.postRoute, sitemapDates.post]],
        "/sitemap-teaching.xml": [[expected.courseRoute, null]],
      })) {
        const sitemap = await request(path);
        assert.equal(sitemap.status, 200, path);
        assert.equal(sitemap.headers.get("x-publication-snapshot"), expected.baseline.sha, path);
        assert.equal(sitemap.headers.get("content-type"), "application/xml; charset=utf-8", path);
        const urls = [...(await sitemap.text()).matchAll(/<url>(.*?)<\/url>/gs)].map(([, url]) => [
          new URL(/<loc>([^<]+)</.exec(url)[1]).pathname, /<lastmod>([^<]+)</.exec(url)?.[1] ?? null,
        ]);
        assert.deepEqual(urls.sort(([a], [b]) => a.localeCompare(b)), listed.sort(([a], [b]) => a.localeCompare(b)),
          `${path} has the pages of the active publication only.`);
      }
      const sitemapPage = await request("/sitemap");
      assert.equal(sitemapPage.status, 200);
      assert.equal(sitemapPage.headers.get("x-publication-snapshot"), expected.baseline.sha);
      assert.equal(await sitemapPage.text(), expected.sitemapPage, "The /sitemap page is the one stored with the active publication.");
    }
    // Staging keeps what it publishes for visitors who signed in. Without a
    // session there is no search, list, calendar or sitemap, however the
    // address is written, and no page of the site either.
    async function assertSignInRequired() {
      const refused = async (path, method, status) => {
        const response = await request(path, false, {}, method);
        assert.equal(response.status, status, `${method} ${path} without a session`);
        assert.equal(response.headers.get("cache-control"), "private, no-store", path);
        assert.equal(response.headers.get("x-robots-tag"), "noindex, nofollow", path);
        assert.equal(await response.text(), "", path);
        return response;
      };
      const data = ["/api/search?q=news", "/api/publications", "/api/public/now", "/api/public/calendar", "/api/public/calendar/calendar.ics"];
      const files = ["/sitemap.xml", "/sitemap-pages.xml", "/sitemap-blog.xml", "/sitemap-teaching.xml", "/sitemap-publications.xml", "/rss.xml", "/llms.txt"];
      for (const method of ["GET", "HEAD"]) {
        for (const path of [...data, "/api/auth/%2e%2e/search?q=news", "/api/site-admin/..%2fsearch?q=news"]) await refused(path, method, 401);
        for (const path of [...files, "/%61pi/search?q=news", "/%73itemap.xml", `/auth?next=${encodeURIComponent(guidePath)}&rid=rule`]) {
          const signIn = new URL((await refused(path, method, 302)).headers.get("location"));
          assert.equal(signIn.origin + signIn.pathname, `${origin}/api/auth/signin`, path);
          assert.equal(signIn.searchParams.get("callbackUrl"), path);
        }
      }
      // The same addresses have something to give a visitor who signed in.
      for (const path of [...data, ...files]) assert.equal((await request(path)).status, 200, path);

      // Signing in, the admin API and what browsers fetch without cookies answer as before.
      const session = await request("/api/auth/session", false);
      assert.equal(session.status, 200);
      assert.deepEqual(await session.json(), {});
      const signInPage = await request("/api/auth/signin?callbackUrl=%2F", false);
      assert.equal(signInPage.status, 200);
      assert.match(await signInPage.text(), /<form action="[^"]*\/api\/auth\/signin\//);
      const adminStatus = await request("/api/site-admin/status", false);
      assert.equal(adminStatus.status, 401);
      assert.equal((await adminStatus.json()).ok, false, "The admin API refuses in its own words.");
      for (const path of ["/robots.txt", "/site.webmanifest"]) assert.equal((await request(path, false)).status, 200, path);
      // An open address with no route gets the site's "Page not found" page,
      // which shows the menu and the published announcement.
      const missing = "/api/site-admin/no-such-route";
      const page = await request(missing);
      assert.equal(page.status, 404);
      assert.match(await page.text(), /<title>Page not found/);
      await refused(missing, "GET", 404);
    }
    assert.equal((await (await request("/api/site-announcement")).json()).announcement, null);
    await assertLive(old);
    await assertSignInRequired();
    const accessReview = await adminPayload("/api/site-admin/publication-review");
    const accessChange = accessReview.changes.find((change) => change.title === "Page access");
    assert.ok(accessChange?.details.routes.includes(guidePath));
    assert.doesNotMatch(JSON.stringify(accessChange), /"token"|isolated-test-password/);
    const next = fixture({ ...notice, title: "Not live", status: "draft" }, "Candidate content");
    const candidate = await prepareOverlayGeneration({ query, env, git: code, ...next, note: "fixture candidate" });
    await assertLive(old);
    await assert.rejects(activateVerifiedOverlay({ query, env, workerVersionId, candidateId: candidate.id, verify: async () => {
      await setActivationTime(400);
      const dateRecheck = await request("/", true, { "if-modified-since": activationDate });
      assert.equal(dateRecheck.status, 200);
      assert.notEqual(dateRecheck.headers.get("etag"), earlierEtag);
      assert.equal(await dateRecheck.text(), next.rows[0].body);
      await assertLive(next);
      throw new Error("Injected verification failure after activation");
    } }), /previous staging overlay was restored: Injected verification failure after activation/);
    await setActivationTime(750);
    const rolledBackHome = await request("/", true, { "if-modified-since": activationDate });
    assert.equal(rolledBackHome.status, 200);
    assert.equal(await rolledBackHome.text(), old.rows[0].body);
    await assertLive(old);
    await waitUntil(start);
    const visible = await (await request("/api/site-announcement")).json();
    assert.equal(visible.announcement.title, "Timed update");
    assert.match(visible.expanded, /Public only during the schedule/);
    await waitUntil(end + 1);
    const expired = await (await request("/api/site-announcement")).json();
    assert.equal(expired.announcement, null);
    assert.equal(expired.refreshAt, null);
    assert.equal((await request("/blog")).status, 404, "A removed shell must not fall back to the bundled blog.");
    assert.notEqual((await request("/teaching/archive/2024-25-fall/csci3141")).status, 200, "The session must not unlock password-protected content.");
    const recordedAt = Date.now();
    const record = (id, version, snapshot, time) => db.prepare(
      "INSERT INTO release_history (id, recorded_at, source, env, deployed_version_id, detail_json) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(id, time, "content-fixture", env, version, JSON.stringify({ publicVerification: { snapshotSha: snapshot } })).run();
    await record("wrong-worker", "older-worker", old.baseline.sha, recordedAt + 3_000);
    await record("wrong-snapshot", workerVersionId, next.baseline.sha, recordedAt + 2_000);
    async function liveReceipt() {
      const result = await request("/api/site-admin/status");
      assert.equal(result.status, 200);
      return (await result.json()).data.livePublication;
    }
    // The status record of the fixture names the code, but no branch.
    const live = { workerVersionId, snapshotSha: old.baseline.sha, codeSha: code.sha };
    assert.deepEqual(await liveReceipt(), { ...live, verifiedAt: null });
    await record("verified-pair", workerVersionId, old.baseline.sha, recordedAt);
    assert.deepEqual(await liveReceipt(), { ...live, verifiedAt: new Date(recordedAt).toISOString() });

    assert.match(await (await request(guidePath)).text(), /Public guide before the rule is published/);
    const stored = await db.prepare("SELECT hex(body) AS body_hex FROM content_files WHERE rel_path = ?")
      .bind(toContentDocumentPath(`content/${PAGE_ACCESS_SOURCE}`)).first();
    const savedRule = JSON.parse(Buffer.from(stored.body_hex, "hex").toString("utf8")).find((rule) => rule.path === guidePath);
    assert.ok(savedRule.token);
    const returnPath = `${guidePath}?topic=teaching`;
    const submitPassword = (password) => worker.dispatchFetch(`${origin}/api/site-auth`, {
      method: "POST", redirect: "manual",
      body: new URLSearchParams({ next: returnPath, rid: savedRule.id, password }),
    });
    assert.equal((await submitPassword(guidePassword)).headers.has("set-cookie"), false, "Draft rules cannot unlock a published page.");
    const protectedPublication = fixture(null, "Protected guide publication", { passwordRule: savedRule });
    const protectedCandidate = await prepareOverlayGeneration({ query, env, git: code, ...protectedPublication, note: "fixture password-only publication" });
    await switchOverlayPointer({ query, env, workerVersionId, expectedId: previous.id, nextId: protectedCandidate.id });

    const challenge = await request(returnPath);
    assert.equal(challenge.status, 302);
    assert.equal(challenge.headers.get("cache-control"), "private, no-store");
    const prompt = new URL(challenge.headers.get("location"));
    assert.equal(prompt.pathname, "/auth");
    assert.equal(prompt.searchParams.get("next"), returnPath);
    const encodedGuidePath = guidePath.replace("/f", "/%66");
    for (const address of [encodedGuidePath, `/pages${guidePath}`, `/pages${encodedGuidePath}`]) {
      const response = await request(address);
      assert.equal(response.status, 302, address);
      assert.equal(new URL(response.headers.get("location")).pathname, "/auth", address);
    }
    const promptResponse = await request(`${prompt.pathname}${prompt.search}`);
    assert.equal(promptResponse.status, 200);
    const promptHtml = await promptResponse.text();
    assert.match(promptHtml, /Password required/);
    assert.match(promptHtml, /<input[^>]*type="password"/);
    assert.doesNotMatch(promptHtml, /data-announcement-active="true"|data-monochrome-mode="true"|Shigatse · Gyirong/);
    assert.ok(!promptHtml.includes(savedRule.token));
    assert.ok(!promptHtml.includes(privateGuide));
    const wrong = await submitPassword("wrong-fixture-password");
    assert.equal(wrong.headers.has("set-cookie"), false);
    const retry = new URL(wrong.headers.get("location"));
    assert.match(await (await request(`${retry.pathname}${retry.search}`)).text(), /Incorrect password/);

    const unlock = await submitPassword(guidePassword);
    assert.equal(unlock.status, 302);
    const destination = new URL(unlock.headers.get("location"));
    assert.equal(destination.origin, retry.origin);
    assert.equal(destination.pathname + destination.search, returnPath);
    const cookie = unlock.headers.get("set-cookie");
    assert.match(cookie, /;\s*HttpOnly\b/i);
    assert.match(cookie, /;\s*Secure\b/i);
    const browserCookie = `${auth.cookie}; ${cookie.split(";", 1)[0]}`;
    const unlocked = await request(returnPath, true, { cookie: browserCookie });
    assert.equal(unlocked.status, 200);
    assert.equal(unlocked.headers.get("cache-control"), "private, no-store");
    assert.equal(unlocked.headers.get("etag"), null);
    assert.equal(unlocked.headers.get("x-publication-snapshot"), protectedPublication.baseline.sha);
    assert.equal(await unlocked.text(), `<h1>${privateGuide}</h1>`);
    assert.equal((await request(returnPath, true, { rsc: "1" })).status, 409);
    assert.equal((await request(privatePasswordShellPath(guidePath), true, { cookie: browserCookie })).status, 404);
    assert.equal((await request(returnPath)).status, 302);

    const themedPublication = fixture({
      id: "fixture-published-presentation", title: "Published test announcement", status: "published",
      scope: "all-public", bodyMdx: "Presentation updated without a Worker release.",
    }, "Published appearance", { passwordRule: savedRule, monochrome: true });
    const themedCandidate = await prepareOverlayGeneration({ query, env, git: code, ...themedPublication, note: "fixture appearance update" });
    await switchOverlayPointer({ query, env, workerVersionId, expectedId: protectedCandidate.id, nextId: themedCandidate.id });
    const themedPrompt = await (await request(`${prompt.pathname}${prompt.search}`)).text();
    assert.match(themedPrompt, /data-monochrome-mode="true"/);
    assert.match(themedPrompt, /data-announcement-active="true"/);
    assert.match(themedPrompt, /Published test announcement/);
    await switchOverlayPointer({ query, env, workerVersionId, expectedId: themedCandidate.id, nextId: protectedCandidate.id });
    const freshPrompt = await (await request(`${prompt.pathname}${prompt.search}`)).text();
    assert.doesNotMatch(freshPrompt, /data-announcement-active="true"|data-monochrome-mode="true"|Published test announcement/);
    const restricted = fixture(null, "Published restricted article", {
      additionalRules: [{ ...savedRule, id: "fixture-blog-rule", path: "/blog", mode: "prefix" }],
    });
    const restrictedCandidate = await prepareOverlayGeneration({ query, env, git: code, ...restricted, note: "fixture restricted feed" });
    await switchOverlayPointer({ query, env, workerVersionId, expectedId: protectedCandidate.id, nextId: restrictedCandidate.id });
    const blockedFeed = await request("/blog/rss.xml");
    assert.equal(blockedFeed.status, 302);
    assert.equal(blockedFeed.headers.get("cache-control"), "private, no-store");
    assert.equal(new URL(blockedFeed.headers.get("location")).pathname, "/auth");
    const publicFeed = await request("/rss.xml");
    assert.equal(publicFeed.status, 200);
    assert.ok(!(await publicFeed.text()).includes(restricted.rssTitle));

    // Compare the rendered content. Next embeds the requested path outside
    // the main element, so the whole document differs between addresses.
    async function notFoundContent(path) {
      const response = await request(path);
      assert.equal(response.status, 404, path);
      assert.match(response.headers.get("content-type"), /^text\/html/, path);
      const html = await response.text();
      const content = html.match(/<main\b[^>]*>[\s\S]*?<\/main>/)?.[0];
      assert.ok(content, path);
      return content;
    }
    const site404 = await notFoundContent("/no-such-page");
    for (const path of ["/www2027", "/www2027/", "/www2027/missing/"]) {
      assert.equal(await notFoundContent(path), site404, path);
    }

    const cvFile = (digit) => `https://cdn.jinkunchen.com/uploads/2026/12/${digit.repeat(64)}.pdf`;
    const savedSettings = JSON.stringify({ cvUrl: cvFile("a") });
    await db.prepare(`INSERT INTO content_files (rel_path, body, sha, size, updated_at)
      VALUES (?, CAST(? AS BLOB), ?, ?, ?)`)
      .bind("filesystem/site-config.json", savedSettings, createHash("sha1").update(savedSettings).digest("hex"), Buffer.byteLength(savedSettings), Date.now()).run();
    const missingCv = await request("/cv");
    assert.equal(missingCv.status, 404, "A saved CV stays private until it is published.");
    assert.match(await missingCv.text(), /<title>Page not found/);
    const cvPublication = fixture(null, "Published CV", { cvUrl: cvFile("b") });
    const cvCandidate = await prepareOverlayGeneration({ query, env, git: code, ...cvPublication, note: "fixture CV" });
    await switchOverlayPointer({ query, env, workerVersionId, expectedId: restrictedCandidate.id, nextId: cvCandidate.id });
    const cv = await request("/cv");
    assert.equal(cv.status, 302);
    assert.equal(cv.headers.get("location"), cvFile("b"));
    assert.equal(cv.headers.get("cache-control"), "no-store");
    assert.match((await request("/cv", false)).headers.get("location"), /\/api\/auth\/signin/);

    // Next.js can cut a long request body off without an error, so upload the
    // largest PDF allowed and compare what was stored.
    const pdf = randomFillSync(Buffer.alloc(MAX_PDF_BYTES));
    pdf.write("%PDF-1.7\n");
    const uploadPdf = (body) => worker.dispatchFetch(`${origin}/api/site-admin/assets`, {
      method: "POST", body,
      headers: { cookie: auth.cookie, origin, "content-type": PDF_MIME_TYPE, [ASSET_FILENAME_HEADER]: "Largest%20file.pdf" },
    });
    const upload = await uploadPdf(pdf);
    const uploaded = await upload.json();
    assert.equal(upload.status, 201, uploaded.error);
    const storedPdf = await (await worker.getR2Bucket("SITE_ASSETS")).get(uploaded.data.key);
    assert.equal(storedPdf.httpMetadata.contentType, PDF_MIME_TYPE);
    assert.ok(pdf.equals(Buffer.from(await storedPdf.arrayBuffer())), "The stored PDF differs from the uploaded one.");
    assert.equal((await uploadPdf(Buffer.concat([pdf, Buffer.of(0)]))).status, 413);
    console.log("Local Worker QA passed: HTML validators, assets, search, RSS, sitemaps, the staging sign-in, rollback, calendar, announcements, password pages, CV, and PDF uploads.");
  } finally {
    await worker?.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
