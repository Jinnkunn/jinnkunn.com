import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { normalizePublicCalendarRuntimeData } from "@jinnkunn/calendar-core/public";
import { ensureNextBuild, findAvailablePort, startNextServer, waitForHttp } from "../_lib/local-next.mjs";
import { launchBrowser } from "../_lib/playwright.mjs";
import { collectReferencedNextStaticFiles } from "../content/publish-content.mjs";

const calendarNow = "2026-11-19T12:00:00.000Z";
const calendarFixture = normalizePublicCalendarRuntimeData({
  generatedAt: calendarNow,
  observationSnapshot: { revision: 42, eventIds: [], busyComplete: true },
  events: ["20", "27"].map((day) => ({
    id: "same-legacy-id", visibility: "busy", isAllDay: false,
    startsAt: `2026-11-${day}T14:00:00Z`, endsAt: `2026-11-${day}T15:00:00Z`,
  })).concat({
    id: "existing-link", title: "Calendar fixture talk", visibility: "full", isAllDay: false,
    description: "#talk",
    startsAt: "2026-11-28T14:00:00Z", endsAt: "2026-11-28T15:00:00Z",
  }),
});

async function checkCalendar(page, origin, viewport, setFeed, delayFeed) {
  const mobile = viewport.width <= 720;
  setFeed("stale");
  const releaseFeed = delayFeed();
  try {
    const response = await page.goto(`${origin}/calendar?tz=UTC`);
    assert.match(await page.title(), /Calendar/);
    assert.doesNotMatch(await response.text(), /class="public-calendar__range-title"/, "Prerendered HTML does not present an outdated date");
    await page.getByRole("button", { name: mobile ? "Agenda" : "Month", exact: true, pressed: true }).waitFor();
    const range = page.locator(".public-calendar__range-title");
    assert.equal(await range.innerText(), mobile ? "Nov 19 - Dec 18, 2026" : "November 2026", "The first date renders without waiting for the feed");
  } finally {
    releaseFeed();
  }
  await page.waitForFunction(() => document.querySelector('select[aria-label="Time zone"]')?.value === "UTC");
  await page.getByRole("button", { name: "Agenda", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Busy", exact: true });
  const slots = page.locator(".public-calendar__day").filter({ has: page.getByRole("button", { name: /Busy/ }) });
  const freshness = page.getByText(/Unlisted times are not confirmed as free/);
  await freshness.waitFor();
  assert.equal(await freshness.locator("time").count(), 1, "Old Live data reports its true verification time");
  const previous = page.getByRole("button", { name: "Previous calendar range" });
  const next = page.getByRole("button", { name: "Next calendar range" });
  const today = page.getByRole("button", { name: "Today", exact: true });
  const options = page.getByRole("button", { name: "Calendar options", exact: true });
  const timeZone = page.getByLabel("Time zone", { exact: true });
  const subscribe = page.getByRole("link", { name: "Subscribe", exact: true });
  if (mobile) {
    assert.equal(await options.getAttribute("aria-expanded"), "false");
    assert.equal(await timeZone.isVisible(), false);
    assert.equal(await subscribe.isVisible(), false);
    for (const control of [previous, today, next, options]) {
      const box = await control.boundingBox();
      assert.ok(box?.width >= 44 && box.height >= 44, "Calendar touch targets are at least 44 by 44 CSS pixels");
    }
    await options.click();
    assert.equal(await options.getAttribute("aria-expanded"), "true");
  }
  await timeZone.selectOption("America/Toronto");
  assert.equal(new URL(page.url()).searchParams.get("tz"), "America/Toronto");
  await timeZone.selectOption("UTC");
  assert.equal(await subscribe.getAttribute("href"), "webcal://jinkunchen.com/api/public/calendar/calendar.ics");
  await page.getByRole("button", { name: "90 days", exact: true }).click();
  assert.equal(await page.locator(".public-calendar__range-title").innerText(), "Nov 19, 2026 - Feb 16, 2027");
  await page.getByRole("button", { name: "30 days", exact: true }).click();
  await page.getByRole("button", { name: "Featured", exact: true }).click();
  assert.equal(new URL(page.url()).searchParams.get("scope"), "featured");
  const tag = page.getByRole("button", { name: "#talk", exact: true });
  await tag.click();
  assert.equal(new URL(page.url()).searchParams.get("tag"), "talk");
  assert.equal(await slots.count(), 0);
  if (mobile) {
    await page.keyboard.press("Escape");
    assert.equal(await options.getAttribute("aria-expanded"), "false");
    assert.equal(await options.getAttribute("data-filtered"), "true");
    assert.equal(await options.evaluate((button) => button === document.activeElement), true);
    await options.click();
  }
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await page.getByRole("button", { name: "All", exact: true }).click();
  if (mobile) await options.click();
  await next.click();
  await page.getByText("No public events in this range.", { exact: true }).waitFor();
  assert.equal(await slots.count(), 0);
  await previous.click();
  await slots.first().waitFor();
  assert.equal(await slots.count(), 2);
  await next.click();
  await today.click();
  await slots.first().waitFor();
  setFeed("offline");
  const offline = page.waitForResponse((response) => response.url() === `${origin}/api/public/calendar` && response.status() === 503);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await offline;
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.equal(await slots.count(), 2, "Network failures do not discard the last known Busy slots");
  for (const [index, day] of ["20", "27"].entries()) {
    const slot = slots.nth(index).getByRole("button", { name: /Busy/ });
    await slot.click();
    await dialog.waitFor();
    assert.match(await dialog.innerText(), new RegExp(`November ${day}, 2026`));
    assert.equal(await slot.getAttribute("aria-pressed"), "true");
    assert.equal(await slots.nth(1 - index).getByRole("button", { name: /Busy/ }).getAttribute("aria-pressed"), "false");
    assert.equal(await dialog.getByRole("link").count(), 0);
    if (index === 1) await page.screenshot({ path: `/tmp/public-acceptance-calendar-${viewport.width}.png`, animations: "disabled" });
    await dialog.getByRole("button", { name: "Close event details" }).click();
  }
  await page.getByRole("button", { name: /Calendar fixture talk/ }).click();
  const talk = page.getByRole("dialog", { name: "Calendar fixture talk", exact: true });
  assert.equal(await talk.getByRole("link", { name: "Open event page" }).getAttribute("href"), "/calendar/existing-link");
  setFeed("fresh");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await freshness.waitFor({ state: "hidden" });
  await talk.getByRole("button", { name: "Close event details" }).click();
  await page.evaluate(() => window.scrollTo(0, 0));
  if (mobile) {
    const firstDay = await page.locator(".public-calendar__day-title").first().boundingBox();
    assert.ok(firstDay?.y < 420, `Agenda content starts near the top (first date y=${firstDay?.y})`);
  }
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.screenshot({ path: `/tmp/calendar-toolbar-${viewport.width}.png`, animations: "disabled" });
  if (mobile) {
    await options.click();
    await page.screenshot({ path: `/tmp/calendar-options-${viewport.width}.png`, animations: "disabled" });
  }
}

async function main() {
  Object.assign(process.env, { SITE_ADMIN_STORAGE: "local", CONTENT_SYNC_MODE: "stubs", NEXTAUTH_SECRET: "public-acceptance-fixture", CLOUDFLARE_API_TOKEN: "", CLOUDFLARE_ACCOUNT_ID: "" });
  ensureNextBuild();
  const port = await findAvailablePort(), origin = `http://127.0.0.1:${port}`;
  const server = startNextServer({ port });
  let browser, page, searchFailure = false, calendarMode = "fresh", calendarGate;
  const setFeed = (mode) => { calendarMode = mode; };
  const delayFeed = () => {
    let resolve;
    calendarGate = new Promise((done) => { resolve = done; });
    return () => { resolve(); calendarGate = undefined; };
  };
  const errors = [], warnings = [], loaded = new Set();
  try {
    await waitForHttp(origin);
    browser = await launchBrowser();
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await context.route("**/*", async (route) => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin) return route.abort("blockedbyclient");
      if (/^\/_next\/static\/.*\.(css|js)$/.test(url.pathname)) loaded.add(url.pathname);
      assert.equal(request.method(), "GET", "Public acceptance never writes data");
      if (url.pathname === "/api/search" && searchFailure) return route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"Isolated search failure"}' });
      if (url.pathname === "/api/public/calendar") {
        if (calendarGate) await calendarGate;
        const headers = { "X-Calendar-Served-At": calendarNow };
        if (calendarMode === "offline") return route.fulfill({ status: 503, headers, json: { error: "Fixture unavailable" } });
        const stale = calendarMode === "stale";
        const verifiedAt = new Date(Date.parse(calendarNow) - (stale ? 7 * 3_600_000 : 0)).toISOString();
        const observationSnapshot = { ...calendarFixture.observationSnapshot, revision: stale ? 42 : 43, verifiedAt };
        return route.fulfill({ json: { ...calendarFixture, observationSnapshot }, headers });
      }
      return route.continue();
    });
    const watchPage = (target) => {
      target.setDefaultTimeout(12_000);
      target.on("pageerror", (error) => errors.push({ path: new URL(target.url()).pathname, message: error.message }));
      target.on("console", (message) => { if (message.type() === "error") warnings.push(message.text()); });
    };
    const checkCalendarInViewport = async (viewport) => {
      const calendar = await context.newPage();
      watchPage(calendar);
      await calendar.setViewportSize(viewport);
      await calendar.clock.setFixedTime(new Date(calendarNow));
      try {
        await checkCalendar(calendar, origin, viewport, setFeed, delayFeed);
      } catch (error) {
        await calendar.screenshot({ path: `/tmp/calendar-failure-${viewport.width}.png` }).catch(() => {});
        throw error;
      } finally {
        await calendar.close();
      }
    };
    page = await context.newPage();
    watchPage(page);
    await page.goto(`${origin}/blog`);
    assert.match(await page.title(), /Blog/);
    await page.getByRole("navigation", { name: "Main", exact: true }).getByRole("link", { name: "Blog", exact: true }).waitFor();
    await page.locator("#more-trigger").click();
    await page.locator("#more-menu").waitFor({ state: "visible" });
    await page.keyboard.press("Escape");
    await page.locator("#more-menu").waitFor({ state: "hidden" });
    await page.goto(origin);
    for (const viewport of [{ width: 1440, height: 1000 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      await page.locator("#search-trigger").click();
      await page.locator("#notion-search.open").waitFor();
      const input = page.locator("#notion-search-input");
      await input.fill("义门陈");
      await page.locator('.notion-search__result-item[href="/chen"]').waitFor();
      await input.fill("Ｔｅａｃｈｉｎｇ");
      await page.locator('.notion-search__result-item[href="/teaching"]').waitFor();
      await input.fill("qa-no-result-291837");
      await page.getByText("No results", { exact: true }).waitFor();
      searchFailure = true;
      await input.fill("Works");
      await page.getByRole("button", { name: "Retry", exact: true }).waitFor();
      searchFailure = false;
      await page.getByRole("button", { name: "Retry", exact: true }).click();
      await page.locator('.notion-search__result-item[href="/works"]').waitFor();
      assert.equal(await page.locator(".notion-search__result-item").first().getAttribute("href"), "/works", "Exact navigation matches lead the displayed groups");
      await page.locator("#notion-search.open").waitFor();
      const group = page.locator(".notion-search__group").first();
      await group.click();
      await page.locator("#notion-search.open").waitFor();
      await page.locator(".notion-search__group").first().click();
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await page.screenshot({ path: `/tmp/public-acceptance-search-${viewport.width}.png` });
      await page.keyboard.press("Escape");
      assert.equal(await page.locator("#search-trigger").evaluate((el) => el === document.activeElement), true);

      const paperTitle = "Maritime tracking data analysis and integration with AISDB";
      await page.locator("#search-trigger").click();
      await input.fill(paperTitle);
      const hit = page.locator('.notion-search__result-item[href^="/publications/"]').filter({ hasText: paperTitle });
      const href = await hit.getAttribute("href");
      assert.equal(await page.locator(".notion-search__result-item").first().getAttribute("href"), href);
      assert.match(await hit.innerText(), /2024/);
      await hit.click();
      await page.waitForURL(`${origin}${href}`);
      await page.getByRole("heading", { level: 1, name: paperTitle, exact: true }).waitFor();
      const paperAuthors = page.locator(".pub-authors");
      assert.match(await paperAuthors.innerText(), /G\. Spadon/);
      assert.match(await paperAuthors.innerText(), /J\. Chen/);
      assert.equal(await page.locator(".pub-venue-line time").innerText(), "2024", "The paper's own page names the year");
      assert.equal(new URL(await page.locator('link[rel="canonical"]').getAttribute("href")).pathname, href);
      const cite = page.getByRole("button", { name: `Copy BibTeX for ${paperTitle}`, exact: true });
      await page.evaluate(() => { navigator.clipboard.writeText = async (text) => { window.copiedText = text; }; });
      await cite.click();
      await page.getByText("BibTeX copied to clipboard", { exact: true }).waitFor({ state: "attached" });
      assert.match(await page.evaluate(() => window.copiedText), /^@article\{spadon2024maritime,\n/);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await page.screenshot({ path: `/tmp/public-acceptance-paper-${viewport.width}.png`, animations: "disabled" });

      // The breadcrumb leads to the list, and the title in the list leads back.
      await page.locator(".notion-breadcrumb").getByRole("link", { name: "Publications", exact: true }).click();
      await page.waitForURL(`${origin}/publications`);
      const row = page.locator(".pub-entry").filter({ has: page.getByRole("link", { name: paperTitle, exact: true }) });
      const anchor = await row.getAttribute("id");
      assert.equal(await row.getByRole("link", { name: paperTitle, exact: true }).getAttribute("href"), href);
      const authors = row.locator(".pub-authors");
      assert.equal(await authors.isVisible(), true, "Authors are shown without a click");
      assert.match(await authors.innerText(), /G\. Spadon/);
      assert.equal(await authors.getByRole("link").count(), 0);
      assert.equal(await page.locator(".pub-entry").getByRole("button", { expanded: false }).count(), 0, "Nothing in the list has to be opened");
      assert.deepEqual(await row.locator(".pub-venue-line").allTextContents(), ["SoftwareX, vol 28, 101952. Elsevier"]);
      assert.deepEqual(await row.getByRole("group", { name: "Publication resources" }).getByRole("link").allTextContents(), ["DOI", "arXiv"]);
      await page.evaluate(() => { navigator.clipboard.writeText = async (text) => { window.copiedText = text; }; });
      await row.getByRole("button", { name: `Copy BibTeX for ${paperTitle}`, exact: true }).click();
      await row.getByText("BibTeX copied to clipboard", { exact: true }).waitFor({ state: "attached" });
      assert.match(await page.evaluate(() => window.copiedText), /^@article\{spadon2024maritime,\n[\s\S]*doi = \{10\.1016\/j\.softx\.2024\.101952\}[\s\S]*\n\}$/);
      assert.equal(await row.evaluate((element) => {
        const lines = [".pub-title-line", ".pub-authors", ".pub-venue-line", ".pub-resource-links"];
        return new Set(lines.map((line) => Math.round(element.querySelector(line).getBoundingClientRect().left))).size;
      }), 1, "Every line of a paper starts in the same column");
      const preprint = page.locator(".pub-entry").filter({
        has: page.locator(".pub-title-text").filter({ hasText: /^Static Sandboxes/ }),
      });
      assert.deepEqual(await preprint.locator(".pub-venue-line").allTextContents(), ["Preprint"], "A repository is not repeated as a venue for a link-only preprint");
      const preprintLinks = preprint.getByRole("group", { name: "Publication resources" }).getByRole("link");
      assert.deepEqual(await preprintLinks.allTextContents(), ["arXiv"]);
      assert.equal(await preprintLinks.first().getAttribute("href"), "https://arxiv.org/abs/2510.13982");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await page.screenshot({ path: `/tmp/public-acceptance-publication-${viewport.width}.png`, animations: "disabled" });

      await page.locator("#search-trigger").click();
      await input.fill("CAB-KWS");
      assert.equal(await page.locator('.notion-search__result-item').filter({ hasText: "CAB-KWS" }).first().getAttribute("href"), "/publications/cab-kws");
      await page.keyboard.press("Escape");
      await page.locator("#notion-search.open").waitFor({ state: "hidden" });
      const cab = page.locator(".pub-entry").filter({ has: page.locator('.pub-title-link[href="/publications/cab-kws"]') });
      const venues = await cab.locator(".pub-venue-line").allTextContents();
      assert.equal(venues.length, 2);
      assert.match(venues[0], /International Conference on Pattern Recognition/);
      assert.match(venues[1], /Lecture Notes in Computer Science/);
      const cabTitle = cab.locator(".pub-title-link");
      const underline = () => cabTitle.evaluate((link) => getComputedStyle(link).textDecorationColor);
      assert.equal(await underline(), "rgba(0, 0, 0, 0)", "A list of underlined titles is hard to read");
      await cabTitle.focus();
      assert.notEqual(await cabTitle.evaluate((link) => getComputedStyle(link).outlineStyle), "none", "The keyboard shows where it is");

      await page.goto(`${origin}/bio`);
      const reading = page.getByRole("region", { name: "Selected research reading" });
      const readingLink = reading.getByRole("link", { name: paperTitle, exact: true });
      assert.equal(await readingLink.getAttribute("href"), href);
      const latestTermLink = page.getByRole("link", { name: "Latest term", exact: true });
      assert.equal(await latestTermLink.getAttribute("href"), "/teaching#latest-term");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await reading.screenshot({ path: `/tmp/public-acceptance-bio-reading-${viewport.width}.png`, animations: "disabled" });
      await readingLink.click();
      await page.waitForURL(`${origin}${href}`);
      // News and older posts lead to a paper's place in the list.
      await page.goto(`${origin}/publications#${anchor}`);
      await page.waitForFunction((id) => {
        const box = document.getElementById(id)?.getBoundingClientRect();
        return box && box.top >= -4 && box.top < window.innerHeight / 2;
      }, anchor);
      await page.goto(`${origin}/works`);
      const work = page.locator(".works-toggle").first();
      const worksMotion = await work.locator(".notion-toggle__trigger_icon > span")
        .evaluate((marker) => [marker.textContent, getComputedStyle(marker).transition]);
      assert.match(worksMotion[1], /^transform 0\.25s(?: |$)/);
      const workDetails = work.locator(".notion-toggle__content");
      assert.equal(await workDetails.isVisible(), false);
      await work.locator('[role="button"][aria-expanded="false"]').press("Enter");
      await workDetails.waitFor({ state: "visible" });
      await work.locator('[role="button"][aria-expanded="true"]').press("Space");
      await workDetails.waitFor({ state: "hidden" });
      await page.goto(`${origin}/bio`);
      await latestTermLink.click();
      await page.waitForURL(`${origin}/teaching#latest-term`);
      const teachingBody = page.locator(".mdx-post__body");
      // What stands above the lists by role depends on the day of the build and on today.
      const teachingHeadings = await teachingBody.locator("h2:visible").allTextContents();
      assert.deepEqual(
        teachingHeadings.filter((name) => !/^(?:Teaching now|Coming up|\d{4}\/\d{2} \w+ Term)$/.test(name)),
        ["Instructor", "Teaching assistant and marker"],
      );
      assert.equal(teachingHeadings.at(-1), "Teaching assistant and marker");
      const labs = teachingBody.locator(".teaching-item").filter({ hasText: "CSCI 4152/6509" });
      const evaluation = teachingBody.locator(".teaching-item").filter({ hasText: "CSCI3141" });
      const labPage = labs.getByRole("link", { name: "Course page of CSCI 4152/6509 Natural Language Processing (opens in a new tab)", exact: true });
      const evaluationPage = evaluation.getByRole("link", { name: "Course page of CSCI3141 Foundations/Data Science", exact: true });
      const latestTerm = page.locator("#latest-term");
      assert.match(await latestTerm.innerText(), /CSCI 4152\/6509 Natural Language Processing\nTA with .+\n2026\/27 Fall Term, Sep 2026 - Dec 2026\nCourse page/);
      const latestTop = await latestTerm.evaluate((element) => element.getBoundingClientRect().top);
      assert.ok(latestTop > 0 && latestTop < viewport.height, "The link leads to the latest term");
      const courseGaps = await teachingBody.locator(".teaching-section").last().locator(".teaching-item").evaluateAll((elements) => {
        const boxes = elements.map((element) => element.getBoundingClientRect());
        return boxes.slice(1).map((box, index) => Math.round(box.top - boxes[index].bottom));
      });
      assert.deepEqual([...new Set(courseGaps)], [16], "Courses are as far apart as papers and jobs");
      assert.equal(await labPage.getAttribute("href"), "https://vlado.cs.dal.ca/csci6509/");
      assert.equal(await teachingBody.locator('a[href="/teaching/archive"]').count(), 1);
      assert.equal(await evaluationPage.getAttribute("href"), "/teaching/archive/2024-25-fall/csci3141");
      await labPage.click({ trial: true });
      await evaluationPage.click({ trial: true });
      const labHeading = labs.locator("#evaluating-language-models-in-the-nlp-lab");
      const sleq = evaluation.locator("#csci-3141-course-evaluation");
      const labMarker = labs.locator("summary .notion-toggle__trigger_icon > span");
      const labRotation = () => labMarker.evaluate(async (marker) => {
        await Promise.all(marker.getAnimations().map((animation) => animation.finished));
        return getComputedStyle(marker).transform;
      });
      assert.deepEqual(await labMarker.evaluate((marker) => [marker.textContent, getComputedStyle(marker).transition]), worksMotion);
      assert.equal(await labRotation(), "none");
      assert.equal(await labHeading.isVisible(), false);
      assert.equal(await sleq.isVisible(), false);
      await labs.locator("summary").press("Enter");
      await labs.getByText(/November 27 · Can a model predict random tokens/).waitFor();
      assert.equal(await labRotation(), "matrix(0, 1, -1, 0, 0, 0)");
      assert.equal(await sleq.isVisible(), false);
      await labs.locator("summary").press("Space");
      await labHeading.waitFor({ state: "hidden" });
      assert.equal(await labRotation(), "none");
      await evaluation.locator("summary").click({ position: { x: 6, y: 10 } });
      await sleq.waitFor();
      await evaluation.locator("summary").press("Enter");
      await sleq.waitFor({ state: "hidden" });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await page.screenshot({ path: `/tmp/public-acceptance-teaching-${viewport.width}.png`, animations: "disabled" });
      for (const target of [labHeading, sleq]) {
        await page.goto(`${origin}/teaching#${await target.getAttribute("id")}`);
        await target.waitFor();
      }
      await page.goto(`${origin}/blog`);
      const series = page.getByRole("navigation", { name: "Reasoning Drift", exact: true });
      assert.equal(await series.count(), 0, "The list of posts has no reading order of its own");
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      await page.getByRole("link", { name: "When AI Reasoning Starts to Drift", exact: true }).click();
      await page.waitForURL("**/blog/when-ai-reasoning-starts-to-drift");
      assert.deepEqual(await series.getByRole("listitem").allInnerTexts(), ["Recognizing reasoning drift", "Measuring drift at the token level", "Testing context order"]);
      assert.equal(await series.locator('[aria-current="page"]').innerText(), "Recognizing reasoning drift");
      await series.screenshot({ path: `/tmp/public-acceptance-blog-series-${viewport.width}.png`, animations: "disabled" });
      await checkCalendarInViewport(viewport);
      await page.goto(origin);
    }
    const withoutScripts = await browser.newContext({ javaScriptEnabled: false });
    await withoutScripts.route((url) => url.origin !== origin, (route) => route.abort("blockedbyclient"));
    const plain = await withoutScripts.newPage();
    await plain.goto(`${origin}/publications`);
    assert.ok(await plain.locator("button[data-bibtex]").count() > 0);
    assert.equal(await plain.locator("button[data-bibtex]").filter({ visible: true }).count(), 0, "No BibTeX button is shown that JavaScript would have to handle");
    assert.ok(await plain.locator(".pub-authors").filter({ visible: true }).count() > 0, "Authors do not depend on JavaScript");
    await withoutScripts.close();
    const narrowViewport = { width: 320, height: 740 };
    await checkCalendarInViewport(narrowViewport);
    const missing = await page.goto(`${origin}/qa-page-that-does-not-exist-291837`);
    assert.equal(missing.status(), 404);
    assert.equal(await page.locator('link[rel="canonical"]').count(), 0, "A missing page is not another address of the home page");
    await page.getByRole("heading", { name: /not found/i }).waitFor();
    await page.getByRole("link", { name: "Back home", exact: true }).click();
    await page.waitForURL(`${origin}/`);
    const pages = fs.readdirSync(".next/server/app", { recursive: true }).filter((file) => file.endsWith(".html"));
    const published = collectReferencedNextStaticFiles({
      files: pages.map((file) => ({ abs: path.join(".next/server/app", file), assetPath: file })),
    }).map((file) => file.assetPath);
    assert.deepEqual([...loaded].filter((file) => !published.includes(file)), [], "Publishing content covers every script and style that public pages load");
    assert.deepEqual(errors, []);
    assert.deepEqual(warnings.filter((message) => !/ERR_BLOCKED_BY_CLIENT|status of (503|404)/.test(message)), []);
    console.log("[public-acceptance] PASS: desktop/mobile bilingual search, paper pages and links, BibTeX and keyboard disclosure, BIO reading, Teaching terms, blog series, calendar occurrences, retry, More dismissal, 404 recovery, zero writes");
  } catch (error) {
    console.error({ errors, warnings });
    console.error(server.getLogs());
    if (page) { await page.screenshot({ path: "/tmp/public-acceptance-failure.png" }).catch(() => {}); console.error((await page.locator("body").innerText().catch(() => "")).slice(-1200)); }
    throw error;
  } finally {
    await browser?.close(); await server.stop();
  }
}
main().catch((error) => { console.error(error.stack || error); process.exitCode = 1; });
