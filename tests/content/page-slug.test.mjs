import { test } from "node:test";
import assert from "node:assert/strict";

import {
  assertPageSlugAvailable,
  isValidPageSlug,
  joinPageSlug,
  pageSlugLeaf,
  pageSlugParent,
} from "../../lib/pages/slug.ts";
import { importServerModule } from "../helpers/server-module-hooks.mjs";

test("isValidPageSlug accepts flat single-segment slugs", () => {
  assert.equal(isValidPageSlug("about"), true);
  assert.equal(isValidPageSlug("a"), true);
  assert.equal(isValidPageSlug("hello-world-2"), true);
});

test("isValidPageSlug accepts hierarchical slugs up to 4 levels", () => {
  assert.equal(isValidPageSlug("docs/intro"), true);
  assert.equal(isValidPageSlug("docs/api/v1/auth"), true);
});

test("isValidPageSlug rejects 5+ levels", () => {
  assert.equal(isValidPageSlug("a/b/c/d/e"), false);
});

test("isValidPageSlug rejects leading / trailing / double slashes", () => {
  assert.equal(isValidPageSlug("/about"), false);
  assert.equal(isValidPageSlug("about/"), false);
  assert.equal(isValidPageSlug("docs//intro"), false);
});

test("isValidPageSlug rejects per-segment violations", () => {
  assert.equal(isValidPageSlug("Docs"), false); // uppercase
  assert.equal(isValidPageSlug("docs/-intro"), false); // leading dash
  assert.equal(isValidPageSlug("docs/intro_"), false); // underscore
  assert.equal(isValidPageSlug("docs/-"), false); // single dash
});

test("isValidPageSlug rejects empty / non-string", () => {
  assert.equal(isValidPageSlug(""), false);
  assert.equal(isValidPageSlug("//"), false);
});

test("a page cannot take /cv, which leads to the CV file", async () => {
  assert.throws(() => assertPageSlugAvailable("cv"), /CV chosen in Settings/);
  assert.throws(() => assertPageSlugAvailable("CV"), /invalid page slug/);
  for (const slug of ["about", "cv-2026", "cv/teaching", "docs/cv"]) assertPageSlugAvailable(slug);

  const { createPage, movePage } = await importServerModule("lib/pages/store.ts");
  await assert.rejects(createPage("cv", "---\ntitle: CV\n---\n"), /CV chosen in Settings/);
  await assert.rejects(movePage("about", "cv", "sha"), /CV chosen in Settings/);
});

test("pageSlugParent extracts parent path", () => {
  assert.equal(pageSlugParent("docs/api/auth"), "docs/api");
  assert.equal(pageSlugParent("docs/intro"), "docs");
  assert.equal(pageSlugParent("about"), null);
});

test("pageSlugLeaf returns last segment", () => {
  assert.equal(pageSlugLeaf("docs/api/auth"), "auth");
  assert.equal(pageSlugLeaf("about"), "about");
});

test("joinPageSlug stitches parent + leaf", () => {
  assert.equal(joinPageSlug("docs/api", "auth"), "docs/api/auth");
  assert.equal(joinPageSlug(null, "about"), "about");
  assert.equal(joinPageSlug("", "about"), "about");
});
