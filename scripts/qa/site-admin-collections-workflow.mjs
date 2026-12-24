#!/usr/bin/env node
import assert from "node:assert/strict";
import { launchBrowser } from "../_lib/playwright.mjs";
import { chooseEditorMode, editorOptions } from "../_lib/site-admin-editor-options.mjs";
import { PNG } from "pngjs";
import { COURSE_PAGE, createCollectionsFixture, LOOKUP_PAPER } from "../_lib/site-admin-collections-fixture.mjs";
import { createNextAuthSessionCookie } from "../_lib/site-admin-auth-cookie.mjs";
import { ensureNextBuild, findAvailablePort, startNextServer, waitForHttp } from "../_lib/local-next.mjs";

let origin = "";
const log = (message) => console.log(`[collections-workflow] ${message}`);
async function eventually(check, label, timeout = 12_000) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try { await check(); return; } catch (error) { last = error; }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${label}: ${last?.message || "timeout"}`);
}
async function main() {
  log("Browser plugin not available; using the repository's isolated Playwright workflow");
  // Synthetic local authentication; no deployment credentials or production session are used.
  Object.assign(process.env, { SITE_ADMIN_STORAGE: "local", SITE_ADMIN_EMAILS: "collections-qa@example.test",
    NEXTAUTH_SECRET: "isolated-collections-workflow-secret", NEXTAUTH_URL: origin,
    CONTENT_SYNC_MODE: "stubs", CLOUDFLARE_API_TOKEN: "", CF_API_TOKEN: "", CLOUDFLARE_ACCOUNT_ID: "", CF_ACCOUNT_ID: "", DEPLOY_HOOK_URL: "" });
  ensureNextBuild();
  const port = await findAvailablePort();
  const localOrigin = `http://127.0.0.1:${port}`;
  // Pin the staging hostname to loopback, including sandboxed iframe requests
  // that Chromium may send outside Playwright's OOPIF route interception.
  origin = `http://staging.jinkunchen.com:${port}`;
  process.env.NEXTAUTH_URL = origin;
  const server = startNextServer({ port });
  let browser, qaPage, qaFixture;
  let previewFailure = false;
  const blockedRequests = [];
  const missingResources = [];
  try {
    await waitForHttp(localOrigin);
    const auth = await createNextAuthSessionCookie();
    assert.equal(auth.ok, true, auth.reason);
    browser = await launchBrowser({ args: ["--host-resolver-rules=MAP staging.jinkunchen.com 127.0.0.1", "--no-proxy-server"] });
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    const cookies = auth.cookie.split("; ").filter((part) => !part.startsWith("__Secure-")).map((part) => {
      const index = part.indexOf("=");
      return { name: part.slice(0, index), value: part.slice(index + 1), url: origin, secure: false };
    });
    await context.addCookies(cookies);
    const fromLocalServer = async (route, url) => {
      const response = await route.fetch({ url: `${localOrigin}${url.pathname}${url.search}`, headers: { ...route.request().headers(), cookie: auth.cookie }, maxRedirects: 0 });
      await route.fulfill({ response });
    };
    const fixture = createCollectionsFixture({ pages: [COURSE_PAGE] });
    const qaPosts = [
      { slug: "when-an-ai-agent-says-i-who-are-we-trusting", title: "Long title: When an AI Agent Says I, Who Are We Trusting? A publication title that must never overlap the date column", dateText: "October 4, 2026", dateIso: "2026-10-04", href: "/blog/when-an-ai-agent-says-i-who-are-we-trusting", version: "fixture-post-one" },
      { slug: "when-ai-reasoning-starts-to-drift", title: "Another fixture post", dateText: "October 3, 2026", dateIso: "2026-10-03", href: "/blog/when-ai-reasoning-starts-to-drift", version: "fixture-post-two" },
    ];
    qaFixture = fixture;
    // Simulate the staging hostname without ever contacting staging. Only GET assets/document
    // are fetched from the local Next server; every admin API is an in-memory fixture.
    await context.route("**/*", async (route) => {
      const req = route.request(), url = new URL(req.url());
      if (url.origin !== origin) { blockedRequests.push(req.url()); return route.abort("blockedbyclient"); }
      if (["/api/site-admin/preview/page", "/api/site-admin/preview/mdx"].includes(url.pathname)) {
        if (previewFailure) return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Fixture preview unavailable" }) });
        const response = await route.fetch({ url: `${localOrigin}${url.pathname}`, headers: { ...req.headers(), cookie: auth.cookie }, maxRedirects: 0 });
        return route.fulfill({ response });
      }
      if (req.method() === "GET" && url.pathname === "/api/site-admin/posts") return route.fulfill({ contentType: "application/json", body: JSON.stringify({ count: qaPosts.length, posts: qaPosts }) });
      if (req.method() === "GET" && url.pathname.startsWith("/api/site-admin/posts/")) {
        const post = qaPosts.find((item) => item.slug === url.pathname.split("/").at(-1));
        if (post) return route.fulfill({ contentType: "application/json", body: JSON.stringify({ ...post, source: `---\ntitle: ${JSON.stringify(post.title)}\ndate: ${post.dateIso}\ndraft: false\n---\nFixture post body.`, body: "Fixture post body.", frontmatter: { title: post.title, date: post.dateIso, draft: false }, frontmatterKeys: ["title", "date", "draft"] }) });
      }
      if (url.pathname.startsWith("/api/site-admin/")) return fixture.handle(route);
      if (req.method() !== "GET") throw new Error(`Unexpected write outside fixture: ${req.url()}`);
      await fromLocalServer(route, url);
    });
    const page = await context.newPage();
    await page.addInitScript(() => {
      if (window !== window.top) return;
      const trace = JSON.parse(sessionStorage.getItem("qa-history-trace") || "[]");
      window.__qaHistoryTrace = trace;
      const record = (event, url, state) => {
        trace.push({ event, time: Math.round(performance.now()), current: location.href, url: url ?? null, index: state?.workspaceIndex ?? null, next: Boolean(state?.__NA) });
        if (trace.length > 100) trace.shift();
        sessionStorage.setItem("qa-history-trace", JSON.stringify(trace));
      };
      record("document", location.href, history.state);
      for (const method of ["pushState", "replaceState"]) {
        const native = History.prototype[method];
        History.prototype[method] = function (...args) { record(method, args[2], args[0]); return native.apply(this, args); };
      }
      addEventListener("popstate", (event) => record("popstate", location.href, event.state), true);
    });
    page.setDefaultTimeout(12_000);
    page.setDefaultNavigationTimeout(20_000);
    qaPage = page;
    const errors = [];
    const consoleMessages = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => {
      if (["error", "warning"].includes(message.type())) consoleMessages.push(message.text());
    });
    page.on("response", (response) => { if (response.status() === 404) missingResources.push(response.url()); });
    page.on("dialog", (dialog) => void dialog.accept());
    await page.goto(`${origin}/site-admin`);
    assert.match(await page.title(), /Site Admin/);
    assert.equal(new URL(page.url()).pathname, "/site-admin");
    await page.getByRole("heading", { name: "Content", exact: true, level: 1 }).waitFor();
    const open = async (label) => {
      await page.getByRole("button", { name: new RegExp(`^${label}\\s+\\d+ entr(?:y|ies)$`) }).click();
      await page.getByRole("heading", { name: label, exact: true }).waitFor();
    };
    const panel = () => page.getByRole("region", { name: /^Edit / });
    const saveButton = () => page.getByRole("button", { name: "Save draft", exact: true }).filter({ visible: true }).first();
    const publish = async (trigger = "Review entry", expectedScope) => {
      await page.getByRole("button", { name: trigger, exact: true }).filter({ visible: true }).click();
      const review = page.getByRole("dialog", { name: "Review publication" });
      await review.waitFor();
      if (expectedScope !== undefined) assert.equal(await review.getByLabel("Changes to publish", { exact: true }).inputValue(), expectedScope);
      await review.getByLabel("Changes to publish", { exact: true }).selectOption("all");
      assert.match(await review.innerText(), /saved changes from all sessions/);
      assert.match(await review.innerText(), /Publishing to: the test site/);
      await page.screenshot({ path: "/tmp/collections-workflow-publish-review.png", animations: "disabled" });
      await review.getByRole("button", { name: "Publish all changes", exact: true }).click();
      await review.waitFor({ state: "detached" });
    };
    const entry = (title) => page.locator("[data-entry-trigger]").filter({ hasText: title }).first();
    const saved = async (name, check) => {
      await eventually(() => check(fixture.entries(name)), `${name} saved`);
      await eventually(async () => {
        // In a list the save button keeps its label; the status line says that a save is running.
        const saving = page.getByRole("status").filter({ hasText: /^Saving draft/ });
        const readyToSave = page.getByRole("button", { name: "Save draft", exact: true })
          .and(page.locator("button:enabled"));
        assert.equal(await saving.or(readyToSave).count(), 0);
      }, `${name} save reconciled`);
    };

    log("Documents: long title geometry and returning to the filtered list");
    await page.getByRole("button", { name: /^Posts\s+2 items$/ }).click();
    const postRow = page.locator("li button").filter({ hasText: qaPosts[0].title });
    const titleBox = await postRow.locator("strong").boundingBox();
    const dateBox = await postRow.locator("small").boundingBox();
    assert.ok(titleBox && dateBox && titleBox.x + titleBox.width < dateBox.x, "Long post title must not overlap the date");
    await page.getByRole("textbox", { name: "Search posts, pages and entries", exact: true }).fill("Long title");
    await postRow.click();
    await page.getByRole("heading", { name: qaPosts[0].title, exact: true }).waitFor();
    log("Workspace: deep links, page-shell preview, reload, Back and Forward");
    await eventually(() => assert.equal(new URL(page.url()).searchParams.get("id"), qaPosts[0].slug), "document URL persisted");
    await chooseEditorMode(page, "Fragment preview");
    await page.getByText("Fixture post body.", { exact: true }).waitFor();
    await chooseEditorMode(page, "Source");
    previewFailure = true;
    await chooseEditorMode(page, "Fragment preview");
    await page.getByText("Fixture preview unavailable", { exact: true }).waitFor();
    assert.equal(await page.getByText("Fixture post body.", { exact: true }).isVisible(), true, "Failed refresh keeps the last successful preview");
    previewFailure = false;
    await page.getByRole("button", { name: "Retry preview", exact: true }).click();
    await page.getByText("Fixture preview unavailable", { exact: true }).waitFor({ state: "detached" });
    await chooseEditorMode(page, "Source");
    await page.getByRole("button", { name: "Preview draft", exact: true }).click();
    const pagePreview = page.getByRole("dialog", { name: "Page preview", exact: true });
    await pagePreview.locator("iframe").waitFor();
    assert.equal(await pagePreview.locator("iframe").getAttribute("sandbox"), "allow-same-origin", "Preview never enables scripts, forms or top navigation");
    await pagePreview.getByRole("status").filter({ hasText: /^(Draft in|Approximate rendering)/ }).waitFor();
    await pagePreview.frameLocator("iframe").getByRole("heading", { name: qaPosts[0].title, exact: true }).waitFor();
    await eventually(async () => assert.equal(await pagePreview.frameLocator("iframe").locator("body").evaluate(() => {
      const sheets = Array.from(document.querySelectorAll('link[rel="stylesheet"]'));
      return sheets.length > 0 && sheets.every((link) => Boolean(link.sheet));
    }), true), "Page-preview styles loaded before capture");
    await pagePreview.frameLocator("iframe").getByText("Fixture post body.", { exact: true }).waitFor();
    assert.equal(await pagePreview.frameLocator("iframe").getByRole("heading", { name: qaPosts[0].title, exact: true }).evaluate((heading) => getComputedStyle(heading).fontSize), "40px", "Preview uses public-page typography");
    const desktopFrame = await pagePreview.locator("iframe").boundingBox();
    assert.ok(desktopFrame.width >= 1000, "Desktop preview uses a desktop-width shell");
    const paintedPreview = PNG.sync.read(await pagePreview.locator("iframe").screenshot());
    let darkPixels = 0;
    for (let i = 0; i < paintedPreview.data.length; i += 4) {
      if (paintedPreview.data[i] < 140 && paintedPreview.data[i + 1] < 140 && paintedPreview.data[i + 2] < 140) darkPixels += 1;
    }
    assert.ok(darkPixels > 500, "Public-shell preview actually paints text, not a blank iframe");
    await page.screenshot({ path: "/tmp/collections-workflow-page-preview-desktop.png", animations: "disabled" });
    await pagePreview.getByRole("button", { name: "Mobile", exact: true }).click();
    const mobileFrame = await pagePreview.locator("iframe").boundingBox();
    assert.ok(mobileFrame.width <= 391, "Mobile preview uses a phone-width shell");
    await page.screenshot({ path: "/tmp/collections-workflow-page-preview-mobile.png", animations: "disabled" });
    await pagePreview.getByRole("button", { name: "Close dialog", exact: true }).click();
    await page.reload({ waitUntil: "networkidle" });
    await page.locator('main[data-workspace-ready="true"]').waitFor();
    await page.getByRole("heading", { name: qaPosts[0].title, exact: true }).waitFor();
    const restoredOptions = await editorOptions(page);
    assert.equal(await restoredOptions.getByRole("tab", { name: "Source", exact: true }).getAttribute("aria-selected"), "true", "editor mode restores after reload");
    await restoredOptions.locator("summary").click();
    await page.evaluate(() => {
      const state = { ...history.state };
      delete state.workspaceIndex;
      history.replaceState(state, "", location.href);
    });
    for (let cycle = 0; cycle < 3; cycle += 1) {
      await page.evaluate(() => history.back());
      await page.getByRole("textbox", { name: "Search posts, pages and entries", exact: true }).waitFor();
      await eventually(async () => assert.equal(await page.getByRole("textbox", { name: "Search posts, pages and entries", exact: true }).inputValue(), "Long title"), "Back restores the filtered list query");
      await page.waitForLoadState("networkidle");
      await page.locator('main[data-workspace-ready="true"]').waitFor();
      await page.evaluate(() => history.forward());
      await page.getByRole("heading", { name: qaPosts[0].title, exact: true }).waitFor();
      await page.waitForLoadState("networkidle");
    }
    log("Workspace: canceling Back keeps the unsaved document and its URL");
    page.removeAllListeners("dialog");
    page.on("dialog", (dialog) => void dialog.dismiss());
    await page.getByLabel("Title", { exact: true }).fill("Unsaved title");
    await page.evaluate(() => history.back());
    await page.getByRole("dialog", { name: "Unsaved changes", exact: true }).getByRole("button", { name: "Stay here", exact: true }).click();
    await eventually(() => assert.equal(new URL(page.url()).searchParams.get("id"), qaPosts[0].slug), "canceled Back returns to the document URL");
    assert.equal(await page.getByLabel("Title", { exact: true }).inputValue(), "Unsaved title");
    await page.getByLabel("Title", { exact: true }).fill(qaPosts[0].title);
    await eventually(async () => assert.equal(await page.getByLabel("Title", { exact: true }).inputValue(), qaPosts[0].title), "Reverting the title restores the exact input");
    page.removeAllListeners("dialog");
    page.on("dialog", (dialog) => void dialog.accept());
    await page.getByRole("button", { name: "Back to posts", exact: true }).click();
    assert.equal(await page.getByRole("textbox", { name: "Search posts, pages and entries", exact: true }).inputValue(), "Long title");
    await page.screenshot({ path: "/tmp/collections-workflow-posts.png", animations: "disabled" });

    log("Teaching: canonical term, trailing space, inherited term, autosave");
    await open("Teaching");
    await page.getByRole("button", { name: "Add course", exact: true }).click();
    await panel().getByLabel("Academic year").selectOption("2026/27");
    await panel().getByLabel("Season", { exact: true }).selectOption("Winter");
    await panel().getByLabel("Course code", { exact: true }).fill("CSCI ");
    assert.equal(await panel().getByLabel("Course code", { exact: true }).inputValue(), "CSCI ");
    await panel().getByLabel("Course code", { exact: true }).fill("CSCI2000");
    await panel().getByLabel("Course name", { exact: true }).fill("Winter fixture");
    await saved("teaching", (rows) => {
      const added = rows.find((row) => row.courseCode === "CSCI2000");
      assert.equal(added?.term, "2026/27 Winter Term");
      assert.equal(added.period, "Jan 2027 – Apr 2027", "The months of the course before it do not stay");
    });
    await panel().getByRole("button", { name: "Close entry editor" }).click();
    await entry("CSCI1000").click();
    const liveTeaching = panel().getByRole("link", { name: "View live", exact: true });
    assert.equal(await liveTeaching.getAttribute("href"), "/teaching");
    assert.equal(await page.getByRole("button", { name: /^Review (entry|collection|changes|all changes)$/ }).count(), 0, "A pending course does not give a different, Live course a publish button");
    await page.screenshot({ path: "/tmp/admin-live-entry.png", animations: "disabled" });
    await panel().getByRole("button", { name: "Back to list", exact: true }).click();
    await page.getByRole("button", { name: "Add entry to 2026/27 Winter Term" }).click();
    assert.equal(await panel().getByLabel("Season", { exact: true }).inputValue(), "Winter");
    await panel().getByLabel("Course code", { exact: true }).fill("CSCI2001");
    await saved("teaching", (rows) => assert.ok(rows.some((row) => row.courseCode === "CSCI2001" && row.term === "2026/27 Winter Term")));

    log("Teaching: term management, safe defaults, continuous creation and navigation context");
    await panel().getByRole("button", { name: "Back to list", exact: true }).click();
    await page.getByRole("button", { name: "Manage 2026/27 Winter Term" }).click();
    let group = page.getByRole("dialog", { name: "Edit term", exact: true });
    await group.getByLabel("Season", { exact: true }).selectOption("Summer");
    await group.getByLabel("Role", { exact: true }).fill("Assistant ");
    assert.equal(await group.getByLabel("Role", { exact: true }).inputValue(), "Assistant ");
    assert.equal(await group.getByLabel("Start month").inputValue(), "2027-05", "The usual months go along with the term");
    assert.equal(await group.getByLabel("End month").inputValue(), "2027-08");
    await group.getByRole("button", { name: "Apply to group", exact: true }).click();
    await saved("teaching", (rows) => {
      const moved = rows.filter((row) => row.term === "2026/27 Summer Term");
      assert.deepEqual(moved.map((row) => row.period), ["May 2027 – Aug 2027", "May 2027 – Aug 2027"]);
      assert.equal(rows.find((row) => row.courseCode === "CSCI1000").role, "Instructor");
    });
    await page.getByRole("button", { name: "Add entry to 2026/27 Summer Term" }).click();
    assert.equal(await panel().getByLabel("Role", { exact: true }).inputValue(), "Assistant ");
    assert.equal(await panel().getByLabel("Period start month").inputValue(), "2027-05");
    await panel().getByLabel("Course code", { exact: true }).fill("CSCI2002");
    await saved("teaching", (rows) => assert.ok(rows.some((row) => row.courseCode === "CSCI2002")));
    await page.getByRole("button", { name: "Back to collections", exact: true }).click();
    await page.getByRole("heading", { name: "Collections", exact: true }).waitFor();
    await open("Teaching");
    assert.equal(await panel().getByLabel("Course code", { exact: true }).inputValue(), "CSCI2002");
    await panel().getByRole("button", { name: "Back to list", exact: true }).click();
    await page.getByRole("button", { name: "New term", exact: true }).click();
    group = page.getByRole("dialog", { name: "New term", exact: true });
    await group.getByLabel("Academic year").selectOption("2027/28");
    await group.getByLabel("Season", { exact: true }).selectOption("Fall");
    await group.getByLabel("Role", { exact: true }).fill("Instructor");
    await group.getByRole("button", { name: "Create term and add course", exact: true }).click();
    assert.equal(await panel().getByLabel("Academic year").inputValue(), "2027/28");
    assert.equal(await panel().getByLabel("Period start month").inputValue(), "2027-09");
    await panel().getByLabel("Course code", { exact: true }).fill("CSCI3000");
    await saved("teaching", (rows) => assert.ok(rows.some((row) => row.term === "2027/28 Fall Term")));
    await page.getByLabel("Search courses", { exact: true }).fill("CSCI3000");
    await page.getByRole("button", { name: "Back to collections", exact: true }).click();
    await open("Teaching");
    assert.equal(await page.getByLabel("Search courses", { exact: true }).inputValue(), "CSCI3000");
    assert.equal(await panel().getByLabel("Course code", { exact: true }).inputValue(), "CSCI3000");
    await page.getByLabel("Search courses", { exact: true }).fill("");

    log("Teaching: a course with a page on this site is added with one click");
    const unlisted = page.getByText("The page of DEMO 1234, Fall 2027 is not in this list.");
    await unlisted.getByRole("button", { name: "Add it", exact: true }).click();
    assert.equal(await panel().getByLabel("Course URL", { exact: true }).inputValue(), `/${COURSE_PAGE.slug}`);
    await saved("teaching", (rows) => {
      const added = rows.find((row) => row.courseCode === "DEMO 1234");
      assert.deepEqual([added?.term, added?.period, added?.role, added?.courseName, added?.courseUrl],
        ["2027/28 Fall Term", "Sep 2027 – Dec 2027", "Instructor", COURSE_PAGE.title, `/${COURSE_PAGE.slug}`]);
    });
    assert.equal(await unlisted.count(), 0);
    await panel().getByRole("button", { name: "Back to list", exact: true }).click();
    await entry("CSCI3000").click();
    await page.setViewportSize({ width: 1280, height: 720 });
    await eventually(async () => {
      const bounds = await panel().boundingBox();
      assert.ok(bounds && bounds.y + bounds.height <= 721, "Desktop panel footer must stay in the viewport");
      assert.ok(bounds.width >= 480, "Editing panel must retain useful width");
    }, "short desktop panel fits");
    await page.screenshot({ path: "/tmp/collections-workflow-short-desktop.png", animations: "disabled" });
    await page.setViewportSize({ width: 1440, height: 1000 });

    log("Works: cross-group drag, month range, duplicate/delete/undo");
    await open("Works");
    await entry("Intern").locator("..").getByRole("img", { name: "Drag to reorder" }).dragTo(entry("Analyst"));
    await saved("works", (rows) => assert.equal(rows.find((row) => row.role === "Intern").category, "passed"));
    await entry("Intern").click();
    await panel().locator('[contenteditable="true"][aria-label="Body"]').waitFor();
    await panel().getByLabel("Ongoing", { exact: true }).uncheck();
    await panel().getByLabel("Period end month").fill("2026-02");
    await saved("works", (rows) => assert.equal(rows.find((row) => row.role === "Intern").period.replace(/\u2013/g, "-"), "Nov 2025 - Feb 2026"));
    const reviewCollection = panel().getByRole("button", { name: "Review collection", exact: true });
    await reviewCollection.waitFor();
    assert.equal(await page.getByRole("button", { name: "Review collection", exact: true }).count(), 1);
    await panel().getByText("This entry cannot be published separately.", { exact: true }).waitFor();
    await page.screenshot({ path: "/tmp/admin-collection-review-action.png", animations: "disabled" });
    await reviewCollection.click();
    const workReview = page.getByRole("dialog", { name: "Review publication" });
    assert.equal(await workReview.getByLabel("Changes to publish").inputValue(), "document:components/works.mdx");
    await workReview.getByRole("button", { name: "Cancel", exact: true }).click();
    await eventually(async () => assert.equal(await reviewCollection.evaluate((button) => button === document.activeElement), true), "Cancel restores focus to the collection review button");
    await panel().getByText("Entry actions", { exact: true }).click();
    await panel().getByRole("button", { name: "Duplicate", exact: true }).click();
    assert.equal(await page.locator("article[data-invalid]").count(), 3);
    if (!await panel().getByRole("button", { name: "Delete", exact: true }).isVisible()) await panel().getByText("Entry actions", { exact: true }).click();
    await panel().getByRole("button", { name: "Delete", exact: true }).click();
    assert.equal(await page.locator("article[data-invalid]").count(), 2);
    await page.getByRole("button", { name: "Undo collection edit" }).click();
    assert.equal(await page.locator("article[data-invalid]").count(), 3);
    await page.getByRole("button", { name: "Redo collection edit" }).click();
    await saved("works", (rows) => assert.equal(rows.length, 2));
    await entry("Intern").click();
    await panel().getByRole("button", { name: "Back to list", exact: true }).click();
    await page.getByRole("button", { name: "Manage Past", exact: true }).click();
    await page.getByRole("dialog", { name: "Move work group" }).getByRole("button", { name: "Apply to group", exact: true }).click();
    await saved("works", (rows) => assert.ok(rows.every((row) => row.category === "recent")));
    await page.getByRole("button", { name: "Undo collection edit" }).click();
    await saved("works", (rows) => assert.ok(rows.every((row) => row.category === "passed")));

    log("Publications: comma-containing author names and metadata preservation");
    await open("Publications");
    await entry("Fixture paper").click();
    await panel().getByLabel("Add authors", { exact: true }).fill("Doe, Jane");
    await panel().getByLabel("Add authors", { exact: true }).press("Enter");
    await saved("publications", (rows) => {
      assert.deepEqual(rows[0].authors, ["Chen, Jinkun", "Doe, Jane"]);
      assert.equal(rows[0].authorsRich[0].isSelf, true);
      assert.equal(rows[0].authorsRich[0].url, "https://example.test/author");
    });
    await panel().getByRole("button", { name: "Move Doe, Jane up", exact: true }).click();
    await panel().getByLabel("Author 1", { exact: true }).fill("Doe, Janet");
    await saved("publications", (rows) => {
      assert.deepEqual(rows[0].authors, ["Doe, Janet", "Chen, Jinkun"]);
      assert.equal(rows[0].authorsRich[1].isSelf, true, "The highlighted author stays highlighted in a new place");
      assert.equal(rows[0].authorsRich[1].url, "https://example.test/author");
    });
    await panel().getByRole("button", { name: "Move Doe, Janet down", exact: true }).click();
    await saved("publications", (rows) => assert.deepEqual(rows[0].authors, ["Chen, Jinkun", "Doe, Janet"]));
    await panel().getByRole("button", { name: "Back to list", exact: true }).click();
    await page.getByRole("button", { name: "Manage 2026", exact: true }).click();
    await page.getByRole("dialog", { name: "Edit publication year" }).getByLabel("Year", { exact: true }).fill("2027");
    await page.getByRole("dialog", { name: "Edit publication year" }).getByRole("button", { name: "Apply to group" }).click();
    await saved("publications", (rows) => {
      assert.equal(rows[0].year, "2027");
      assert.equal(rows[0].authorsRich[0].url, "https://example.test/author");
    });

    log("Publications: a pasted identifier fills in a paper, which is saved once it is added");
    const savesBefore = fixture.writes.length;
    const addButton = page.getByRole("button", { name: "Add publication", exact: true });
    const newPaper = page.getByRole("dialog", { name: "Add publication", exact: true });
    const newField = (name) => newPaper.getByRole("textbox", { name, exact: true });
    const lookUp = async (pasted, answer) => {
      await newField("DOI, arXiv link or arXiv ID").fill(pasted);
      await newField("DOI, arXiv link or arXiv ID").press("Enter");
      await newPaper.getByRole("status").getByText(answer).waitFor();
    };
    await addButton.click();
    await lookUp("arXiv:2612.0000", /^This is not a complete DOI or arXiv ID\./);
    await lookUp("https://doi.org/10.5555/unanswered", "Crossref did not answer in time.");
    await newField("Venue").fill("Typed venue");
    await lookUp("https://arxiv.org/abs/2612.00001v2", "Filled in from arXiv.");
    await newPaper.getByText("Kept what you entered. The lookup found: Venue: arXiv preprint", { exact: true }).waitFor();
    assert.equal(await newField("Title").inputValue(), "Looked-up paper");
    assert.equal(await newField("Venue").inputValue(), "Typed venue");
    assert.equal(await newPaper.getByRole("combobox", { name: "Highlighted author", exact: true }).inputValue(), "Chen, Jinkun");
    assert.equal(await newField("Abstract").inputValue(), LOOKUP_PAPER.abstract);
    const files = page.getByRole("dialog", { name: "Choose a PDF", exact: true });
    const slides = files.getByRole("button", { name: "Use Fixture slides.pdf", exact: true });
    const chooseFileFor = async (form, field) => {
      await form.getByRole("button", { name: `Choose a file for ${field}`, exact: true }).click();
      await slides.waitFor();
    };
    await chooseFileFor(newPaper, "Slides URL");
    assert.equal(await files.getByRole("button", { name: /^Use / }).count(), 1, "Only PDFs are offered");
    // The browser reports this when somebody closes its own file picker.
    await files.locator('input[type="file"]').dispatchEvent("cancel");
    assert.equal(await files.isVisible(), true);
    await page.keyboard.press("Escape");
    await files.waitFor({ state: "detached" });
    assert.equal(await newField("Title").inputValue(), "Looked-up paper", "Escape closes only the file window");
    await chooseFileFor(newPaper, "Slides URL");
    await slides.click();
    await files.waitFor({ state: "detached" });
    const slidesUrl = await newField("Slides URL").inputValue();
    assert.match(slidesUrl, /slides\.pdf$/);
    await page.screenshot({ path: "/tmp/collections-workflow-new-publication.png", animations: "disabled" });
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    assert.equal(fixture.writes.length, savesBefore, "A paper that is still being checked is not saved");
    await newPaper.getByRole("button", { name: "Add publication", exact: true }).click();
    await newPaper.waitFor({ state: "detached" });
    await saved("publications", (rows) => {
      assert.equal(rows.length, 2);
      assert.equal(rows[0].title, "Looked-up paper");
      assert.equal(rows[0].arxivUrl, "https://arxiv.org/abs/2612.00001");
      assert.deepEqual(rows[0].venues, [{ type: "Preprint", text: "Typed venue" }]);
      assert.deepEqual(rows[0].authorsRich, [{ name: "Lovelace, Ada", isSelf: false }, { name: "Chen, Jinkun", isSelf: true }]);
      assert.equal(rows[0].abstract, LOOKUP_PAPER.abstract);
      assert.equal(rows[0].slidesUrl, slidesUrl);
    });
    await chooseFileFor(panel(), "Poster URL");
    await page.keyboard.press("Escape");
    await files.waitFor({ state: "detached" });
    assert.equal(await panel().isVisible(), true, "Escape in the file window leaves the entry open");
    await chooseFileFor(panel(), "Poster URL");
    await slides.click();
    await saved("publications", (rows) => assert.equal(rows[0].posterUrl, slidesUrl));
    await panel().getByRole("button", { name: "Back to list", exact: true }).click();
    await addButton.click();
    await lookUp("2612.00001", "Already in the list: “Looked-up paper” (2026).");
    await newPaper.getByRole("button", { name: "Add anyway", exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await newPaper.waitFor({ state: "detached" });
    assert.equal(fixture.entries("publications").length, 2);

    log("Search: one entry of a collection is found and opens in its list");
    await page.getByRole("button", { name: "Back to collections", exact: true }).click();
    const librarySearch = page.getByRole("textbox", { name: "Search posts, pages and entries", exact: true });
    await librarySearch.fill("janet");
    await page.getByRole("button", { name: /^Fixture paper\s*Publications \/ 2027$/ }).click();
    await page.getByRole("region", { name: "Edit Fixture paper", exact: true }).waitFor();
    await panel().getByRole("button", { name: "Back to list", exact: true }).click();
    await page.getByRole("button", { name: "Back to collections", exact: true }).click();
    await librarySearch.fill("");

    log("News: local recovery, validation, save failure and conflict resolution");
    await open("News");
    fixture.failures.set("news", 503);
    await page.getByRole("button", { name: "Add update", exact: true }).click();
    const body = () => panel().locator('[contenteditable="true"][aria-label="Body"]');
    await eventually(async () => assert.equal(await body().evaluate((node) => node === document.activeElement), true), "A new update starts with the cursor in its text");
    await body().fill("Paper");
    await body().press("ControlOrMeta+a");
    assert.equal(await body().evaluate(() => getSelection().toString()), "Paper");
    await panel().getByRole("button", { name: "Insert link", exact: true }).click();
    const linkInput = page.locator(".link-edit input").filter({ visible: true });
    await linkInput.fill("https://example.test/paper");
    await linkInput.press("Enter");
    await body().locator('a[href="https://example.test/paper"]').waitFor();
    await body().press("ControlOrMeta+a");
    await body().press("Backspace");
    assert.equal((await body().innerText()).trim(), "", "Clear the body before checking recovery");
    assert.equal(await saveButton().isDisabled(), false, "Incomplete entries may be saved as drafts; publication validates them separately");
    await eventually(async () => {
      const snapshot = await page.evaluate(() => {
        const key = Object.keys(localStorage).find((value) => value.startsWith("site-admin-content-draft:") && value.endsWith(":components:news"));
        return key ? JSON.parse(localStorage.getItem(key)) : null;
      });
      assert.equal(snapshot?.collection.value.items.length, 2);
      assert.ok(snapshot.collection.value.items.some(item => item.type !== "divider" && !item.body.trim()), "The recovery copy contains the latest deletion, not the preceding link edit");
    }, "incomplete draft recovery written");
    await page.reload();
    await open("News");
    await page.getByRole("button", { name: "Restore local draft", exact: true }).click();
    log("News recovery restored");
    assert.equal(await page.locator("article[data-invalid]").count(), 2);
    const recoveredEntry = page.locator('article[data-invalid="true"] [data-entry-trigger]');
    if (await recoveredEntry.getAttribute("aria-expanded") !== "true") await recoveredEntry.click();
    fixture.failures.set("news", 503);
    await panel().getByLabel("Date", { exact: true }).fill("2026-10-04");
    await body().fill("Recovered news update.");
    await saveButton().click();
    await page.getByText("Fixture save unavailable", { exact: true }).waitFor();
    log("News save failure preserved the editor");
    assert.equal(await panel().isVisible(), true);
    assert.equal(fixture.entries("news").length, 1);
    fixture.failures.delete("news");
    await saveButton().click();
    await saved("news", (rows) => assert.ok(rows.some((row) => row.body.includes("Recovered news update."))));
    log("News save retry reconciled");
    await body().fill("Conflict-preserved news update.");
    fixture.changeRemotely("news", fixture.saved.get("news").replace("Initial news body.", "Remote news body."));
    await saveButton().click();
    await page.getByText("News changed elsewhere", { exact: true }).waitFor();
    log("News optimistic conflict detected");
    assert.equal(fixture.entries("news").some((row) => row.body.includes("Conflict-preserved")), false);
    await page.getByRole("button", { name: "Keep my edits", exact: true }).click();
    await saved("news", (rows) => assert.ok(rows.some((row) => row.body.includes("Conflict-preserved news update."))));
    assert.equal(fixture.jobs.length, 0, "Conflict resolution only saves a draft");
    await page.getByRole("button", { name: "Review entry", exact: true }).click();
    await page.getByRole("dialog", { name: "Review publication" }).getByRole("button", { name: "Cancel", exact: true }).click();
    assert.equal(fixture.jobs.length, 0, "Canceling publication does not queue a release");
    log("Publication review: another session's saved changes are included");
    const remoteOriginal = fixture.saved.get("works");
    fixture.changeRemotely("works", remoteOriginal.replace("Recent body.", "Other session's work update."));
    await page.getByRole("button", { name: "Review entry", exact: true }).click();
    const siteReview = page.getByRole("dialog", { name: "Review publication" });
    await siteReview.getByLabel("Changes to publish", { exact: true }).selectOption("all");
    const worksReviewHeading = siteReview.getByRole("heading", { name: /^Works · changed$/ });
    await worksReviewHeading.waitFor();
    // One changed entry is open from the start.
    assert.equal(await worksReviewHeading.locator("..").locator("details[open] > summary").filter({ hasText: /^Updated:/ }).count(), 1);
    assert.match(await siteReview.innerText(), /Other session's work update/);
    fixture.changeRemotely("works", remoteOriginal.replace("Recent body.", "Changed after confirmation preview."));
    await siteReview.getByRole("button", { name: "Publish all changes", exact: true }).click();
    await siteReview.getByRole("alert").filter({ hasText: "Saved content changed after this review" }).waitFor();
    assert.equal(fixture.jobs.length, 0, "A stale review cannot queue publication");
    assert.equal(await siteReview.getByRole("button", { name: "Publish all changes", exact: true }).isDisabled(), true);
    await siteReview.getByRole("button", { name: "Refresh review", exact: true }).click();
    await eventually(async () => assert.equal(await siteReview.getByRole("button", { name: "Publish all changes", exact: true }).isDisabled(), false), "refresh makes the latest review confirmable");
    await siteReview.getByRole("button", { name: "Cancel", exact: true }).click();
    fixture.changeRemotely("works", remoteOriginal);
    await publish();
    await eventually(() => assert.equal(fixture.jobs.length, 1), "confirmed publication queues publish");

    log("Publish: failure stays pending; retry succeeds and updates only captured snapshot");
    fixture.completeRelease("failed", "verify");
    const publicationStatus = page.getByRole("region", { name: "Publication status" });
    await publicationStatus.getByText("Checking the site failed", { exact: true }).waitFor({ timeout: 15_000 });
    await publicationStatus.getByText("Fixture publish failed", { exact: true }).waitFor();
    await publicationStatus.getByText("Your saved changes are safe. The public site has not changed.", { exact: true }).waitFor();
    await publicationStatus.getByRole("button", { name: "Review and retry", exact: true }).waitFor();
    await panel().getByRole("button", { name: "Back to list", exact: true }).click();
    assert.equal(fixture.published.get("news").includes("Conflict-preserved"), false);
    await publish("Review all changes again", "all");
    await eventually(() => assert.equal(fixture.jobs.length, 2), "retry queues another publish");
    if (await entry("Conflict-preserved").getAttribute("aria-expanded") !== "true") await entry("Conflict-preserved").click();
    await body().click();
    await body().fill("Newer draft saved while publishing.");
    await saved("news", (rows) => assert.ok(rows.some((row) => row.body.includes("Newer draft saved while publishing."))));
    fixture.completeRelease();
    await page.getByText("Published. 1 saved change is not published yet.", { exact: true }).waitFor({ timeout: 15_000 });
    assert.notEqual(fixture.published.get("news"), fixture.saved.get("news"));
    assert.ok(fixture.published.get("news").includes("Conflict-preserved"));
    await publish();
    await eventually(() => assert.equal(fixture.jobs.length, 3), "newer draft remains publishable");
    fixture.completeRelease();
    await page.getByText("Published. Everything you saved is on the public site.", { exact: true }).waitFor({ timeout: 15_000 });
    assert.equal(fixture.published.get("news"), fixture.saved.get("news"));

    log("Scoped publication: verify one News entry while Works stays a draft");
    if (await entry("Newer draft saved").getAttribute("aria-expanded") !== "true") await entry("Newer draft saved").click();
    await body().fill("Selected News update from this review.");
    await saved("news", (rows) => assert.ok(rows.some((row) => row.body.includes("Selected News update"))));
    const selected = fixture.entries("news").find((row) => row.body?.includes("Selected News update"));
    const liveWorks = fixture.published.get("works");
    fixture.changeRemotely("works", liveWorks.replace("Recent body.", "Do not publish this Works draft."));
    await panel().getByRole("button", { name: "Review entry", exact: true }).click();
    const scopedReview = page.getByRole("dialog", { name: "Review publication" });
    const scopeSelect = scopedReview.getByLabel("Changes to publish", { exact: true });
    assert.equal(await scopeSelect.inputValue(), `news:${selected.id}`, "Current entry is selected without broadening scope");
    await scopedReview.getByRole("heading", { name: "Selected changes", exact: true }).waitFor();
    await scopedReview.getByRole("heading", { name: /^News · changed$/ }).waitFor();
    assert.equal(await scopedReview.getByRole("link", { name: "/news", exact: true }).getAttribute("href"), "/news");
    assert.equal(await scopedReview.getByRole("heading", { name: /^Works · changed$/ }).count(), 0);
    await page.screenshot({ path: "/tmp/site-admin-scoped-publication.png", animations: "disabled" });
    await scopedReview.getByRole("button", { name: "Publish selection", exact: true }).click();
    await eventually(() => assert.equal(fixture.jobs.length, 4), "only the verified selection queues");
    fixture.completeRelease();
    await page.getByText("Published. 1 saved change is not published yet.", { exact: true }).waitFor({ timeout: 15_000 });
    assert.match(fixture.published.get("news"), /Selected News update/);
    assert.equal(fixture.published.get("works"), liveWorks);

    log("Responsive panel: desktop/mobile geometry, focus containment and dismissal");
    if (await entry("Selected News update").getAttribute("aria-expanded") !== "true") {
      await entry("Selected News update").click();
    }
    await page.screenshot({ path: "/tmp/collections-workflow-desktop.png", animations: "disabled" });
    await page.setViewportSize({ width: 390, height: 844 });
    const dialog = page.getByRole("dialog", { name: /^Edit / });
    await dialog.waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    const box = await dialog.boundingBox();
    assert.equal(await dialog.evaluate((el) => el.parentElement === document.body), true, "Mobile overlays escape container-query containing blocks");
    assert.ok(box && box.x >= 0 && box.x + box.width <= 391 && box.y >= 0 && box.y + box.height <= 845, `Mobile panel must fit the viewport: ${JSON.stringify(box)}`);
    const focusSelector = 'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';
    await dialog.locator(focusSelector).filter({ visible: true }).last().focus();
    await page.keyboard.press("Tab");
    assert.equal(await dialog.evaluate((el) => el.contains(document.activeElement)), true, "Tab must stay inside modal editor");
    await page.screenshot({ path: "/tmp/collections-workflow-mobile.png", animations: "disabled" });
    await dialog.locator('[contenteditable="true"][aria-label="Body"]').click();
    await dialog.locator('[contenteditable="true"][aria-label="Body"]').fill("Mobile verified draft.");
    await saved("news", (rows) => assert.ok(rows.some((row) => row.body.includes("Mobile verified draft."))));
    const mobileReviewTrigger = dialog.getByRole("button", { name: "Review entry", exact: true });
    await mobileReviewTrigger.waitFor();
    assert.equal(await page.getByRole("button", { name: /^Review (entry|collection|changes|all changes)$/ }).count(), 1, "Only the active drawer offers a publication action");
    await page.screenshot({ path: "/tmp/admin-review-action-mobile.png", animations: "disabled" });
    await mobileReviewTrigger.click();
    const mobileReview = page.getByRole("dialog", { name: "Review publication", exact: true });
    const reviewBox = await mobileReview.boundingBox();
    assert.ok(reviewBox && reviewBox.x >= 0 && reviewBox.x + reviewBox.width <= 391 && reviewBox.y >= 0 && reviewBox.y + reviewBox.height <= 845, "Mobile publication dialog fits the viewport");
    await mobileReview.getByRole("heading", { name: /^News · changed$/ }).waitFor();
    await mobileReview.getByRole("button", { name: "Publish selection", exact: true }).focus();
    await page.keyboard.press("Tab");
    assert.equal(await mobileReview.evaluate((el) => el.contains(document.activeElement)), true);
    await page.keyboard.press("Escape");
    await mobileReview.waitFor({ state: "detached" });
    assert.equal(await dialog.isVisible(), true, "Canceling a review must keep the mobile entry open");
    assert.equal(await dialog.evaluate((el) => el.contains(document.activeElement)), true, "Canceling publication restores focus to the entry editor");
    assert.equal(fixture.jobs.length, 4, "Dismissing mobile review cannot publish");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    assert.deepEqual(fixture.unexpected, [], "All admin requests must remain inside the fixture");

    log("Two windows: one saves between the other's save and the read that follows it");
    await Promise.all([
      { name: "news", title: "News", address: "view=collections&kind=components&id=news",
        change: (source) => source.replace("<NewsEntry", '<NewsEntry entryId="news-two" date="2026-10-02">\n\nWords of the other window.\n\n</NewsEntry>\n\n<NewsEntry'),
        async field(tab) {
          await tab.locator("[data-entry-trigger]").filter({ hasText: "Initial news body." }).click();
          return tab.getByRole("region", { name: /^Edit / }).locator('[contenteditable="true"][aria-label="Body"]');
        } },
      { name: "posts/mobile-fixture.mdx", title: "Mobile fixture post", address: "view=posts&kind=posts&id=mobile-fixture",
        change: (source) => source.replace("Second paragraph.", "Words of the other window."),
        field: async (tab) => tab.getByLabel("Title", { exact: true }) },
    ].map(async ({ name, title, address, change, field }) => {
      const other = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
      await other.addCookies(cookies);
      const store = createCollectionsFixture({ includePost: true });
      await other.route("**/*", (route) => {
        const url = new URL(route.request().url());
        if (url.origin !== origin) return route.abort("blockedbyclient");
        return url.pathname.startsWith("/api/site-admin/") ? store.handle(route) : fromLocalServer(route, url);
      });
      const tab = await other.newPage();
      tab.setDefaultTimeout(12_000);
      await tab.goto(`${origin}/site-admin?area=content&${address}`);
      const input = await field(tab);
      await input.waitFor();
      store.changeBeforeNextRead(name, change);
      await input.fill("First words of this window");
      await eventually(() => assert.match(store.saved.get(name), /First words of this window[^]*Words of the other window|Words of the other window[^]*First words of this window/), `${title}: both windows saved`);
      // Longer than an editor waits before it saves by itself.
      await tab.waitForTimeout(2_200);
      assert.match(store.saved.get(name), /Words of the other window/, `${title}: an automatic save must not replace the other window's text`);
      await input.fill("Second words of this window");
      await tab.getByText(`${title} changed elsewhere`, { exact: true }).waitFor();
      assert.match(store.saved.get(name), /Words of the other window/, `${title}: the other window's text stays until the author decides`);
      assert.deepEqual(store.unexpected, []);
      await other.close();
    }));
    assert.deepEqual(errors, [], "No browser runtime errors");
    log(`Network diagnostics: ${JSON.stringify({ blockedRequests, missingResources })}`);
    assert.deepEqual(missingResources, [], "No local assets or public-page prefetches may be missing");
    const unexpectedConsole = consoleMessages.filter((message) => !/^Failed to load resource: the server responded with a status of (409|503|504)\b/.test(message) && !message.startsWith("Failed to load resource: net::ERR_BLOCKED_BY_CLIENT"));
    assert.deepEqual(unexpectedConsole, [], "Only deliberately injected HTTP errors may appear in the console");
    log(`Console: only injected save/conflict HTTP errors and ${blockedRequests.length} isolated external-resource blocks; no app warnings or errors`);
    log(`PASS: all workflows; ${fixture.writes.length} isolated save attempts, ${fixture.jobs.length} simulated releases; no live mutations`);
  } catch (error) {
    if (qaPage) {
      await qaPage.screenshot({ path: "/tmp/collections-workflow-failure.png", timeout: 3000 }).catch(() => {});
      log(`History state: ${JSON.stringify(await qaPage.evaluate(() => ({ url: location.href, index: history.state?.workspaceIndex ?? null, length: history.length })).catch(() => null))}`);
      log(`History trace: ${JSON.stringify(await qaPage.evaluate(() => window.__qaHistoryTrace).catch(() => null))}`);
      log(`Failure state: ${(await qaPage.locator("main").innerText({ timeout: 3000 }).catch(() => "unavailable")).slice(-5000)}`);
    }
    if (qaFixture) log(`Fixture requests: ${JSON.stringify({ unexpected: qaFixture.unexpected, writes: qaFixture.writes.map(({ name, version }) => ({ name, version })) })}`);
    throw error;
  } finally {
    if (browser) await browser.close();
    await server.stop();
  }
}
main().catch((error) => { console.error(error.stack || error); process.exitCode = 1; });
