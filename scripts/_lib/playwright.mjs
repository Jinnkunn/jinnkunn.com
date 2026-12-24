import { chromium } from "playwright-core";

/**
 * Shared Playwright helpers for repo scripts.
 *
 * The smoke / snapshot / compare scripts all reach for the same
 * "launch a headless Chromium, preferring the installed Chrome channel
 * if present, otherwise fall back to the bundled binary" routine, and
 * the same "navigate but tolerate the common transient waitUntil
 * errors" routine. Extracting them removes a dozen lines of boilerplate
 * per script and keeps the launch policy consistent.
 */

// The live site loads its visitor counters from these hosts. Our own checks open many
// pages, and most of the counted visits used to be theirs, so their browser cannot
// find these hosts. A script that passes its own rules replaces these ones, which is
// fine for a local server: it loads no counter.
const NOT_COUNTED =
  "--host-resolver-rules=MAP static.cloudflareinsights.com ~NOTFOUND, MAP www.googletagmanager.com ~NOTFOUND";

export async function launchBrowser(options = {}) {
  const {
    headless = true,
    channel = process.env.PLAYWRIGHT_CHANNEL || "chrome",
    args = [],
    ...rest
  } = options;
  const launch = { headless, args: [NOT_COUNTED, ...args], ...rest };
  try {
    return await chromium.launch({ channel, ...launch });
  } catch {
    return await chromium.launch(launch);
  }
}

// A paragraph containing only colored text can compile to a standalone span.
// Measure the visible gap across both kinds of siblings, regardless of which
// one owns the margin. Skip the intro columns and embedded collections.
export function readDocumentParagraphGaps(page) {
  const body = ":is(.notion-root > .mdx-post__body, .home-rich-text--variant-classicBody .home-section__body)";
  const paragraph = ":is(p, span[data-color])";
  return page.locator(`${body} > ${paragraph} + ${paragraph}`).evaluateAll((nodes) =>
    nodes.map((node) => node.getBoundingClientRect().top - node.previousElementSibling.getBoundingClientRect().bottom),
  );
}

export async function gotoWithFallback(page, url, options = {}) {
  const {
    waitUntil = "domcontentloaded",
    timeout = 30_000,
    fallbackWaitUntil = "commit",
    fallbackTimeout = 20_000,
  } = options;
  try {
    await page.goto(url, { waitUntil, timeout });
    return;
  } catch (error) {
    const msg = String(error || "");
    if (msg.includes("interrupted by another navigation")) {
      await page.waitForLoadState("domcontentloaded", { timeout: 10_000 }).catch(() => {});
      return;
    }
    await page.goto(url, { waitUntil: fallbackWaitUntil, timeout: fallbackTimeout });
  }
}
