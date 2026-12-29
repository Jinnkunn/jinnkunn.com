import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { assertPageSlugAvailable } from "../../lib/pages/slug.ts";
import { micrositeRoutes } from "../../lib/shared/microsites.ts";
import { exportMicrosites } from "../../scripts/build/export-static-shell-assets.mjs";
import { ORIGIN, publishedSite } from "../helpers/published-site.mjs";
import { importServerModule } from "../helpers/server-module-hooks.mjs";
import { signInToStaging } from "../helpers/staging-visitor.mjs";

const { generateStaticParams, GET } = await importServerModule("app/www2027/[[...file]]/route.ts");
const page = "/www2027/teaser";
const movie = `${page}/teaser-v13.mp4`;
const shell = `/__static${page}.html`;
const html = fs.readFileSync("microsites/www2027/teaser/index.html", "utf8");

test("the teaser is a standalone document, not an indexed CMS page", () => {
  assertPageSlugAvailable("www2027-news");
  for (const slug of ["www2027", "www2027/teaser", "www2027/labs"]) {
    assert.throws(() => assertPageSlugAvailable(slug), /reserved for a microsite/);
  }
  for (const file of ["content-routes", "search-index"]) {
    assert.doesNotMatch(fs.readFileSync(`content/generated/${file}.json`, "utf8"), /\/www2027\b/);
  }
  assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
  assert.match(html, /<base href="\/www2027\/teaser\/">/);
  assert.doesNotMatch(html, /googletagmanager|google-analytics|\/_next\//);
  assert.match(html, /<video controls playsinline preload="metadata"/);
  assert.equal(html.match(/class="scene"/g).length, 11);
  const vtt = fs.readFileSync("microsites/www2027/teaser/teaser-v13.en.vtt");
  assert.ok(html.includes(`data:text/vtt;base64,${vtt.toString("base64")}`));
  for (const [, ref] of html.matchAll(/(?:src|href|poster)="(?!https:|data:|\/)([^"#]+)/g)) {
    assert.ok(micrositeRoutes.has(`${page}/${ref}`), ref);
  }
});

test("Next renders only listed files, the export preserves bytes and leaves video on R2", async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "microsite-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const app = path.join(tmp, "app");
  const assets = path.join(tmp, "__static");
  for (const params of generateStaticParams()) {
    const route = "/www2027/" + params.file.join("/");
    const res = await GET(new Request(ORIGIN + route), { params: Promise.resolve(params) });
    if (route === movie) {
      assert.equal(res.headers.get("location"), "https://cdn.jinkunchen.com/tutorials/www2027/teaser-v13.mp4");
      continue;
    }
    assert.equal(res.status, 200, route);
    assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow");
    const out = path.join(app, `${route}.body`);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, Buffer.from(await res.arrayBuffer()));
  }
  exportMicrosites(app, assets);
  assert.equal(fs.readFileSync(path.join(app, page + ".html"), "utf8"), html);
  assert.equal(fs.existsSync(path.join(assets, movie)), false);
  for (const { kind, route } of micrositeRoutes.values()) {
    if (kind === "asset") assert.deepEqual(fs.readFileSync(path.join(assets, route)), fs.readFileSync(path.join("microsites", route)));
  }
  const unknown = await GET(new Request(ORIGIN), { params: Promise.resolve({ file: ["teaser", "index.html"] }) });
  assert.equal(unknown.status, 404);
});

test("unopened microsite paths use the site 404 after staging sign-in, without resolving the requested path", async (t) => {
  const missing = "<main><h1>Page not found</h1></main>";
  const { env, visit } = publishedSite(t, {
    next(request) {
      assert.equal(request.url, ORIGIN + "/_not-found");
      return new Response(request.method === "HEAD" ? null : missing, {
        status: 404, headers: { "content-type": "text/html; charset=utf-8" },
      });
    },
  });
  for (const path of ["/www2027", "/www2027/", "/www2027/labs/?ref=paper", page + "/index.html"]) {
    const response = await visit(path);
    assert.equal(response.status, 404, path);
    assert.equal(response.headers.has("location"), false, path);
    assert.match(response.headers.get("content-type"), /^text\/html/, path);
    assert.equal(await response.text(), missing, path);
  }
  const head = await visit("/www2027/", { method: "HEAD" });
  assert.equal(head.status, 404);
  assert.equal(await head.text(), "");
  const cookie = await signInToStaging(env);
  assert.equal((await visit("/www2027")).status, 302);
  const signedIn = await visit("/www2027", { headers: { cookie } });
  assert.equal(signedIn.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(await signedIn.text(), missing);
});

test("only the teaser is open, and companion files follow staging and the active publication", async (t) => {
  const { env, publish, visit } = publishedSite(t);
  publish("teaser", {}, undefined, { [shell]: html });
  const css = `${page}/player.css`;
  const fetchAsset = env.ASSETS.fetch;
  env.ASSETS.fetch = async (req) => new URL(req.url).pathname === `/__static${css}`
    ? new Response("/* teaser */") : fetchAsset(req);
  for (const route of [page, page + "/"]) {
    const res = await visit(route);
    assert.equal(res.headers.get("x-static-overlay"), "1");
    assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow");
    assert.match(res.headers.get("cache-control"), /\bno-transform\b/);
    const rules = JSON.parse(res.headers.get("speculation-rules"));
    assert.equal(decodeURIComponent(rules), "data:application/speculationrules+json,{}");
    assert.equal(await res.text(), html);
  }
  assert.equal((await visit("/__static" + css)).status, 404);
  assert.equal((await visit(movie, { method: "POST" })).status, 405);
  assert.equal(await (await visit(css)).text(), "/* teaser */");
  const cookie = await signInToStaging(env);
  for (const route of [page, css, movie]) assert.equal((await visit(route)).status, 302);
  const signedIn = await visit(page, { headers: { cookie } });
  assert.equal(signedIn.headers.get("cache-control"), "private, no-store, no-transform");
  assert.ok(signedIn.headers.has("speculation-rules"));
  const asset = await visit(css, { headers: { cookie } });
  assert.equal(asset.headers.has("speculation-rules"), false);
  assert.equal(asset.headers.get("cache-control"), "private, no-store");
  assert.equal(await asset.text(), "/* teaser */");
  publish("without-teaser", {});
  assert.equal((await visit(css, { headers: { cookie } })).status, 404);
});

test("seeking and HEAD use the registered movie without sending credentials to the CDN", async (t) => {
  const { publish, visit } = publishedSite(t);
  publish("teaser", {}, undefined, { [shell]: html });
  const cdn = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://cdn.jinkunchen.com/tutorials/www2027/teaser-v13.mp4");
    assert.equal(options.headers.has("cookie"), false);
    assert.equal(options.headers.has("authorization"), false);
    if (options.method === "HEAD") return new Response(null, { headers: { "content-length": "30761329" } });
    assert.equal(options.headers.get("range"), "bytes=4-5");
    return new Response("ef", { status: 206, headers: { "content-range": "bytes 4-5/30761329" } });
  });
  const head = await visit(movie, { method: "HEAD" });
  assert.equal(head.headers.get("content-length"), "30761329");
  const res = await visit(movie + "?ignored=1", { headers: { range: "bytes=4-5", cookie: "session=test", authorization: "Bearer test" } });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get("content-range"), "bytes 4-5/30761329");
  assert.equal(res.headers.get("x-robots-tag"), "noindex, nofollow");
  assert.equal(await res.text(), "ef");
  assert.equal(cdn.mock.callCount(), 2);
});
