import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  collectReferencedNextStaticFiles,
  decodeNextStaticAssetPath,
  extractNextBuildIdFromHtml,
  extractNextStaticRefs,
} from "../../scripts/content/publish-content.mjs";

test("content publish keeps route-group chunks in the static asset set", () => {
  assert.deepEqual(
    extractNextStaticRefs(
      '<script src="/_next/static/chunks/app/(classic)/layout-f527bdab78160e01.js"></script>',
    ),
    ["/_next/static/chunks/app/(classic)/layout-f527bdab78160e01.js"],
  );
});

test("content publish resolves encoded dynamic route chunks on disk", () => {
  assert.equal(
    decodeNextStaticAssetPath(
      "/_next/static/chunks/app/(classic)/blog/%5Bslug%5D/page-123.js",
    ),
    "static/chunks/app/(classic)/blog/[slug]/page-123.js",
  );
});

test("content publish rejects malformed encoded static asset paths", () => {
  assert.throws(
    () => decodeNextStaticAssetPath("/_next/static/chunks/%E0%A4%A.js"),
    /invalid encoded asset/,
  );
});

test("content publish includes the scripts that pages load on demand", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "publish-content-scripts-"));
  const chunks = path.join(root, ".next/static/chunks");
  const page = path.join(root, "index.html");
  const collect = () =>
    collectReferencedNextStaticFiles({ files: [{ abs: page, assetPath: "/__static/index.html" }], root })
      .map((file) => file.assetPath.replace("/_next/static/chunks/", ""));
  try {
    fs.mkdirSync(chunks, { recursive: true });
    fs.writeFileSync(page, '<script src="/_next/static/chunks/page.js"></script>');
    fs.writeFileSync(path.join(root, ".next/react-loadable-manifest.json"), JSON.stringify({
      "page.tsx -> code": { id: 1100, files: ["static/chunks/11.a.js"] },
      "code.ts -> language": { id: 2200, files: ["static/chunks/22.b.js", "static/chunks/23.c.js"] },
      "admin.tsx -> editor": { id: 3300, files: ["static/chunks/33.d.js"] },
    }));
    for (const [name, source] of Object.entries({
      "page.js": "n.e(11).then(n.bind(n,1100))",
      "11.a.js": "Promise.all([n.e(22),n.e(23)]).then(n.t.bind(n,2200,23))",
      "22.b.js": "",
      "23.c.js": "",
      "33.d.js": "",
    })) fs.writeFileSync(path.join(chunks, name), source);
    assert.deepEqual(collect(), ["11.a.js", "22.b.js", "23.c.js", "page.js"]);

    fs.rmSync(path.join(chunks, "23.c.js"));
    assert.throws(collect, /missing local asset: .*23\.c\.js/);

    fs.writeFileSync(path.join(chunks, "page.js"), "n.e(44).then(n.bind(n,4400))");
    assert.throws(collect, /every script that .*page\.js loads on demand/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("content publish reads a Pages Router build id from static manifests", () => {
  assert.equal(
    extractNextBuildIdFromHtml(
      '<script src="/_next/static/pages-router-123/_buildManifest.js"></script>',
    ),
    "pages-router-123",
  );
});

test("content publish reads an App Router build id from the RSC bootstrap", () => {
  assert.equal(
    extractNextBuildIdFromHtml(
      '<script>self.__next_f.push([1,"0:{\\\"P\\\":null,\\\"b\\\":\\\"app-router-456\\\"}"])</script>',
    ),
    "app-router-456",
  );
});

test("content publish tolerates an unescaped Next bootstrap payload", () => {
  assert.equal(
    extractNextBuildIdFromHtml('<script type="application/json">{"b":"plain-789"}</script>'),
    "plain-789",
  );
});

test("content publish does not invent a build id", () => {
  assert.equal(extractNextBuildIdFromHtml("<main>No Next bootstrap</main>"), "");
});
