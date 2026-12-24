import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

import { chromium } from "playwright-core";

import {
  buildGoogleAnalyticsInitScript,
  isGoogleAnalyticsId,
  normalizeGoogleAnalyticsId,
} from "../../lib/shared/google-analytics.ts";
import { launchBrowser } from "../../scripts/_lib/playwright.mjs";

test("google analytics: normalizes GA4 measurement ids", () => {
  assert.equal(normalizeGoogleAnalyticsId(" g-abc123def4 "), "G-ABC123DEF4");
  assert.equal(normalizeGoogleAnalyticsId(""), "");
  assert.equal(normalizeGoogleAnalyticsId("   "), "");
});

test("google analytics: rejects invalid ids", () => {
  assert.equal(normalizeGoogleAnalyticsId("G-ABCD"), null);
  assert.equal(normalizeGoogleAnalyticsId("G-ABC123DEF45"), null);
  assert.equal(normalizeGoogleAnalyticsId("UA-123456-1"), null);
  assert.equal(normalizeGoogleAnalyticsId("G-ABC 123"), null);
  assert.equal(normalizeGoogleAnalyticsId("G-ABC123');alert(1);//"), null);
  assert.equal(isGoogleAnalyticsId("G-ABC123DEF4"), true);
  assert.equal(isGoogleAnalyticsId("not-ga"), false);
});

test("google analytics: init script safely serializes the measurement id", () => {
  const script = buildGoogleAnalyticsInitScript("g-abc123def4", "site.example.test");
  assert.match(script, /gtag\('config', "G-ABC123DEF4", \{ anonymize_ip: true \}\);/);
  assert.doesNotMatch(script, /'G-ABC123DEF4'/);
  assert.equal(buildGoogleAnalyticsInitScript("G-ABC123');alert(1);//", "site.example.test"), "");
  assert.equal(buildGoogleAnalyticsInitScript("", "site.example.test"), "");
});

test("google analytics: only visits to the public pages of the live site are counted", () => {
  const script = buildGoogleAnalyticsInitScript("G-ABC123DEF4", "site.example.test");
  const visit = (address) => {
    const page = vm.createContext({
      location: new URL(address),
      document: { createElement: () => ({}), head: { append: (element) => page.loaded.push(element.src) } },
      loaded: [],
    });
    page.window = page;
    vm.runInContext(script, page);
    return { loaded: page.loaded, commands: Array.from(page.dataLayer ?? [], ([command]) => command) };
  };
  for (const path of ["/", "/blog/a-post", "/authors", "/publications?from=mail"]) {
    assert.deepEqual(visit(`https://site.example.test${path}`), {
      loaded: ["https://www.googletagmanager.com/gtag/js?id=G-ABC123DEF4"],
      commands: ["js", "config"],
    }, path);
  }
  for (const address of [
    "https://staging.site.example.test/",
    "http://localhost:3000/",
    "https://site.example.test/site-admin",
    "https://site.example.test/site-admin/content",
    "https://site.example.test/auth?next=/private",
  ]) assert.deepEqual(visit(address), { loaded: [], commands: [] }, address);
});

test("google analytics: our own checks of the live site are not counted", async (t) => {
  t.mock.method(chromium, "launch", async (options) => options);
  const { args } = await launchBrowser({ args: ["--no-proxy-server"] });
  assert.equal(args.length, 2);
  assert.match(args[0], /^--host-resolver-rules=/);
  for (const host of ["www.googletagmanager.com", "static.cloudflareinsights.com"]) {
    assert.ok(args[0].includes(`MAP ${host} ~NOTFOUND`), host);
  }
  // These can open the live site. A browser that they start on their own would be counted.
  for (const name of ["production-style-regression", "search-snapshots", "smoke-prod", "ui-compare-snapshots"]) {
    const script = readFileSync(new URL(`../../scripts/qa/${name}.mjs`, import.meta.url), "utf8");
    assert.match(script, /launchBrowser\(/, name);
    assert.doesNotMatch(script, /playwright-core/, name);
  }
});
