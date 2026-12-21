import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { createLocalContentStore } from "../../lib/server/content-store.ts";
import {
  AssetsValidationError,
  deleteAsset,
  listAssets,
  uploadAsset,
  validateAssetInput,
} from "../../lib/server/assets-store.ts";

const CLOUDFLARE_CONTEXT_SYMBOL = Symbol.for("__cloudflare-context__");

async function makeRoot() {
  return mkdtemp(path.join(tmpdir(), "assets-store-"));
}

async function withCloudflareContext(context, fn) {
  const globalObj = globalThis;
  const hadContext = Object.prototype.hasOwnProperty.call(
    globalObj,
    CLOUDFLARE_CONTEXT_SYMBOL,
  );
  const previousContext = globalObj[CLOUDFLARE_CONTEXT_SYMBOL];
  globalObj[CLOUDFLARE_CONTEXT_SYMBOL] = context;
  try {
    return await fn();
  } finally {
    if (hadContext) {
      globalObj[CLOUDFLARE_CONTEXT_SYMBOL] = previousContext;
    } else {
      delete globalObj[CLOUDFLARE_CONTEXT_SYMBOL];
    }
  }
}

function makeR2Bucket() {
  /** @type {Map<string, { key: string, size: number, uploaded: Date, customMetadata: Record<string, string>, httpMetadata: { contentType?: string, cacheControl?: string }, data: Uint8Array }>} */
  const objects = new Map();
  const bucket = {
    async head(key) {
      return objects.get(key) || null;
    },
    async put(key, value, options = {}) {
      const data = value instanceof Uint8Array ? value : new Uint8Array(value);
      const object = {
        key,
        size: data.byteLength,
        uploaded: new Date("2026-04-25T00:00:00.000Z"),
        customMetadata: options.customMetadata || {},
        httpMetadata: options.httpMetadata || {},
        data,
      };
      objects.set(key, object);
      return object;
    },
    async list(options = {}) {
      const prefix = options.prefix || "";
      // Like R2, a listing carries metadata only when it is asked for.
      const include = new Set(options.include || []);
      return {
        objects: Array.from(objects.values())
          .filter((object) => object.key.startsWith(prefix))
          .map((object) => ({
            ...object,
            customMetadata: include.has("customMetadata") ? object.customMetadata : undefined,
            httpMetadata: include.has("httpMetadata") ? object.httpMetadata : undefined,
          })),
        truncated: false,
      };
    },
    async delete(key) {
      objects.delete(key);
    },
  };
  return { bucket, objects };
}

function pdfBytes(size = 64) {
  const data = new Uint8Array(size);
  data.set(new TextEncoder().encode("%PDF-1.7\n"));
  return data;
}

test("assets-store: rejects disallowed content types", () => {
  assert.throws(
    () =>
      validateAssetInput({
        contentType: "text/html",
        data: new Uint8Array([1, 2, 3]),
      }),
    AssetsValidationError,
  );
});

test("assets-store: accepts a PDF up to 20 MB, and the image limit stays 5 MB", () => {
  const limit = 20 * 1024 * 1024;
  validateAssetInput({ contentType: "application/pdf", data: pdfBytes(limit) });
  assert.throws(
    () => validateAssetInput({ contentType: "application/pdf", data: pdfBytes(limit + 1) }),
    { name: "AssetsValidationError", message: /larger than 20 MB/ },
  );
  assert.throws(
    () => validateAssetInput({ contentType: "image/png", data: pdfBytes(5 * 1024 * 1024 + 1) }),
    { name: "AssetsValidationError", message: /5242880 byte limit/ },
  );
});

test("assets-store: rejects a renamed file that is not a PDF", () => {
  const encoder = new TextEncoder();
  for (const contents of [
    "<!doctype html><script>alert(1)</script>",
    "PK\u0003\u0004 a Word document",
    "%PDF",
    " %PDF-1.7",
  ]) {
    assert.throws(
      () => validateAssetInput({ contentType: "application/pdf", data: encoder.encode(contents) }),
      { name: "AssetsValidationError", message: /not a PDF/ },
      contents,
    );
  }
});

