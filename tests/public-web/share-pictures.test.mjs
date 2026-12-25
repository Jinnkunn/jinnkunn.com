import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import sharp from "sharp";

import { buildPageMetadata, getMetadataBase } from "../../lib/seo/metadata.ts";
import { articleSharePicture, paperSharePicture } from "../../lib/seo/share-picture.ts";
import { sharePictureAssetPath } from "../../lib/shared/static-release.ts";
import { escapeHtml } from "../../lib/shared/text-utils.mjs";
import { drawSharePicture } from "../../scripts/build/share-pictures.mjs";
import { ORIGIN, publishedSite, reachedNext } from "../helpers/published-site.mjs";
import { signInToStaging } from "../helpers/staging-visitor.mjs";

const cfg = {
  siteName: "Ada Example.",
  lang: "en",
  seo: { title: "Ada Example", description: "The whole site", favicon: "", ogImage: "/assets/profile.png", pageOverrides: {} },
};
const signature = ["Ada Example", getMetadataBase().host];
const post = {
  slug: "drift", href: "/blog/drift", title: "When Reasoning Drifts", description: "It often starts small.",
  dateText: "January 5, 2026", dateIso: "2026-01-05",
};
const paper = { title: "Ordered Context", year: "2025", url: "", labels: ["conference"], authors: ["A. Example", "B. Author"], venue: "" };
const paperPicture = (changes) => paperSharePicture(cfg, "/publications/ordered-context", { ...paper, ...changes });

test("the picture of an article shows its title, description and date", () => {
  const picture = articleSharePicture(cfg, post);
  assert.equal(picture.alt, ["When Reasoning Drifts", "It often starts small.", "January 5, 2026", ...signature].join("\n"));
  assert.match(picture.url, /^\/share\/blog\/drift\.jpg\?v=[0-9a-f]{8}$/);
  // An empty line keeps the place of a part the article lacks.
  assert.equal(
    articleSharePicture(cfg, { ...post, description: null, dateIso: "" }).alt,
    ["When Reasoning Drifts", "", "", ...signature].join("\n"),
  );
});

test("a picture gets a new address when its words change", () => {
  const { url } = articleSharePicture(cfg, post);
  assert.equal(articleSharePicture(cfg, { ...post }).url, url);
  assert.notEqual(articleSharePicture(cfg, { ...post, title: "When Reasoning Drifted" }).url, url);
});

test("the picture of a paper names its venue the short way", () => {
  assert.equal(paperPicture().alt, ["Ordered Context", "A. Example, B. Author", "Conference, 2025", ...signature].join("\n"));
  for (const [venue, expected] of [
    ["2021 22nd IEEE International Conference on Mobile Data Management (MDM), Toronto, ON, Canada", "MDM 2021"],
    ["31st SIGKDD Conference on Knowledge Discovery and Data Mining (KDD)", "KDD 2025"],
    ["The 40th Annual AAAI Conference on Artificial Intelligence (AAAI-26)", "AAAI-26"],
    ["Proceedings of ICPR 2024, Lecture Notes in Computer Science", "ICPR 2024"],
    ["Findings of the Association for Computational Linguistics: ACL 2026", "Findings of ACL 2026"],
    ["SoftwareX, vol 28, 101952. Elsevier.", "SoftwareX, 2025"],
  ]) {
    assert.equal(paperPicture({ venue }).alt.split("\n")[2], expected);
  }
  assert.equal(paperPicture({ labels: ["arXiv"], venue: "arXiv preprint" }).alt.split("\n")[2], "Preprint, 2025");
  assert.equal(paperPicture({ labels: [], year: "2023 and Before" }).alt.split("\n")[2], "");
});

test("a picture only gets words that fit and that its font has", () => {
  const authors = Array.from({ length: 30 }, (_, index) => `A. Author${index}`);
  const [title, details] = paperPicture({ title: "Long words ".repeat(30), authors }).alt.split("\n");
  assert.ok(title.length <= 151 && / (?:Long|words)…$/.test(title), title);
  assert.ok(details.length <= 130 && / A\. Author\d et al\.$/.test(details), details);
  assert.equal(articleSharePicture(cfg, { ...post, description: "推理为什么会漂移" }).alt.split("\n")[1], "");
  assert.equal(articleSharePicture(cfg, { ...post, title: "推理为什么会漂移" }), undefined);
});

test("a page announces its share picture unless someone chose an image", () => {
  const sharePicture = articleSharePicture(cfg, post);
  const images = (options) => {
    const { openGraph, twitter } = buildPageMetadata({ cfg, title: post.title, pathname: post.href, sharePicture, ...options });
    return [openGraph.images, twitter.images];
  };
  assert.deepEqual(images(), [[sharePicture], [{ url: sharePicture.url, alt: sharePicture.alt }]]);
  assert.deepEqual(images({ articleImages: { cover: "/assets/cover.png" } }), [[{ url: "/assets/cover.png" }], ["/assets/cover.png"]]);
  assert.deepEqual(images({ sharePicture: undefined }), [[{ url: "/assets/profile.png" }], ["/assets/profile.png"]]);
});

/** The first and the last column of the text area with something dark in it. */
async function inkRange(jpeg) {
  const { data, info } = await sharp(jpeg).extract({ left: 0, top: 0, width: 840, height: 630 })
    .greyscale().raw().toBuffer({ resolveWithObject: true });
  const dark = data.reduce((columns, value, index) => (value < 128 ? columns.add(index % info.width) : columns), new Set());
  return [Math.min(...dark), Math.max(...dark)];
}

