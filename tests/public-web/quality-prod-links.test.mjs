// The weekly Production Quality run is what notices a dead link on the live
// site. Pin what it has to report, and what it must not mistake for one.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

const SCRIPT = path.resolve("scripts/qa/quality-prod.mjs");

async function listen(t, handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

// Runs the check on a local site. `buildPages` gets the origin of a second
// server, which stands in for every other website, and returns { path: hrefs }.
// `images` has the share picture of a page, and `pictures` the addresses that answer with one.
async function checkSite(t, { buildPages, externalStatus = () => 200, images = {}, pictures = [] }) {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "quality-prod-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));

  const attempts = new Map();
  const external = await listen(t, (req, res) => {
    attempts.set(req.url, (attempts.get(req.url) || 0) + 1);
    res.writeHead(externalStatus(req.url, attempts.get(req.url))).end();
  });

  const pages = buildPages(external);
  const site = await listen(t, (req, res) => {
    const sitemap = (paths) => res.end(paths.map((p) => `<loc>${site}${p}</loc>`).join(""));
    if (req.url === "/sitemap.xml") return sitemap(["/sitemap-pages.xml"]);
    if (req.url === "/sitemap-pages.xml") return sitemap(Object.keys(pages));
    if (pictures.includes(req.url)) return res.writeHead(200, { "content-type": "image/jpeg" }).end("JPEG");
    if (req.url.startsWith("/share/")) return res.writeHead(302, { location: "/portrait.png" }).end();
    if (!pages[req.url]) return res.writeHead(404).end();
    const links = pages[req.url].map((href) => `<a href="${href}">link</a>`).join("");
    const image = images[req.url] ? `<meta property="og:image" content="${site}${images[req.url]}"/>` : "";
    return res.end(`<link rel="canonical" href="${req.url}">${image}${links}`);
  });

  // A scheduled run has no inputs, so max pages reaches the script empty.
  const env = { ...process.env, QUALITY_PROD_ORIGIN: site, QUALITY_PROD_MAX_PAGES: "" };
  const exitCode = await new Promise((resolve) => {
    execFile(process.execPath, [SCRIPT], { cwd, env }, (error) => resolve(error ? error.code : 0));
  });
  const report = JSON.parse(await readFile(path.join(cwd, "output/quality-prod/latest.json"), "utf8"));
  return { exitCode, external, report, site };
}

test("quality-prod: a dead link fails the run and names the pages that carry it", async (t) => {
  const { exitCode, external, report } = await checkSite(t, {
    buildPages: (other) => ({
      "/": ["/about", "/missing", `${other}/gone#section`],
      "/about": ["/", `${other}/gone`, `${other}/fine`],
    }),
    externalStatus: (url) => (url === "/gone" ? 404 : 200),
  });

  assert.deepEqual(report.issues, [
    { type: "broken-internal-link", path: "/missing", status: 404, pages: ["/"] },
    { type: "broken-external-link", url: `${external}/gone`, status: 404, pages: ["/", "/about"] },
  ]);
  assert.equal(exitCode, 1);
});

test("quality-prod: a site that refuses, fails or briefly loses a page is not a dead link", async (t) => {
  const refusals = [403, 429, 500, 999];
  const { exitCode, external, report } = await checkSite(t, {
    buildPages: (other) => ({
      "/": [
        ...refusals.map((status) => `${other}/${status}`),
        `${other}/404-once`,
        // As React writes /moore's?a=1&b=2 into an attribute.
        `${other}/moore&#x27;s?a=1&amp;b=2`,
        "http://127.0.0.1:1/unreachable",
        "mailto:someone@example.com",
      ],
    }),
    externalStatus: (url, attempt) => {
      if (refusals.includes(Number(url.slice(1)))) return Number(url.slice(1));
      if (url === "/404-once") return attempt === 1 ? 404 : 200;
      return url === "/moore's?a=1&b=2" ? 200 : 404;
    },
  });

  assert.deepEqual(report.issues, []);
  assert.equal(exitCode, 0);
  assert.equal(report.externalLinks.checked, 7);
  assert.deepEqual(report.externalLinks.unverified, [
    { url: "http://127.0.0.1:1/unreachable", status: 0 },
    ...refusals.map((status) => ({ url: `${external}/${status}`, status })),
  ]);
  assert.equal(report.config.maxPages, 120);
});

test("quality-prod: a page whose share picture is missing fails the run", async (t) => {
  const { exitCode, report, site } = await checkSite(t, {
    buildPages: () => ({ "/": [], "/blog/drawn": [], "/blog/lost": [] }),
    images: { "/": "/portrait.png", "/blog/drawn": "/share/blog/drawn.jpg?v=1&amp;w=2", "/blog/lost": "/share/blog/lost.jpg?v=1" },
    pictures: ["/portrait.png", "/share/blog/drawn.jpg?v=1&w=2"],
  });

  assert.deepEqual(report.issues, [
    { type: "broken-share-image", url: `${site}/share/blog/lost.jpg?v=1`, status: 302, pages: ["/blog/lost"] },
  ]);
  assert.equal(exitCode, 1);
});
