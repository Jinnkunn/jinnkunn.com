import test from "node:test";
import assert from "node:assert/strict";

import {
  buildParentByPageIdMap,
  blogSourceRouteForPublicPath,
  canonicalizePublicRoute,
  findProtectedByPageHierarchy,
  findProtectedMatch,
  pickProtectedRule,
  lookupPageIdForPath,
  normalizePathname,
  resolveNotionIdPathRedirect,
} from "../../lib/routes/strategy.mjs";
import * as moduleEntry from "../../lib/routes/strategy.mjs";
import * as typedEntry from "../../lib/routes/strategy.ts";

// The app bundles strategy.mjs for "@/lib/routes/strategy" while the Worker entry
// imports strategy.ts, so a difference would give one page two access decisions.
test("both strategy entries decide every address the same way", () => {
  assert.deepEqual(Object.keys(moduleEntry).sort(), Object.keys(typedEntry).sort());
  const id = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const child = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
  const paths = ["/", "", "/guide", "/guide/", "/guide/part", "/guidebook", "/pages/guide", "/pages/guide/part", "/pages", "/pages/",
    "/pages/pages/guide", "/list", "/list/post", "/blog", "/blog/post", "/blog/list/post", "/pages/blog/post", "/notes/a", "/pages/notes/a", `/${id}`];
  const rulePaths = ["/", "/guide", "/guide/part", "/pages/guide", "/pages/pages/guide", "/blog/post", "/notes"];
  const rules = rulePaths.flatMap((path) => ["exact", "prefix"].map((mode) => ({ id: `${mode} ${path}`, path, mode, token: "t" })));
  const byPage = [{ id: "page", key: "pageId", pageId: id, path: "/unused", mode: "prefix", token: "t" }];
  const routesMap = { "/guide": id, "/blog/list/post": child, "/notes/a": child };
  const parents = { [id]: "", [child]: id };
  for (const path of paths) {
    for (const name of ["normalizePathname", "canonicalizePublicRoute", "blogSourceRouteForPublicPath"]) {
      assert.equal(moduleEntry[name](path), typedEntry[name](path), `${name} ${path}`);
    }
    assert.equal(moduleEntry.lookupPageIdForPath(path, routesMap), typedEntry.lookupPageIdForPath(path, routesMap), `page id ${path}`);
    assert.equal(moduleEntry.resolveNotionIdPathRedirect(path, { [id]: "/guide" }), typedEntry.resolveNotionIdPathRedirect(path, { [id]: "/guide" }), `redirect ${path}`);
    for (const set of [...rules.map((rule) => [rule]), rules, byPage, [...byPage, ...rules]]) {
      assert.equal(moduleEntry.findProtectedMatch(path, set)?.id, typedEntry.findProtectedMatch(path, set)?.id, `match ${path}`);
      assert.equal(moduleEntry.pickProtectedRule(path, set, routesMap, parents)?.id, typedEntry.pickProtectedRule(path, set, routesMap, parents)?.id, `rule ${path}`);
    }
  }
});

test("normalizePathname()", () => {
  assert.equal(normalizePathname(""), "/");
  assert.equal(normalizePathname(" / "), "/");
  assert.equal(normalizePathname("/a/"), "/a");
  assert.equal(normalizePathname("/a/b///"), "/a/b//"); // only strips a single trailing slash
});

test("canonicalizePublicRoute()", () => {
  assert.equal(canonicalizePublicRoute("/blog/list"), "/blog");
  assert.equal(canonicalizePublicRoute("/blog/list/foo"), "/blog/foo");
  assert.equal(canonicalizePublicRoute("/list/foo"), "/blog/foo");
  assert.equal(canonicalizePublicRoute("/list"), "/blog");
  assert.equal(canonicalizePublicRoute("/blog/foo"), "/blog/foo");
});

test("resolveNotionIdPathRedirect()", () => {
  const pageIdToRoute = { "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa": "/news/" };
  assert.equal(resolveNotionIdPathRedirect("/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", pageIdToRoute), "/news");
  assert.equal(resolveNotionIdPathRedirect("/bbbb", pageIdToRoute), "");
});

test("lookupPageIdForPath() maps canonical /blog/<slug> to backing /blog/list/<slug>", () => {
  const routes = {
    "/blog/list/my-post": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  };
  assert.equal(lookupPageIdForPath("/blog/my-post", routes), "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
});

test("blogSourceRouteForPublicPath()", () => {
  assert.equal(blogSourceRouteForPublicPath("/blog/my-post"), "/blog/list/my-post");
  assert.equal(blogSourceRouteForPublicPath("/blog/list/my-post"), "/blog/list/my-post"); // canonicalized first
  assert.equal(blogSourceRouteForPublicPath("/works"), "");
});

test("findProtectedMatch(): exact protects subtree", () => {
  const rules = [
    { id: "1", path: "/teaching", mode: "exact", token: "x" },
  ];
  assert.equal(findProtectedMatch("/teaching", rules)?.id, "1");
  assert.equal(findProtectedMatch("/teaching/archive", rules)?.id, "1");
  assert.equal(findProtectedMatch("/other", rules), null);
});

test("findProtectedMatch(): covers a page's /pages address", () => {
  const rules = [{ id: "1", path: "/teaching/archive", mode: "prefix", token: "x" }];
  assert.equal(findProtectedMatch("/pages/teaching/archive", rules)?.id, "1");
  assert.equal(findProtectedMatch("/pages/teaching/archive/2024", rules)?.id, "1");
  assert.equal(findProtectedMatch("/pages/teaching", rules), null);
});

test("findProtectedByPageHierarchy(): returns nearest protected ancestor", () => {
  const pageId = "cccccccccccccccccccccccccccccccc";
  const parentByPageId = {
    aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: "",
    bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    cccccccccccccccccccccccccccccccc: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  };
  const rules = [
    {
      id: "r-home",
      key: "pageId",
      pageId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      path: "/",
      mode: "prefix",
      token: "h",
      auth: "password",
    },
    {
      id: "r-teaching",
      key: "pageId",
      pageId: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      path: "/teaching",
      mode: "prefix",
      token: "t",
      auth: "github",
    },
  ];

  assert.equal(findProtectedByPageHierarchy(pageId, rules, parentByPageId)?.id, "r-teaching");
});

test("buildParentByPageIdMap(): normalizes dashed ids from routes-manifest", () => {
  const parentByPageId = buildParentByPageIdMap([
    {
      id: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      parentId: "",
    },
    {
      id: "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
      parentId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
    },
  ]);

  assert.deepEqual(parentByPageId, {
    aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: "",
    bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  });
});

test("pickProtectedRule(): prefers page hierarchy rule over path match", () => {
  const rules = [
    {
      id: "by-path",
      key: "path",
      path: "/blog",
      mode: "prefix",
      token: "p",
      auth: "password",
    },
    {
      id: "by-page",
      key: "pageId",
      pageId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      path: "/works",
      mode: "prefix",
      token: "g",
      auth: "github",
    },
  ];
  const routesMap = {
    "/blog/list/post-a": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  };
  const parentByPageId = {
    aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa: "",
  };

  const out = pickProtectedRule("/blog/post-a", rules, routesMap, parentByPageId);
  assert.equal(out?.id, "by-page");
});

test("pickProtectedRule(): falls back to longest prefix path match", () => {
  const rules = [
    { id: "r1", path: "/teaching", mode: "prefix", token: "1" },
    { id: "r2", path: "/teaching/archive", mode: "prefix", token: "2" },
  ];

  const out = pickProtectedRule("/teaching/archive/2024-25-fall", rules, {}, {});
  assert.equal(out?.id, "r2");
});
