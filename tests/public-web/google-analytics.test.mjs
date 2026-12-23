import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";

import {
  buildGoogleAnalyticsInitScript,
  isGoogleAnalyticsId,
  normalizeGoogleAnalyticsId,
} from "../../lib/shared/google-analytics.ts";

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
