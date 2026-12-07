import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  STATIC_ASSET_CACHE_RULES,
  toNextHeaderSource,
} from "../../lib/shared/static-asset-cache.mjs";
import { ASSET_HEADERS } from "../../scripts/build/export-static-shell-assets.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), "utf8");

async function nextConfig() {
  const mod = await import("../../next.config.mjs");
  return mod.default("phase-production-build");
}

test("static asset cache: every public cache rule reaches the Workers Assets _headers file", async () => {
  const cfg = await nextConfig();
  const nextRules = await cfg.headers();
  for (const [pattern, value] of STATIC_ASSET_CACHE_RULES) {
    assert.ok(
      ASSET_HEADERS.includes(`${pattern}\n  Cache-Control: ${value}\n`),
      `_headers is missing ${pattern}`,
    );
    const nextRule = nextRules.find((rule) => rule.source === toNextHeaderSource(pattern));
    assert.ok(nextRule, `next.config headers() is missing ${pattern}`);
    assert.deepEqual(nextRule.headers, [{ key: "Cache-Control", value }]);
  }
  for (const prefix of ["/web_image/*", "/styles/*", "/fonts/*", "/assets/*", "/_next/static/*"]) {
    assert.ok(
      STATIC_ASSET_CACHE_RULES.some(([pattern]) => pattern === prefix),
      `${prefix} must have an explicit cache rule`,
    );
  }
});

test("static asset cache: next.config declares no static cache rule that _headers lacks", async () => {
  const cfg = await nextConfig();
  const declared = new Set(STATIC_ASSET_CACHE_RULES.map(([pattern]) => toNextHeaderSource(pattern)));
  const exempt = new Set(["/:path*", "/site-admin/:path*", "/api/site-admin/:path*"]);
  for (const rule of await cfg.headers()) {
    if (exempt.has(rule.source)) continue;
    assert.ok(declared.has(rule.source), `${rule.source} is cached by next.config only; add it to static-asset-cache.mjs`);
  }
});

test("static asset cache: Next image optimization stays off on the Worker", async () => {
  const cfg = await nextConfig();
  assert.equal(cfg.images?.unoptimized, true);
});

test("static assets: icons and shared images stay small", () => {
  const css = read("public/styles/super-inline.css");
  const icons = [...new Set([...css.matchAll(/url\((\/web_image\/[^)]+)\)/g)].map((m) => m[1]))];
  assert.ok(icons.length > 0, "expected icon links in super-inline.css");
  for (const icon of icons) {
    const size = fs.statSync(path.join(repoRoot, "public", icon)).size;
    assert.ok(size <= 16 * 1024, `${icon} is ${size} bytes; inline icons render at 20px`);
  }
  for (const [rel, budget] of [["public/assets/logo.png", 32 * 1024], ["public/assets/favicon.png", 64 * 1024]]) {
    const size = fs.statSync(path.join(repoRoot, rel)).size;
    assert.ok(size <= budget, `${rel} is ${size} bytes (budget ${budget})`);
  }
});

test("fonts: Geist Mono is not preloaded and Geist Sans does not swap late", () => {
  const fonts = read("app/fonts.ts");
  const mono = fonts.slice(fonts.indexOf("export const GeistMono"));
  const sans = fonts.slice(fonts.indexOf("export const GeistSans"), fonts.indexOf("export const GeistMono"));
  assert.match(mono, /preload:\s*false/);
  assert.match(sans, /display:\s*"optional"/);
  assert.doesNotMatch(read("app/layout.tsx"), /geist\/font\//, "load Geist through app/fonts.ts");
});

test("fonts: toggle and punctuation glyphs come from the small Noto subset", () => {
  const css = read("public/styles/super-inline.css");
  const faces = [...css.matchAll(/@font-face\s*\{[^}]*font-family:\s*"Noto Sans"[^}]*\}/g)].map((m) => m[0]);
  assert.equal(faces.length, 8, "two faces (subset + full) per weight");
  const covers = (range, cp) =>
    range.split(",").some((part) => {
      const [a, b] = part.trim().replace(/U\+/g, "").split("-");
      return cp >= parseInt(a, 16) && cp <= parseInt(b || a, 16);
    });
  for (const face of faces) {
    const src = /url\("([^"]+)"\)/.exec(face)[1];
    const range = /unicode-range:\s*([^;]+);/.exec(face)[1];
    assert.ok(fs.existsSync(path.join(repoRoot, "public", src)), `${src} exists`);
    const isSubset = src.endsWith("-greek-punct.woff2");
    for (const cp of [0x2023, 0x2009, 0x200b, 0x03b8]) {
      assert.equal(covers(range, cp), isSubset, `${src} ${isSubset ? "must" : "must not"} cover U+${cp.toString(16)}`);
    }
    if (isSubset) {
      assert.ok(fs.statSync(path.join(repoRoot, "public", src)).size <= 16 * 1024, `${src} stays small`);
    }
  }
});

test("static asset delivery: no page loads Cloudflare's email-decode script", () => {
  // Cloudflare does not obfuscate emails in Worker-generated HTML, and when it
  // does obfuscate it injects the decoder itself; a hard-coded tag only adds a
  // request to every page view.
  for (const file of ["app/layout.tsx", "app/(classic)/layout.tsx", "next.config.mjs"]) {
    assert.doesNotMatch(read(file), /email-decode|cdn-cgi\/scripts/, file);
  }
});