test("a picture is drawn in the site's own font", async () => {
  const jpeg = await drawSharePicture(["0123456789", "", "", ...signature].join("\n"));
  const { format, width, height } = await sharp(jpeg).metadata();
  assert.deepEqual({ format, width, height }, { format: "jpeg", width: 1200, height: 630 });
  // Another font is drawn without an error. In Helvetica, these digits end at 459.
  const [left, right] = await inkRange(jpeg);
  assert.ok(Math.abs(left - 80) <= 3 && Math.abs(right - 490) <= 3, `The digits reach from ${left} to ${right}.`);
});

test("the text of a picture stays clear of the portrait", async () => {
  const draw = (title) => drawSharePicture([title, "A. Example, ".repeat(10), "Conference, 2025", ...signature].join("\n"));
  const [, right] = await inkRange(await draw("Retrieval-Augmented-Generation-Based Question-Answering ".repeat(2)));
  assert.ok(right <= 80 + 712 + 3, `The text ends at ${right}.`);
  await assert.rejects(draw("Unbreakable".repeat(5)), /run into the portrait/);
});

test("the export draws one picture for each public page that names one", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "share-pictures-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), text);
  };
  const page = (file, { url, alt }) => write(`.next/server/app/${file}.html`,
    `<meta property="og:image" content="${ORIGIN}${url}"/><meta property="og:image:alt" content="${escapeHtml(alt)}"/>`);
  const quoted = paperPicture({ title: "\"R&D\" isn't <simple>" });
  page("publications/ordered-context", quoted);
  page("publications/its-older-address", quoted);
  page("blog/drift", articleSharePicture(cfg, post));
  page("blog/hidden", articleSharePicture(cfg, { ...post, href: "/blog/hidden" }));
  write(".next/server/app/index.html", `<meta property="og:image" content="${ORIGIN}/assets/profile.png"/>`);
  write("content/filesystem/protected-routes.json",
    JSON.stringify([{ id: "hidden", key: "path", path: "/blog/hidden", mode: "exact", auth: "password" }]));

  const script = fileURLToPath(new URL("../../scripts/build/export-static-shell-assets.mjs", import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [script], { cwd: root });
  assert.deepEqual(JSON.parse(stdout).sharePictures, { drawn: 2, problems: [] });
  const stored = (address) => path.join(root, ".open-next/assets", sharePictureAssetPath(address));
  for (const address of ["/share/blog/drift.jpg", "/share/publications/ordered-context.jpg"]) {
    const jpeg = Buffer.from(JSON.parse(fs.readFileSync(stored(address), "utf8")), "base64");
    assert.equal((await sharp(jpeg).metadata()).format, "jpeg", address);
  }
  assert.equal(fs.existsSync(stored("/share/blog/hidden.jpg")), false, "A protected page must not show its title.");
});

const ADDRESS = "/share/blog/drift.jpg";
// Bytes that would not survive being read as text.
const PICTURE = Buffer.from([0xff, 0xd8, 0x00, 0x22, 0x5c, 0x80, 0xff, 0xd9]);
const STORED = { [sharePictureAssetPath(ADDRESS)]: JSON.stringify(PICTURE.toString("base64")) };

test("the Worker answers with the picture of the active publication", async (t) => {
  const { publish, visit } = publishedSite(t);
  publish("with-picture", {}, undefined, STORED);
  const response = await visit(`${ADDRESS}?v=1a2b3c4d`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "image/jpeg");
  assert.match(response.headers.get("cache-control"), /^public, max-age=[1-9]/);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), PICTURE);

  const head = await visit(ADDRESS, { method: "HEAD" });
  assert.equal(head.headers.get("content-type"), "image/jpeg");
  assert.equal(await head.text(), "");
  const again = await visit(ADDRESS, { headers: { "if-none-match": response.headers.get("etag") } });
  assert.equal(again.status, 304);
});

test("the portrait stands in for a picture that is gone or was not drawn", async (t) => {
  const { visit } = publishedSite(t);
  const response = await visit(ADDRESS);
  assert.equal(response.status, 302);
  assert.equal(response.headers.get("location"), `${ORIGIN}/assets/profile.png`);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.ok(await reachedNext(await visit("/share/blog/drift.png")));
});

test("a picture is as unavailable as its publication, and signed-out visitors of staging get none", async (t) => {
  const { env, publish, visit } = publishedSite(t);
  publish("with-picture", {}, undefined, STORED);
  const cookie = await signInToStaging(env);
  const refused = await visit(ADDRESS);
  assert.equal(refused.status, 302);
  assert.equal(new URL(refused.headers.get("location")).pathname, "/api/auth/signin");
  assert.equal(await refused.text(), "");
  assert.equal((await visit(ADDRESS, { headers: { cookie } })).headers.get("content-type"), "image/jpeg");
  delete env.STAGING_GATE;
  env.SITE_WORKER_VERSION = { id: "another-worker" };
  assert.equal((await visit(ADDRESS)).status, 503);
});

test("without publications, the picture comes from the build", async (t) => {
  const { env, visit } = publishedSite(t);
  env.STATIC_SHELL_OVERLAY = "0";
  const { fetch } = env.ASSETS;
  env.ASSETS.fetch = async (request) => {
    const body = STORED[new URL(request.url).pathname];
    return body ? new Response(body) : fetch(request);
  };
  const response = await visit(ADDRESS);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), PICTURE);
  assert.equal((await visit("/share/blog/other.jpg")).status, 302);
});