test("assets-store: rejects empty payloads", () => {
  assert.throws(
    () =>
      validateAssetInput({
        contentType: "image/png",
        data: new Uint8Array(0),
      }),
    AssetsValidationError,
  );
});

test("assets-store: rejects payloads over 5 MB", () => {
  const big = new Uint8Array(5 * 1024 * 1024 + 1);
  assert.throws(
    () => validateAssetInput({ contentType: "image/png", data: big }),
    AssetsValidationError,
  );
});

test("assets-store: uploads and returns deterministic URL under /uploads/yyyy/mm/", async () => {
  const root = await makeRoot();
  try {
    const store = createLocalContentStore({ rootDir: root });
    // Tiny PNG header — the store doesn't validate image bytes beyond length.
    const bytes = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
    ]);
    const result = await uploadAsset({
      filename: "hello.png",
      contentType: "image/png",
      data: bytes,
      store,
    });
    assert.match(result.url, /^\/uploads\/\d{4}\/\d{2}\/[a-f0-9]{16}\.png$/);
    assert.equal(result.size, bytes.byteLength);
    assert.equal(result.contentType, "image/png");
    assert.match(result.sha, /^[a-f0-9]{40}$/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("assets-store: second upload of the same bytes is idempotent (same URL)", async () => {
  const root = await makeRoot();
  try {
    const store = createLocalContentStore({ rootDir: root });
    const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const first = await uploadAsset({
      filename: "a.webp",
      contentType: "image/webp",
      data: bytes,
      store,
    });
    const again = await uploadAsset({
      filename: "b.webp", // different source filename, same bytes
      contentType: "image/webp",
      data: bytes,
      store,
    });
    assert.equal(first.url, again.url);
    assert.equal(first.key, again.key);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("assets-store: lists uploaded assets and deletes with matching version", async () => {
  const root = await makeRoot();
  try {
    const store = createLocalContentStore({ rootDir: root });
    const bytes = new Uint8Array([1, 2, 3, 4, 5, 6]);
    const uploaded = await uploadAsset({
      filename: "asset.png",
      contentType: "image/png",
      data: bytes,
      store,
    });
    const assets = await listAssets({ store });
    assert.equal(assets.length, 1);
    assert.equal(assets[0].key, uploaded.key);
    assert.equal(assets[0].url, uploaded.url);
    assert.equal(assets[0].contentType, "image/png");
    await deleteAsset(uploaded.key, uploaded.sha, store);
    assert.deepEqual(await listAssets({ store }), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("assets-store: rejects delete outside uploads prefix", async () => {
  const root = await makeRoot();
  try {
    const store = createLocalContentStore({ rootDir: root });
    await assert.rejects(
      () => deleteAsset("content/home.json", "sha", store),
      AssetsValidationError,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("assets-store: uploads to R2 bucket and returns CDN URL", async () => {
  const { bucket, objects } = makeR2Bucket();
  const bytes = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const result = await uploadAsset({
    filename: "avatar.png",
    contentType: "image/png",
    data: bytes,
    bucket,
    publicBaseUrl: "https://cdn.jinkunchen.com",
  });

  assert.match(
    result.key,
    /^uploads\/\d{4}\/\d{2}\/[a-f0-9]{64}\.png$/,
  );
  assert.equal(result.url, `https://cdn.jinkunchen.com/${result.key}`);
  assert.equal(result.size, bytes.byteLength);
  assert.equal(result.contentType, "image/png");
  assert.match(result.sha, /^[a-f0-9]{64}$/);
  assert.equal(objects.get(result.key)?.httpMetadata.cacheControl, "public, max-age=31536000, immutable");
});

test("assets-store: a PDF in R2 keeps its type, name and size", async () => {
  const { bucket, objects } = makeR2Bucket();
  const uploaded = await uploadAsset({
    filename: "CV 2026 – 简历.pdf",
    contentType: "application/pdf",
    data: pdfBytes(),
    bucket,
    publicBaseUrl: "https://cdn.example.com",
  });
  assert.match(uploaded.url, /^https:\/\/cdn\.example\.com\/uploads\/\d{4}\/\d{2}\/[a-f0-9]{64}\.pdf$/);

  const { httpMetadata } = objects.get(uploaded.key);
  assert.equal(httpMetadata.contentType, "application/pdf");
  assert.equal(
    httpMetadata.contentDisposition,
    `inline; filename="CV 2026 _ __.pdf"; filename*=UTF-8''CV%202026%20%E2%80%93%20%E7%AE%80%E5%8E%86.pdf`,
  );

  const [listed] = await listAssets({ bucket });
  assert.equal(listed.filename, "CV 2026 – 简历.pdf");
  assert.equal(listed.contentType, "application/pdf");
  assert.equal(listed.size, 64);
});

test("assets-store: lists a PDF from the content store with its type", async () => {
  const root = await makeRoot();
  try {
    const store = createLocalContentStore({ rootDir: root });
    const uploaded = await uploadAsset({
      filename: "cv.pdf",
      contentType: "application/pdf",
      data: pdfBytes(),
      store,
    });
    assert.match(uploaded.url, /^\/uploads\/\d{4}\/\d{2}\/[a-f0-9]{16}\.pdf$/);
    const [listed] = await listAssets({ store });
    assert.equal(listed.contentType, "application/pdf");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("assets-store: uses bound Cloudflare R2 bucket by default", async () => {
  const { bucket } = makeR2Bucket();
  const previousBackend = process.env.SITE_ADMIN_ASSET_BACKEND;
  const previousBaseUrl = process.env.MEDIA_PUBLIC_BASE_URL;
  delete process.env.SITE_ADMIN_ASSET_BACKEND;
  process.env.MEDIA_PUBLIC_BASE_URL = "https://cdn.jinkunchen.com";

  try {
    await withCloudflareContext(
      { env: { SITE_ASSETS: bucket }, cf: undefined, ctx: {} },
      async () => {
        const uploaded = await uploadAsset({
          filename: "bound.png",
          contentType: "image/png",
          data: new Uint8Array([4, 3, 2, 1]),
        });
        assert.match(
          uploaded.url,
          /^https:\/\/cdn\.jinkunchen\.com\/uploads\/\d{4}\/\d{2}\/[a-f0-9]{64}\.png$/,
        );
      },
    );
  } finally {
    if (previousBackend === undefined) {
      delete process.env.SITE_ADMIN_ASSET_BACKEND;
    } else {
      process.env.SITE_ADMIN_ASSET_BACKEND = previousBackend;
    }
    if (previousBaseUrl === undefined) {
      delete process.env.MEDIA_PUBLIC_BASE_URL;
    } else {
      process.env.MEDIA_PUBLIC_BASE_URL = previousBaseUrl;
    }
  }
});

test("assets-store: R2 upload is idempotent by content hash", async () => {
  const { bucket } = makeR2Bucket();
  const bytes = new Uint8Array([9, 8, 7, 6]);
  const first = await uploadAsset({
    filename: "first.webp",
    contentType: "image/webp",
    data: bytes,
    bucket,
  });
  const second = await uploadAsset({
    filename: "second.webp",
    contentType: "image/webp",
    data: bytes,
    bucket,
  });

  assert.equal(first.key, second.key);
  assert.equal(first.url, second.url);
  assert.equal(first.sha, second.sha);
});

test("assets-store: lists and deletes R2 assets with matching version", async () => {
  const { bucket } = makeR2Bucket();
  const uploaded = await uploadAsset({
    filename: "asset.avif",
    contentType: "image/avif",
    data: new Uint8Array([1, 3, 5, 7]),
    bucket,
    publicBaseUrl: "https://cdn.example.com/",
  });
  const assets = await listAssets({ bucket, publicBaseUrl: "https://cdn.example.com/" });

  assert.equal(assets.length, 1);
  assert.equal(assets[0].key, uploaded.key);
  assert.equal(assets[0].url, `https://cdn.example.com/${uploaded.key}`);
  assert.equal(assets[0].contentType, "image/avif");

  await assert.rejects(
    () => deleteAsset(uploaded.key, "wrong-version", { bucket }),
    AssetsValidationError,
  );
  await deleteAsset(uploaded.key, uploaded.sha, { bucket });
  assert.deepEqual(await listAssets({ bucket }), []);
});
