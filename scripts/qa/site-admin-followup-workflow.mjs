#!/usr/bin/env node
import assert from "node:assert/strict";
import { chooseEditorMode } from "../_lib/site-admin-editor-options.mjs";
import { checkCourseAuthoring, checkDocumentAuthoring, checkParagraphSpacing, checkWriteBlockStability } from "../_lib/site-admin-authoring-checks.mjs";
import matter from "gray-matter";
import { createCollectionsFixture } from "../_lib/site-admin-collections-fixture.mjs";
import { createNextAuthSessionCookie } from "../_lib/site-admin-auth-cookie.mjs";
import { ensureNextBuild, findAvailablePort, startNextServer, waitForHttp } from "../_lib/local-next.mjs";
import { launchBrowser } from "../_lib/playwright.mjs";
import { publicationSnapshot, publicationReview } from "../../lib/shared/publication-snapshot.mjs";
import { publicationCandidate, publicationScopeOptions } from "../../lib/shared/publication-scope.ts";
import { contentInventory } from "../../lib/shared/content-inventory.ts";
import { publicationValidation } from "../../lib/shared/publication-validation.ts";
import { PAGE_ACCESS_SOURCE, presentPublicationChange } from "../../lib/shared/publication-review-details.ts";

const log = (message) => console.log(`[followup-workflow] ${message}`);
async function eventually(check, label, timeout = 15_000) {
  const until = Date.now() + timeout; let last;
  while (Date.now() < until) { try { await check(); return; } catch (error) { last = error; } await new Promise((resolve) => setTimeout(resolve, 80)); }
  throw new Error(`${label}: ${last?.message || "timeout"}`);
}
async function main() {
  log("Browser plugin not available; using isolated local Playwright");
  Object.assign(process.env, { SITE_ADMIN_STORAGE: "local", CONTENT_SYNC_MODE: "stubs", NEXTAUTH_SECRET: "followup-local-test-secret", SITE_ADMIN_EMAILS: "followup-qa@example.test", CLOUDFLARE_API_TOKEN: "", CF_API_TOKEN: "", CLOUDFLARE_ACCOUNT_ID: "", DEPLOY_HOOK_URL: "" });
  ensureNextBuild();
  const port = await findAvailablePort(), local = `http://127.0.0.1:${port}`, origin = `http://staging.jinkunchen.com:${port}`;
  process.env.NEXTAUTH_URL = origin;
  const server = startNextServer({ port }); let browser, page;
  try {
    await waitForHttp(local);
    const auth = await createNextAuthSessionCookie(); assert.equal(auth.ok, true);
    browser = await launchBrowser({ args: ["--host-resolver-rules=MAP staging.jinkunchen.com 127.0.0.1", "--no-proxy-server"] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await context.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text) => { window.__qaClipboard = text; } } });
    });
    await context.addCookies(auth.cookie.split("; ").filter((part) => !part.startsWith("__Secure-")).map((part) => ({ name: part.slice(0, part.indexOf("=")), value: part.slice(part.indexOf("=") + 1), url: origin, secure: false })));
    const fixture = createCollectionsFixture();
    const docs = new Map(Object.entries({
      "posts/pending.mdx": "---\ntitle: Pending post\ndate: 2000-01-01\n---\nChanged post body.",
      "posts/old.mdx": "---\ntitle: Older saved post\ndate: 2026-10-24\n---\nOld saved body.",
      "pages/docs.mdx": "---\ntitle: Documentation\n---\nDocumentation index.",
      "pages/docs/start.mdx": "---\ntitle: Getting started\n---\nUseful guide.\n\nSecond paragraph.",
      "pages/docs/empty.mdx": "---\ntitle: Empty guide\ndraft: true\n---\n",
      "pages/docs/broken.mdx": "---\ntitle: [broken\n---\nDamaged source.",
      "pages/bio.mdx": '---\ntitle: BIO\n---\n<div className="bio-page">\n\n<p>Original introduction</p>\n\n<p><a href="/paper">Paper</a></p>\n\n<BioExperienceBlock />\n\n</div>',
      "pages/news.mdx": "---\ntitle: News\n---\n<NewsBlock />",
    }));
    const modified = Object.fromEntries([...docs.keys()].map((path) => [path, path === "posts/old.mdx" ? Date.parse("2000-01-01") : Date.now()]));
    const versions = new Map([...docs.keys()].map((path) => [path, 1]));
    const deleted = new Map();
    let notice = { id: "qa-notice", title: "Draft notice", status: "draft", scope: "all-public", routes: [], layout: "columns", initialState: "route-aware", collapsible: true, compactMdx: "Short notice", bodyMdx: "## English notice\n\nHello from the draft.\n\n---\n\n## 中文公告\n\n这是一条草稿。", startsAt: "", endsAt: "", updatedAt: "" };
    let noticeVersion = 1, previewFailure = false, documentFailure = false, documentDelay = 0, versionListDelay = 0;
    const historySource = '---\ntitle: Earlier post\ndate: 2026-10-24\ndescription: ""\n---\nEarlier body.';
    const save = (commitSha, committedAt) => ({ commitSha, commitShort: commitSha.slice(0, 7), committedAt, authorName: "QA", message: "" });
    // The current edit, the one before it, and more than the list first shows.
    const edits = [
      [save("current-end", "2026-10-24T14:05:20Z"), save("current-middle", "2026-10-24T14:03:17Z"), save("current-start", "2026-10-24T14:02:10Z")],
      [save("earlier-commit", "2026-10-24T12:00:00Z"), save("earlier-start", "2026-10-24T11:58:00Z")],
      ...Array.from({ length: 12 }, (_, index) => [save(`older-${index}`, `2026-09-${20 - index}T12:00:00Z`)]),
    ];
    const writes = [], previews = [], blocked = [], errors = [], consoleWarnings = [];
    let protectionVersion = 0;
    let protectionRules = [];
    let staleAssetReference = true;
    const media = [
      { key: "used", filename: "Used portrait.png", usageVerified: true, references: [{ path: "home.json", environment: "production", state: "published" }] },
      { key: "unused", filename: "Reusable diagram.png", usageVerified: true, references: [] },
      { key: "unknown", filename: "Unverified image.png", usageVerified: false, references: [] },
    ].map((asset) => ({ ...asset, size: 500, contentType: "image/png", version: "fixture", uploadedAt: "2026-10-26T12:00:00Z", url: "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="100"><rect width="160" height="100" fill="#ddd"/><circle cx="80" cy="50" r="30" fill="#555"/></svg>') }));
    const sources = () => ({ ...Object.fromEntries(docs), ...Object.fromEntries([...fixture.saved].map(([name, source]) => [`components/${name}.mdx`, source])), "filesystem/announcements.json": JSON.stringify({ version: 1, items: [notice] }), [PAGE_ACCESS_SOURCE]: JSON.stringify(protectionRules) });
    const baseline = publicationSnapshot({ ...sources(), "posts/pending.mdx": docs.get("posts/pending.mdx").replace("Changed", "Original") });
    function detail(path) {
      const { data, content } = matter(docs.get(path), {}), slug = path.replace(/^(posts|pages)\//, "").replace(/\.mdx$/, "");
      return { slug, title: data.title, href: path.startsWith("posts/") ? `/blog/${slug}` : `/pages/${slug}`, draft: data.draft === true, dateIso: data.date instanceof Date ? data.date.toISOString().slice(0, 10) : String(data.date || ""), version: String(versions.get(path)), source: docs.get(path), body: content.trim(), frontmatter: { ...data, date: data.date instanceof Date ? data.date.toISOString().slice(0, 10) : data.date }, frontmatterKeys: Object.keys(data) };
    }
    await context.route("**/*", async (route) => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin) { blocked.push(req.url()); return route.abort("blockedbyclient"); }
      const json = (data, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(data) });
      if (url.pathname === "/api/site-admin/assets") {
        if (req.method() === "GET") return json({ assets: media });
        assert.equal(req.method(), "DELETE");
        const { key } = req.postDataJSON();
        assert.equal(key, "unused", "Used/unverified assets cannot be deleted from the UI");
        if (staleAssetReference) return json({ error: "This image is still used by a published document.", code: "ASSET_IN_USE" }, 409);
        media.splice(media.findIndex((asset) => asset.key === key), 1);
        return json({ deleted: true });
      }
      if (["/api/site-admin/preview/page", "/api/site-admin/preview/mdx"].includes(url.pathname)) {
        previews.push(req.postDataJSON());
        if (previewFailure) return json({ error: "Isolated preview failure" }, 503);
        const response = await route.fetch({ url: `${local}${url.pathname}`, headers: { ...req.headers(), cookie: auth.cookie }, maxRedirects: 0 });
        return route.fulfill({ response });
      }
      if (url.pathname === "/api/site-admin/versions/deleted") {
        return json({ items: [...deleted.values()].filter((item) => item.path.startsWith(`content/${url.searchParams.get("kind")}/`)) });
      }
      const gone = url.pathname === "/api/site-admin/versions" && deleted.get(url.searchParams.get("path") || req.postDataJSON()?.path);
      if (gone) {
        if (req.method() === "GET") return json({ path: gone.path, history: [], version: { content: gone.source } });
        const path = gone.path.replace("content/", "");
        const { commitSha, expectedFileSha } = req.postDataJSON();
        assert.deepEqual({ commitSha, expectedFileSha }, { commitSha: gone.commitSha, expectedFileSha: "" }, "A deleted document never replaces a newer one");
        docs.set(path, gone.source); versions.set(path, 1); modified[path] = Date.now(); deleted.delete(gone.path);
        return json({ path: gone.path, sourceVersion: { fileSha: "1" } });
      }
      if (url.pathname === "/api/site-admin/versions" && (url.searchParams.get("path") === "content/posts/old.mdx" || req.method() === "POST")) {
        if (req.method() === "POST") {
          const body = req.postDataJSON();
          assert.equal(body.path, "content/posts/old.mdx");
          assert.equal(body.commitSha, "earlier-commit", "Restoring an edit restores its last save");
          assert.equal(body.expectedFileSha, String(versions.get("posts/old.mdx")));
          writes.push({ restore: true, ...body });
          docs.set("posts/old.mdx", historySource); versions.set("posts/old.mdx", versions.get("posts/old.mdx") + 1);
          return json({ path: body.path, history: [], sourceVersion: { fileSha: String(versions.get("posts/old.mdx")) } });
        }
        const commitSha = url.searchParams.get("commitSha"), shown = Number(url.searchParams.get("sessions"));
        if (!commitSha) await new Promise((resolve) => setTimeout(resolve, versionListDelay));
        return json({ path: "content/posts/old.mdx", ...(commitSha
          ? { version: { content: commitSha === "earlier-commit" ? historySource : historySource.replace("Earlier post", `Title of ${commitSha}`), sha: commitSha, commitSha } }
          : { sessions: edits.slice(0, shown), hasOlder: edits.length > shown }) });
      }
      if (url.pathname === "/api/site-admin/publication-review") {
        const saved = publicationSnapshot(sources()), scope = url.searchParams.get("scope") || "all";
        const current = publicationCandidate(saved, baseline, scope), review = publicationReview(current, baseline);
        return json({ ...review, scope, availableScopes: publicationScopeOptions(saved, baseline),
          validation: publicationValidation(current.sources), inventory: contentInventory(saved.sources, modified),
          changes: review.changes.map((change) => presentPublicationChange(change, current, baseline)) });
      }
      if (url.pathname === "/api/site-admin/routes") {
        const version = () => ({ protectedRoutesSha: `protection-${protectionVersion}` });
        if (req.method() === "GET") return json({
          protectedRoutes: protectionRules.map(({ id, path, auth, mode }) => ({ rowId: id, path, auth, mode, pageId: "", enabled: true })),
          sourceVersion: version(),
        });
        assert.equal(req.method(), "POST");
        const body = req.postDataJSON();
        assert.equal(body.kind, "protected");
        assert.equal(body.path, "/docs/start");
        assert.equal(body.mode, "prefix");
        assert.equal(body.pageId, "");
        if (body.expectedProtectedRoutesSha !== version().protectedRoutesSha) return json({ error: "Fixture version conflict", code: "SOURCE_CONFLICT" }, 409);
        protectionVersion++;
        if (body.auth === "public") {
          assert.equal(body.password, "");
          protectionRules = [];
        } else {
          assert.equal(body.auth, "password");
          assert.match(body.password, /^fixture-password-/);
          protectionRules = [{ id: "access-fixture", path: body.path, auth: body.auth, mode: body.mode, token: `fixture-verifier-${protectionVersion}` }];
        }
        return json({ ok: true, sourceVersion: version() });
      }
      if (url.pathname === "/api/site-admin/announcements") {
        if (req.method() === "POST") { const body = req.postDataJSON(); writes.push(body); assert.equal(body.action, "upsert"); notice = body.announcement; noticeVersion++; }
        return json({ ok: true, data: { data: { version: 1, items: [notice] }, sourceVersion: { fileSha: `notice-${noticeVersion}` } } });
      }
      if (["/api/site-admin/posts", "/api/site-admin/pages"].includes(url.pathname)) {
        const kind = url.pathname.endsWith("posts") ? "posts" : "pages", items = [];
        if (req.method() === "POST") {
          const body = req.postDataJSON(), path = kind + "/" + body.slug + ".mdx";
          assert.ok(!docs.has(path)); writes.push({ path, ...body }); docs.set(path, body.source);
          versions.set(path, 1); modified[path] = Date.now(); return json({ slug: body.slug, version: "1" });
        }
        for (const path of docs.keys()) if (path.startsWith(`${kind}/`)) { try { items.push(detail(path)); } catch { /* Invalid sources remain in inventory. */ } }
        return json({ count: items.length, [kind]: items });
      }
      if (url.pathname === "/api/site-admin/posts/move") {
        const { fromSlug, toSlug, version } = req.postDataJSON(), from = `posts/${fromSlug}.mdx`, to = `posts/${toSlug}.mdx`;
        assert.equal(version, String(versions.get(from))); assert.equal(docs.has(to), false);
        docs.set(to, docs.get(from)); versions.set(to, 1); modified[to] = Date.now(); docs.delete(from);
        return json({ ok: true, fromSlug, toSlug, version: "1" });
      }
      const match = /^\/api\/site-admin\/(posts|pages)\/(.+)$/.exec(url.pathname);
      if (match && match[2] !== "tree") {
        const path = `${match[1]}/${decodeURIComponent(match[2])}.mdx`;
        if (docs.has(path)) {
          if (req.method() === "DELETE") {
            assert.equal(req.postDataJSON().version, String(versions.get(path)));
            const { slug, title } = detail(path);
            deleted.set(`content/${path}`, { path: `content/${path}`, slug, title, commitSha: "deleted-commit", deletedAt: new Date().toISOString(), authorName: "QA", source: docs.get(path) });
            docs.delete(path);
            return json({ ok: true });
          }
          if (req.method() === "PATCH") { const body = req.postDataJSON(); assert.equal(body.version, String(versions.get(path))); writes.push({ path, ...body }); if (documentFailure) return json({ error: "Isolated document save failure" }, 503); await new Promise((resolve) => setTimeout(resolve, documentDelay)); docs.set(path, body.source); versions.set(path, versions.get(path) + 1); modified[path] = Date.now(); return json({ version: String(versions.get(path)) }); }
          if (url.searchParams.get("raw") === "1") return json({ title: match[2], slug: match[2], version: String(versions.get(path)), source: docs.get(path), raw: true });
          return json(detail(path));
        }
      }
      if (url.pathname.startsWith("/api/site-admin/")) return fixture.handle(route);
      assert.equal(req.method(), "GET", "Only previews may reach the local server as POST");
      const response = await route.fetch({ url: `${local}${url.pathname}${url.search}`, headers: { ...req.headers(), cookie: auth.cookie }, maxRedirects: 0 });
      return route.fulfill({ response });
    });
    log("Shared public presenters: post metadata/outline, page breadcrumbs and unsaved collection context");
    const renderPreview = async (input) => {
      const response = await fetch(`${local}/api/site-admin/preview/page`, { method: "POST", headers: { cookie: auth.cookie, "content-type": "application/json" }, body: JSON.stringify(input) });
      const payload = await response.json();
      assert.equal(response.status, 200, JSON.stringify(payload));
      return payload.data ?? payload;
    };
    const longBody = ["## First section", "word ".repeat(250), "## Second section", "word ".repeat(250), "## Third section", "word ".repeat(250)].join("\n\n");
    const postPreview = await renderPreview({ title: "Ignored title", source: "Ignored body", document: { kind: "posts", slug: "qa-draft", source: `---\ntitle: Unsaved preview title\ndate: 2026-10-25\n---\n${longBody}` } });
    assert.equal(postPreview.context.renderer, "posts");
    assert.equal(postPreview.approximate, false, "Ordinary Markdown must use the real renderer");
    assert.ok(postPreview.html.includes("October 25, 2026"));
    assert.ok(postPreview.html.includes('aria-label="Article contents"'));
    assert.ok(postPreview.html.includes('id="first-section"'));
    const pagePreview = await renderPreview({ title: "Ignored", source: "", document: { kind: "pages", slug: "docs/qa", source: '---\ntitle: Preview child\nupdated: 2026-10-24\n---\nA real page body.' } });
    assert.equal(pagePreview.approximate, false);
    assert.ok(pagePreview.html.includes("October 24, 2026")); assert.ok(pagePreview.html.includes("notion-breadcrumb"));
    const worksPreview = await renderPreview({ title: "Works", routePath: "/works", component: "works", source: '<WorksEntry role="Unsaved preview role" affiliation="QA Labs" period="Jan 2026 - Now">Preview body.</WorksEntry>' });
    assert.equal(worksPreview.approximate, false);
    assert.ok(worksPreview.html.includes("Unsaved preview role"));
    assert.ok(worksPreview.html.includes("For all of my teaching works"));
    const unsafePreview = await renderPreview({ title: "Unsupported", source: '{globalThis.process.exit(93)}', routePath: "/preview" });
    assert.equal(unsafePreview.approximate, true, "Executable expressions are never evaluated");
    page = await context.newPage(); page.setDefaultTimeout(12_000);
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => { if (["warning", "error"].includes(message.type())) consoleWarnings.push(message.text()); });
    page.on("dialog", (dialog) => void dialog.accept());
    await page.goto(`${origin}/site-admin`);
    assert.match(await page.title(), /Site Admin/);
    await page.getByRole("heading", { name: "Content", level: 1, exact: true }).waitFor();
    log("Authoring: bilingual local recovery, Bio round trip, preview caret and managed page navigation");
    await checkDocumentAuthoring({ page, writes, docs, eventually });
    log("Navigation guard: stay, discard, save, failed save and in-flight typing");
    await page.getByRole("button", { name: /^Older saved post/ }).click();
    const titleField = () => page.getByRole("textbox", { name: "Title", exact: true });
    const unsaved = () => page.getByRole("dialog", { name: "Unsaved changes", exact: true });
    const back = () => page.getByRole("button", { name: "Back to posts", exact: true }).click();
    await titleField().fill("Keep this edit"); await back();
    await page.screenshot({ path: "/tmp/next-four-navigation-desktop.png" });
    await unsaved().getByRole("button", { name: "Stay here", exact: true }).click();
    assert.equal(await titleField().inputValue(), "Keep this edit");
    await back(); await unsaved().getByRole("button", { name: "Discard changes", exact: true }).click();
    await page.getByRole("button", { name: /^Older saved post/ }).click();
    assert.equal(await titleField().inputValue(), "Older saved post");
    await titleField().fill("Save before leaving"); await back();
    await unsaved().getByRole("button", { name: "Save and continue", exact: true }).click();
    await page.getByRole("button", { name: /^Save before leaving/ }).click();
    assert.equal(await titleField().inputValue(), "Save before leaving");
    documentFailure = true;
    await titleField().fill("Do not lose failed edits"); await back();
    await unsaved().getByRole("button", { name: "Save and continue", exact: true }).click();
    await unsaved().getByRole("alert").waitFor();
    await unsaved().getByRole("button", { name: "Stay here", exact: true }).click();
    assert.equal(await titleField().inputValue(), "Do not lose failed edits");
    documentFailure = false; documentDelay = 700;
    await titleField().fill("First request");
    await page.getByRole("button", { name: "Save draft", exact: true }).first().click();
    await eventually(() => assert.ok(writes.some((write) => write.source?.includes("First request"))), "Slow document save starts");
    await titleField().fill("Newer request"); await back();
    await unsaved().getByText("Save this draft before leaving?", { exact: true }).waitFor();
    assert.ok(!docs.get("posts/old.mdx").includes("Newer request"), "The old response does not save newer typing");
    await unsaved().getByRole("button", { name: "Save and continue", exact: true }).click();
    await page.getByRole("button", { name: /^Newer request/ }).click();
    await eventually(async () => assert.equal(await titleField().inputValue(), "Newer request"), "Document opens before reload");
    documentDelay = 0;
    log("Round trip: unknown frontmatter, comments and empty description survive body edits");
    const originalHeader = '---\n# Keep this annotation\ntitle: Newer request\ndate: 2026-10-24\ndescription: ""\ncustom:\n  nested: [one, two]\n---\n';
    docs.set("posts/old.mdx", originalHeader + "Old saved body.");
    await page.reload(); await titleField().waitFor();
    await chooseEditorMode(page, "Source");
    await page.locator(".cm-content").fill("Body edit with preserved metadata.\n");
    await eventually(() => assert.equal(docs.get("posts/old.mdx"), originalHeader + "Body edit with preserved metadata.\n"), "Byte-preserving body autosave");
    await page.reload(); await titleField().waitFor();
    await page.getByRole("button", { name: "Inspector", exact: true }).click();
    assert.equal(await page.getByLabel("Description", { exact: true }).inputValue(), "");
    log("Version history: one row for each edit, comparisons in place and a keyboard that keeps its focus");
    const inspector = page.locator("#site-admin-inspector");
    const edit = (saves) => inspector.getByRole("listitem").filter({ has: page.getByRole("button", { name: new RegExp(`${saves} saves · QA$`) }) });
    const isFocused = (locator, label) => eventually(async () => assert.ok(await locator.evaluate((node) => node === document.activeElement)), label);
    const currentEdit = edit(3).getByRole("button", { name: /saves · QA$/ });
    await currentEdit.focus();
    assert.equal(await inspector.getByRole("button", { name: /^Restore / }).count(), 12, "The list starts with the last 12 edits");
    await page.keyboard.press("Enter");
    assert.equal(await currentEdit.getAttribute("aria-expanded"), "true");
    assert.equal(await edit(3).getByRole("button", { name: /^Restore / }).count(), 4, "An open edit adds a row for each save");
    const compareSave = inspector.getByRole("button", { name: /^(Compare|Hide) .+:17 [AP]M$/ });
    await compareSave.focus(); await page.keyboard.press("Enter");
    const changedTitle = inspector.getByText("Title of current-middle", { exact: true });
    await changedTitle.waitFor(); await isFocused(compareSave, "Comparing keeps the focus");
    const nextSave = inspector.getByRole("button", { name: /^Compare .+:10 [AP]M$/ });
    const [comparedAt, changesAt, nextAt] = await Promise.all([compareSave, changedTitle, nextSave].map(async (locator) => (await locator.boundingBox()).y));
    assert.ok(comparedAt < changesAt && changesAt < nextAt, "The changes appear below the save they belong to");
    await page.keyboard.press("Enter"); await changedTitle.waitFor({ state: "detached" });
    await currentEdit.click(); assert.equal(await compareSave.count(), 0);
    const older = inspector.getByRole("button", { name: "Show older versions", exact: true });
    await older.focus(); await page.keyboard.press("Enter"); await older.waitFor({ state: "detached" });
    await isFocused(inspector.getByRole("button", { name: /^Compare Sep 10,/ }), "Older edits receive the focus");
    log("Version restore: semantic comparison, explicit confirmation and no publication");
    const restoreEdit = edit(2).getByRole("button", { name: /^Restore / });
    await restoreEdit.focus(); await page.keyboard.press("Enter");
    const restore = page.getByRole("dialog", { name: "Restore earlier draft?", exact: true });
    await restore.getByText("Restored draft", { exact: true }).first().waitFor();
    assert.equal(writes.some((write) => write.restore), false);
    await page.keyboard.press("Escape"); await restore.waitFor({ state: "detached" });
    await isFocused(restoreEdit, "Escape goes back to the list");
    assert.equal(await inspector.getAttribute("data-open"), "true", "Escape leaves the Inspector open");
    // Saving first reloads the list, which is still loading when the confirmation opens.
    versionListDelay = 1_500;
    await page.getByLabel("Description", { exact: true }).fill("Saved before restoring");
    await restoreEdit.click(); await unsaved().getByRole("button", { name: "Save and continue", exact: true }).click();
    await restore.getByRole("button", { name: "Cancel", exact: true }).click();
    versionListDelay = 0;
    await eventually(async () => assert.equal(await restoreEdit.getAttribute("aria-disabled"), "false"), "The version list finishes loading after a canceled restore");
    await page.setViewportSize({ width: 390, height: 844 });
    await currentEdit.click();
    assert.ok(await currentEdit.evaluate((node) => { const list = node.closest("ul"); return list.scrollWidth <= list.clientWidth; }), "The version list fits a phone");
    await restoreEdit.click();
    const restoreBox = await restore.boundingBox();
    assert.ok(restoreBox && restoreBox.x >= 0 && restoreBox.x + restoreBox.width <= 391 && restoreBox.y >= 0 && restoreBox.y + restoreBox.height <= 845, "Mobile restore confirmation fits the viewport");
    await page.screenshot({ path: "/tmp/next-four-restore-mobile.png" });
    await restore.getByRole("button", { name: "Restore draft", exact: true }).click();
    await eventually(async () => assert.equal(await titleField().inputValue(), "Earlier post"), "Restore refreshes the current draft");
    assert.equal(fixture.jobs.length, 0, "Restoring never publishes");
    await page.setViewportSize({ width: 1440, height: 1000 });
    log("Deleted posts: deletion, preview, browser Back and restoring to drafts");
    await page.getByRole("button", { name: "Inspector", exact: true }).click();
    await page.locator("summary").filter({ hasText: "Danger zone" }).click();
    await page.getByRole("button", { name: "Delete post", exact: true }).click();
    await page.getByText("Earlier post deleted from drafts.", { exact: false }).waitFor();
    assert.equal(docs.has("posts/old.mdx"), false);
    const deletedPosts = page.getByRole("dialog", { name: "Deleted posts", exact: true });
    // Back must lead to a list here, not to the address of the deleted post.
    await page.getByRole("button", { name: /^Pages\s+\d+ items$/ }).click();
    await page.getByRole("button", { name: /^Posts\s+\d+ items$/ }).click();
    await page.getByRole("button", { name: "Deleted posts", exact: true }).click();
    await deletedPosts.getByText(/^old · deleted .+ by QA$/).waitFor();
    await page.goBack();
    await deletedPosts.waitFor({ state: "hidden" });
    await page.goto(`${origin}/site-admin?area=content&view=posts`);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole("button", { name: "Deleted posts", exact: true }).click();
    await deletedPosts.getByRole("button", { name: "View Earlier post", exact: true }).click();
    await deletedPosts.getByText("Earlier body.", { exact: true }).waitFor();
    const deletedBox = await deletedPosts.boundingBox();
    assert.ok(deletedBox && deletedBox.x >= 0 && deletedBox.x + deletedBox.width <= 391 && deletedBox.y >= 0 && deletedBox.y + deletedBox.height <= 845, "Mobile deleted list fits the viewport");
    await page.screenshot({ path: "/tmp/followup-deleted-posts-mobile.png" });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await deletedPosts.getByRole("button", { name: "Restore Earlier post", exact: true }).click();
    await page.getByText("Earlier post restored to drafts.", { exact: false }).waitFor();
    assert.equal(await titleField().inputValue(), "Earlier post", "The restored post opens in the editor");
    assert.equal(docs.get("posts/old.mdx"), historySource);
    log("Renaming: the renamed post opens without waiting for itself");
    await page.getByRole("button", { name: "Inspector", exact: true }).click();
    await page.getByRole("textbox", { name: "Slug", exact: true }).fill("old-renamed");
    await page.getByRole("button", { name: "Rename", exact: true }).click();
    await page.getByText("Earlier post renamed in drafts.", { exact: false }).waitFor();
    assert.equal(await titleField().inputValue(), "Earlier post");
    assert.equal(docs.get("posts/old-renamed.mdx"), historySource);
    docs.delete("posts/old-renamed.mdx");
    assert.equal(fixture.jobs.length, 0, "Deleting, restoring and renaming never publish");
    docs.set("posts/old.mdx", "---\ntitle: Older saved post\ndate: 2026-10-24\n---\nOld saved body.");
    modified["posts/old.mdx"] = Date.parse("2000-01-01");
    await page.goto(`${origin}/site-admin?area=content&view=posts`);
    const task = () => page.getByRole("combobox", { name: "Content task filter", exact: true });
    log("Task lists: pending, hidden, issues, modified time and retained page hierarchy");
    const libraryRow = (title) => page.getByRole("listitem").filter({ has: page.getByRole("button", { name: title }) });
    await libraryRow(/^Pending post/).getByText("Not yet published", { exact: true }).waitFor();
    assert.equal(await libraryRow(/^Older saved post/).getByText(/published|Hidden|Live|issue/i).count(), 0, "A post that is fine has no badge");
    await task().selectOption("pending");
    await eventually(async () => assert.equal(await page.getByRole("button", { name: /Older saved post/ }).count(), 0), "Pending filter hides the Live post");
    await task().selectOption("recent");
    assert.equal(await page.getByRole("button", { name: /Older saved post/ }).count(), 0, "A recent publication date is not a recent save");
    await task().selectOption("all");
    await page.getByRole("button", { name: "Pin Pending post", exact: true }).click();
    await page.reload();
    await page.getByRole("button", { name: "Unpin Pending post", exact: true }).waitFor();
    await task().selectOption("pinned");
    await page.getByRole("button", { name: /^Pending post.*Not yet published/ }).click();
    await page.getByRole("button", { name: "Back to posts", exact: true }).click();
    assert.equal(await task().inputValue(), "pinned");
    await page.getByRole("button", { name: /^Pages\s+\d+ items$/ }).click();
    await task().selectOption("hidden");
    await page.getByRole("button", { name: "Empty guide", exact: true }).waitFor();
    assert.equal(await page.getByRole("button", { name: "Getting started", exact: true }).count(), 0);
    await task().selectOption("issues");
    await page.screenshot({ path: "/tmp/followup-content-tasks-desktop.png" });
    await page.getByRole("button", { name: "Empty guide", exact: true }).click();
    await page.getByRole("button", { name: "Add body content.", exact: true }).click();
    await eventually(async () => assert.equal(await page.locator('.ProseMirror, .cm-content').filter({ visible: true }).first().evaluate((el) => el.contains(document.activeElement)), true), "Issue focuses body editor");
    await page.getByRole("button", { name: "Back to pages", exact: true }).click();
    await page.getByRole("button", { name: "docs/broken", exact: true }).click();
    const raw = page.locator(".cm-content");
    await raw.fill("---\ntitle: Repaired page\n---\nRepaired content.");
    await page.waitForTimeout(1800);
    assert.equal(writes.some((write) => write.path === "pages/docs/broken.mdx"), false, "Source repairs wait for explicit save");
    await page.getByRole("button", { name: "Save draft", exact: true }).first().click();
    await page.getByRole("textbox", { name: "Title", exact: true }).waitFor();
    assert.equal(await page.getByRole("textbox", { name: "Title", exact: true }).inputValue(), "Repaired page");
    log("Preview: real local renderer, published context, themes, mobile width, failure retention and return position");
    await page.getByRole("button", { name: "Preview draft", exact: true }).scrollIntoViewIfNeeded();
    const position = await page.evaluate(() => window.scrollY);
    await page.getByRole("button", { name: "Preview draft", exact: true }).click();
    const preview = page.getByRole("dialog", { name: "Page preview", exact: true });
    await preview.getByRole("status").filter({ hasText: /^(Draft in|Approximate rendering)/ }).waitFor();
    await preview.getByRole("combobox", { name: "Preview theme" }).selectOption("dark");
    await preview.getByRole("button", { name: "Mobile", exact: true }).click();
    await eventually(async () => assert.equal(await preview.locator("iframe").contentFrame().locator("html").getAttribute("data-theme"), "dark"), "Dark preview");
    const box = await preview.locator("iframe").boundingBox(); assert.ok(box.width <= 391);
    await page.screenshot({ path: "/tmp/followup-page-preview-desktop.png" });
    await page.keyboard.press("Escape");
    await eventually(async () => assert.ok(Math.abs(await page.evaluate(() => window.scrollY) - position) < 3), "Preview returns to editor position");
    assert.equal(await page.getByRole("textbox", { name: "Title", exact: true }).inputValue(), "Repaired page");
    await page.getByRole("button", { name: /^Posts\s+\d+ items$/ }).click();
    await task().selectOption("all");
    const navigation = page.getByRole("navigation", { name: "Content", exact: true });
    await navigation.getByTitle("Posts: saved changes are not published yet", { exact: true }).waitFor();
    assert.equal(await navigation.getByTitle(/^(News|Publications): /).count(), 0, "A list with nothing to publish has no mark");
    await page.getByRole("button", { name: /Pending post.*Not yet published/ }).click();
    const titleInput = page.getByRole("textbox", { name: "Title", exact: true });
    assert.equal(await page.getByRole("link", { name: "View live", exact: true }).getAttribute("href"), "/blog/pending", "A pending edit does not hide the published original");
    await titleInput.fill("");
    await eventually(async () => assert.equal(matter(docs.get("posts/pending.mdx"), {}).data.title, ""), "Blank title is saved as an incomplete draft");
    await page.getByRole("button", { name: "Publish…", exact: true }).click();
    const reviewDialog = page.getByRole("dialog", { name: "Publish to the test site", exact: true });
    assert.equal(await reviewDialog.getByLabel("Changes to publish", { exact: true }).inputValue(), "document:posts/pending.mdx");
    await reviewDialog.getByRole("heading", { name: "Needs attention before publishing" }).waitFor();
    assert.equal(await reviewDialog.getByRole("button", { name: "Publish", exact: true }).isDisabled(), true);
    await page.screenshot({ path: "/tmp/four-items-publication-validation-desktop.png" });
    await reviewDialog.getByRole("heading", { name: "Pending post", exact: true }).waitFor();
    await reviewDialog.getByRole("button", { name: "Pending post · Add a title.", exact: true }).click();
    await eventually(async () => assert.equal(await titleInput.evaluate((el) => el === document.activeElement), true), "Publication issue returns to the exact field");
    await page.getByRole("button", { name: "Add a title.", exact: true }).click();
    await eventually(async () => assert.equal(await titleInput.evaluate((el) => el === document.activeElement), true), "Issue focuses the title field");
    await titleInput.fill("Pending post");
    await page.getByRole("button", { name: "Inspector", exact: true }).click();
    const date = page.locator('[data-document-field="date"]');
    await date.fill("");
    await eventually(async () => assert.equal(matter(docs.get("posts/pending.mdx"), {}).data.date, ""), "Blank date survives autosave");
    await page.locator("[data-inspector-close]").click();
    await page.getByRole("button", { name: "Choose a valid publication date.", exact: true }).click();
    await eventually(async () => assert.equal(await date.evaluate((el) => el === document.activeElement), true), "Issue focuses metadata inside Inspector");
    await date.fill("2000-01-01");
    await eventually(async () => {
      const savedDate = matter(docs.get("posts/pending.mdx"), {}).data.date;
      assert.equal(savedDate instanceof Date ? savedDate.toISOString().slice(0, 10) : savedDate, "2000-01-01");
    }, "Valid date is saved before navigating away");
    await page.locator("[data-inspector-close]").click();
    log("Broken formula: listed for a public post, leads back to its text and never blocks publication");
    const writeBody = async (body) => {
      await page.locator(".cm-content").fill(body);
      await eventually(() => assert.equal(matter(docs.get("posts/pending.mdx"), {}).content.trim(), body), "Body autosave");
    };
    await chooseEditorMode(page, "Source");
    await writeBody("$$\\begin{align}\na &= b\n\\end{align}$$\n\nThis text became part of the formula.");
    await page.getByRole("button", { name: "Publish…", exact: true }).click();
    await reviewDialog.getByLabel("Changes to publish", { exact: true }).selectOption("all");
    const warning = reviewDialog.getByRole("region", { name: "Publication warnings", exact: true }).getByRole("button");
    await warning.filter({ hasText: "Pending post · This formula will not display correctly: “\\begin{align} a &= b" }).waitFor();
    // A hidden page without text can wait, so its warning does not stand beside the others.
    await reviewDialog.getByText("1 note about other content", { exact: true }).waitFor();
    assert.equal(await reviewDialog.getByRole("heading", { name: "Needs attention before publishing" }).count(), 0);
    assert.equal(await reviewDialog.getByRole("button", { name: "Publish all changes", exact: true }).isEnabled(), true);
    await page.screenshot({ path: "/tmp/followup-formula-warning-desktop.png" });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(await reviewDialog.evaluate((node) => node.scrollWidth <= node.clientWidth), "A long formula fits a phone");
    await page.screenshot({ path: "/tmp/followup-formula-warning-mobile.png" });
    await page.setViewportSize({ width: 1440, height: 1000 });
    await warning.click();
    await eventually(async () => assert.equal(await page.locator('[data-document-field="body"]').evaluate((el) => el.contains(document.activeElement)), true), "A warning returns to the text");
    await chooseEditorMode(page, "Source");
    await writeBody("Changed post body.");
    await chooseEditorMode(page, "Write");
    await page.getByRole("button", { name: "Back to posts", exact: true }).click();
    await page.getByRole("button", { name: /Announcements/ }).first().click();
    await page.getByRole("textbox", { name: "Second column label" }).fill("中文");
    const leftEditor = page.getByRole("textbox", { name: "First column label" }).locator("..");
    await chooseEditorMode(leftEditor, "Source");
    const leftSource = "## English notice\n\nHello from the draft.\n\n---\n\nAfter an internal divider.";
    await leftEditor.locator(".cm-content").fill(leftSource);
    await eventually(() => {
      assert.deepEqual(notice.columnNames, ["", "中文"]);
      assert.equal(notice.columnBreakAt, leftSource.length + 2);
    }, "Named columns and independent divider persist to the mock server");
    await page.getByRole("button", { name: "Preview collapsed" }).click();
    await preview.frameLocator("iframe").getByText("Short notice", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Preview expanded" }).click();
    assert.equal(await preview.getByRole("combobox", { name: "Announcement display" }).inputValue(), "expanded");
    await eventually(async () => assert.equal(await preview.locator("iframe").contentFrame().locator('.site-announcement__layout[data-columns="true"]').count(), 1), "Bilingual draft announcement uses two columns");
    await preview.locator("iframe").contentFrame().getByText("Hello from the draft.", { exact: true }).waitFor();
    const columns = preview.frameLocator("iframe").locator('.site-announcement__layout[data-columns="true"] > *');
    await columns.first().getByText("After an internal divider.", { exact: true }).waitFor();
    await columns.last().getByText("这是一条草稿。", { exact: true }).waitFor();
    previewFailure = true;
    await preview.getByRole("combobox", { name: "Announcement display" }).selectOption("compact");
    await preview.getByRole("alert").waitFor(); assert.equal(await preview.locator("iframe").count(), 1);
    previewFailure = false;
    await preview.getByRole("button", { name: "Retry", exact: true }).click();
    await preview.getByRole("status").filter({ hasText: /^(Draft in|Approximate rendering)/ }).waitFor();
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    assert.equal(await page.locator("nextjs-portal").count(), 0, "No framework error overlay");
    await page.screenshot({ path: "/tmp/followup-page-preview-mobile.png" });
    await page.keyboard.press("Escape");
    await page.getByRole("combobox", { name: "Browse content", exact: true }).selectOption("pin:posts:pending");
    await eventually(async () => assert.equal(await page.getByRole("textbox", { name: "Title", exact: true }).inputValue(), "Pending post"), "Pinned content remains reachable on mobile");
    await page.getByRole("button", { name: "Preview draft", exact: true }).click();
    await preview.getByRole("status").filter({ hasText: /^Draft in/ }).waitFor();
    await preview.getByRole("checkbox", { name: "Include announcement" }).uncheck();
    await preview.getByRole("status").filter({ hasText: /^Draft in/ }).waitFor();
    await preview.locator("iframe").contentFrame().getByRole("heading", { name: "Pending post", exact: true }).waitFor();
    await eventually(async () => {
      await preview.locator("iframe").contentFrame().locator('[aria-label="Post metadata"]').scrollIntoViewIfNeeded();
      await preview.locator("iframe").contentFrame().getByText("January 1, 2000", { exact: true }).waitFor();
    }, "Mobile preview metadata remains attached after iframe refresh");
    await page.screenshot({ path: "/tmp/four-items-page-preview-mobile.png" });
    await page.keyboard.press("Escape");
    log("Public article: accessible outline, active section, deep link, focus and mobile geometry");
    await page.goto(`${origin}/blog/when-an-ai-agent-says-i-who-are-we-trusting`);
    const outline = page.locator("details.mdx-post__outline");
    const summaryHeight = (await outline.locator("summary").boundingBox()).height;
    await outline.locator("summary").click();
    const links = page.getByRole("navigation", { name: "Article contents" }).getByRole("link");
    assert.ok(await links.count() >= 3);
    const target = decodeURIComponent((await links.last().getAttribute("href")).slice(1));
    await links.last().click();
    await eventually(async () => assert.equal(await page.evaluate(() => document.activeElement?.id), target), "Outline focuses the heading");
    assert.equal(await outline.getAttribute("open"), null);
    await eventually(async () => assert.equal(await outline.locator('a[aria-current="true"]').getAttribute("href"), `#${encodeURIComponent(target)}`), "Current section follows scroll");
    assert.equal((await outline.locator("summary").boundingBox()).height, summaryHeight, "Long section titles do not resize the sticky outline");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    // The heading takes the focus while the page still glides to it. A click before it stands still stops it halfway.
    let restingPlace; await eventually(async () => { const before = restingPlace; restingPlace = await page.evaluate(() => scrollY); assert.equal(restingPlace, before); }, "The article stands still after the jump");
    await outline.locator("summary").click();
    await page.waitForTimeout(500);
    await eventually(async () => assert.equal(await outline.locator('a[aria-current="true"]').getAttribute("href"), `#${encodeURIComponent(target)}`), "Opening the outline does not move the article or change the current section");
    await page.screenshot({ path: "/tmp/followup-article-outline-mobile.png" });
    log("Media: draft/published usage, safe deletion, image descriptions and mobile reuse");
    await page.goto(`${origin}/site-admin?area=media`);
    const library = page.getByRole("region", { name: "Media library", exact: true });
    const item = (name) => library.getByRole("article").filter({ hasText: name });
    await item("Used portrait.png").waitFor();
    assert.equal(await item("Used portrait.png").getByRole("button", { name: "Delete", exact: true }).isDisabled(), true);
    assert.equal(await item("Unverified image.png").getByRole("button", { name: "Delete", exact: true }).isDisabled(), true);
    await item("Used portrait.png").locator("summary").click();
    await item("Used portrait.png").getByText("production / published", { exact: true }).waitFor();
    await library.getByRole("combobox", { name: "Media usage" }).selectOption("unused");
    assert.equal(await library.getByRole("article").count(), 1);
    await item("Reusable diagram.png").locator("summary").click();
    await item("Reusable diagram.png").getByRole("textbox", { name: "Image description (alt text)" }).fill("A useful diagram ");
    await item("Reusable diagram.png").getByRole("button", { name: "Copy image Markdown", exact: true }).click();
    assert.match(await page.evaluate(() => window.__qaClipboard), /^!\[A useful diagram \]\(/);
    await item("Reusable diagram.png").getByRole("button", { name: "Delete", exact: true }).click();
    await library.getByText("This image is still used by a published document.", { exact: true }).waitFor();
    assert.equal(await item("Reusable diagram.png").count(), 1, "A fresh server reference check overrides stale unused UI state");
    staleAssetReference = false;
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.screenshot({ path: "/tmp/followup-media-desktop.png" });
    await page.setViewportSize({ width: 390, height: 844 });
    await item("Reusable diagram.png").scrollIntoViewIfNeeded();
    await page.screenshot({ path: "/tmp/followup-media-mobile.png", animations: "disabled" });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await item("Reusable diagram.png").getByRole("button", { name: "Delete", exact: true }).click();
    await item("Reusable diagram.png").waitFor({ state: "detached" });
    await library.getByText("No file matches.", { exact: false }).waitFor();
    media.push({ ...media[0], key: "elsewhere", filename: "Uploaded elsewhere.png", references: [] });
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    await item("Uploaded elsewhere.png").waitFor();
    log("Calendar sync: status on Publish, and a warning on other tabs only when someone must act");
    const calendarWarning = page.locator(".ds-status-notice").filter({ hasText: "Calendar sync:" });
    for (const [hoursAgo, title] of [[59, "No update for over 24 hours"], [1, "Up to date"]]) {
      fixture.setCalendarSync({ source: "Jinnkunn Docs", loginExpiresAt: null, lastSyncedAt: new Date(Date.now() - hoursAgo * 3_600_000).toISOString() });
      const stale = hoursAgo > 24;
      await page.goto(`${origin}/site-admin?area=release`);
      const card = page.locator("section > *").filter({ has: page.getByText("Calendar sync", { exact: true }) });
      await card.getByText("Jinnkunn Docs", { exact: true }).waitFor();
      await card.getByRole("heading", { name: title, exact: true }).waitFor();
      assert.equal(await card.getByText("Needs attention", { exact: true }).count(), stale ? 1 : 0);
      assert.equal(await calendarWarning.count(), 0, "Publish shows the status once");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      const summaryLoaded = page.waitForResponse((response) => response.url().endsWith("/api/site-admin/mobile/summary"));
      await page.goto(`${origin}/site-admin?area=media`);
      await summaryLoaded;
      if (stale) await calendarWarning.getByText(/sign in again\.$/).waitFor();
      else await eventually(async () => assert.equal(await calendarWarning.count(), 0), "A recent sync needs no warning");
    }
    log("Page Write: block positions and caret survive selection, paragraph edits and autosave");
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.goto(`${origin}/site-admin?area=content&view=pages&kind=pages&id=docs%2Fstart`);
    const savedParagraph = await checkWriteBlockStability(page);
    assert.ok(docs.get("pages/docs/start.mdx").includes(savedParagraph));
    assert.equal(await page.getByRole("link", { name: "View live", exact: true }).getAttribute("href"), "/docs/start", "A page has the address that visitors use");
    await page.getByRole("button", { name: "Preview draft", exact: true }).click();
    await preview.getByRole("status").filter({ hasText: "Draft in the public page shell" }).waitFor();
    const draftBody = preview.frameLocator("iframe").locator(".notion-root > .mdx-post__body");
    await draftBody.getByText(savedParagraph, { exact: true }).waitFor();
    await checkParagraphSpacing(draftBody);
    await page.keyboard.press("Escape");

    log("Course: the classes of a term, topics typed one after another, autosave and the public page");
    await page.goto(`${origin}/site-admin?area=content&view=pages`);
    await checkCourseAuthoring({ page, docs, eventually });
    await page.goto(`${origin}/site-admin?area=content&view=pages&kind=pages&id=docs%2Fstart`);

    log("Page access: passwords are write-only, changes are reviewed, and stale saves are rejected");
    const openAccess = async () => {
      await page.getByRole("button", { name: "Inspector", exact: true }).click();
      const access = page.getByRole("region", { name: "Page access", exact: true });
      await access.getByRole("combobox", { name: "Who can open it", exact: true }).waitFor();
      return access;
    };
    let access = await openAccess();
    const authMode = () => access.getByRole("combobox", { name: "Who can open it", exact: true });
    const saveAccess = () => access.getByRole("button", { name: "Save access", exact: true });
    const newPassword = () => access.getByLabel("New password", { exact: true });
    assert.equal(await authMode().inputValue(), "public");
    await authMode().selectOption("password");
    assert.equal(await saveAccess().isDisabled(), true);
    await access.getByLabel("Password", { exact: true }).fill("fixture-password-first");
    await saveAccess().click();
    await access.getByText("Access saved. It changes on the site when you publish.").waitFor();
    assert.equal(await newPassword().inputValue(), "");
    await newPassword().fill("fixture-password-stale");
    protectionVersion++;
    await saveAccess().click();
    await access.getByRole("alert").getByText("Access rules changed. Reload page access before saving.").waitFor();
    assert.equal(await saveAccess().isDisabled(), true);
    await access.getByRole("button", { name: "Reload access", exact: true }).click();
    assert.equal(await newPassword().inputValue(), "");
    await newPassword().fill("fixture-password-updated");
    await saveAccess().click();
    await access.getByText("Access saved. It changes on the site when you publish.").waitFor();
    await page.goto(`${origin}/site-admin?area=release`);
    await page.getByRole("button", { name: "Publish…", exact: true }).click();
    const accessReview = page.getByRole("dialog", { name: "Publish to the test site", exact: true });
    const accessChange = accessReview.locator("li").filter({ has: page.getByRole("heading", { name: /^Page access/ }) }).last();
    await accessChange.getByRole("link", { name: "/docs/start", exact: true }).waitFor();
    await accessChange.getByText("Advanced source comparison", { exact: true }).click();
    assert.doesNotMatch(await accessChange.innerText(), /fixture-(?:verifier|password)/);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${origin}/site-admin?area=content&view=pages&kind=pages&id=docs%2Fstart`);
    access = await openAccess();
    assert.equal(await authMode().inputValue(), "password");
    assert.equal(await newPassword().inputValue(), "");
    await page.screenshot({ path: "/tmp/followup-page-access-mobile.png", animations: "disabled" });
    await authMode().selectOption("public");
    await access.getByRole("button", { name: "Remove protection", exact: true }).click();
    await access.getByText("Access saved. It changes on the site when you publish.").waitFor();
    assert.equal(await authMode().inputValue(), "public");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);

    assert.deepEqual(errors, []);
    assert.deepEqual(fixture.unexpected, []);
    assert.equal(fixture.jobs.length, 0, "These flows never publish");
    const unexpectedConsole = consoleWarnings.filter((message) => !message.startsWith("Failed to load resource: net::ERR_BLOCKED_BY_CLIENT") && !/^Failed to load resource: the server responded with a status of (503|409)/.test(message));
    assert.deepEqual(unexpectedConsole, []);
    log(`PASS: ${writes.length} isolated draft writes, ${previews.length} read-only previews, no live changes; ${blocked.length} external resources intentionally blocked`);
    await context.close();
  } catch (error) {
    if (page) console.error(await page.evaluate(() => ({ scrollY, height: innerHeight, documentHeight: document.documentElement.scrollHeight, nav: document.getElementById("site-nav")?.getBoundingClientRect().toJSON(), headings: [...document.querySelectorAll(".mdx-post__body h2, .mdx-post__body h3")].map((el) => ({ id: el.id, top: el.getBoundingClientRect().top })), active: document.querySelector('.mdx-post__outline a[aria-current="true"]')?.getAttribute("href") })).catch(() => null));
    if (page) { await page.screenshot({ path: "/tmp/followup-workflow-failure.png" }).catch(() => {}); console.error((await page.locator("body").innerText().catch(() => "")).slice(-6500)); }
    throw error;
  } finally {
    await browser?.close(); await server.stop();
  }
}
main().catch((error) => { console.error(error.stack || error); process.exitCode = 1; });
