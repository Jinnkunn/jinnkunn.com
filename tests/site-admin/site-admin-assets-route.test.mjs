import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import test from "node:test";

import { issueSiteAdminAppToken } from "../../lib/server/site-admin-app-token.ts";
import { registerServerModuleHooks } from "../helpers/server-module-hooks.mjs";

registerServerModuleHooks();
registerHooks({
  resolve(specifier, context, nextResolve) {
    return nextResolve(specifier === "next/server" ? "next/server.js" : specifier, context);
  },
  // Next imports JSON without the attribute that Node asks for.
  load(url, context, nextLoad) {
    const isJson = url.endsWith(".json");
    return nextLoad(url, isJson ? { ...context, importAttributes: { type: "json" } } : context);
  },
});
const { NextRequest } = await import("next/server");
const route = await import("../../app/api/site-admin/assets/route.ts");

const PDF = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n");
const PNG = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

function setup(t) {
  const env = {
    SITE_ADMIN_AUTH_MODE: "legacy",
    SITE_ADMIN_EMAILS: "assets-fixture@example.test",
    SITE_ADMIN_APP_TOKEN_SECRET: "local-fixture-secret-only",
    CLOUDFLARE_API_TOKEN: "isolated-fixture",
    CLOUDFLARE_ACCOUNT_ID: "isolated-fixture",
    SITE_ADMIN_AUDIT_D1_DATABASE_ID: "isolated-fixture",
  };
  for (const [key, value] of Object.entries(env)) {
    const original = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
  // The audit sink is stubbed; no test request may reach a remote database.
  t.mock.method(globalThis, "fetch", async () => Response.json({ success: true }));

  const stored = new Map();
  const bucket = {
    head: async (key) => stored.get(key) ?? null,
    put: async (key, data, options) => {
      const object = { key, data: new Uint8Array(data), size: data.byteLength, ...options };
      stored.set(key, object);
      return object;
    },
    list: async () => ({ objects: [...stored.values()], truncated: false }),
    delete: async (key) => void stored.delete(key),
  };
  const context = Symbol.for("__cloudflare-context__");
  const previous = globalThis[context];
  globalThis[context] = { env: { SITE_ASSETS: bucket } };
  t.after(() => {
    if (previous === undefined) delete globalThis[context];
    else globalThis[context] = previous;
  });

  const { token } = issueSiteAdminAppToken(env.SITE_ADMIN_EMAILS, { environment: "staging" });
  const upload = async (body, headers, authorized = true) => {
    const response = await route.POST(new NextRequest("https://staging.example.test/api/site-admin/assets", {
      method: "POST",
      body,
      headers: { ...(authorized ? { authorization: `Bearer ${token}` } : {}), ...headers },
      duplex: "half",
    }));
    return { status: response.status, ...(await response.json()) };
  };
  return { stored, upload };
}

test("a PDF is uploaded as the request body and keeps its name", async (t) => {
  const { stored, upload } = setup(t);
  const headers = {
    "content-type": "application/pdf",
    "x-asset-filename": encodeURIComponent("简历 2026.pdf"),
  };
  assert.equal((await upload(PDF, headers, false)).status, 401);
  assert.equal(stored.size, 0);

  const uploaded = await upload(PDF, headers);
  assert.equal(uploaded.status, 201);
  assert.equal(uploaded.data.contentType, "application/pdf");
  assert.equal(uploaded.data.size, PDF.byteLength);
  assert.match(uploaded.data.url, /\/uploads\/\d{4}\/\d{2}\/[a-f0-9]{64}\.pdf$/);
  const object = stored.get(uploaded.data.key);
  assert.deepEqual(object.data, PDF);
  assert.equal(object.customMetadata.filename, "简历 2026.pdf");
});

test("a PDF without a readable name is still stored", async (t) => {
  const { stored, upload } = setup(t);
  const uploaded = await upload(PDF, { "content-type": "application/pdf", "x-asset-filename": "100%.pdf" });
  assert.equal(uploaded.status, 201);
  assert.equal(stored.get(uploaded.data.key).customMetadata.filename, "");
});

test("a renamed, oversized or cut-off PDF is refused and nothing is stored", async (t) => {
  const { stored, upload } = setup(t);
  const type = { "content-type": "application/pdf" };

  const renamed = await upload("<!doctype html><title>Not a PDF</title>", type);
  assert.equal(renamed.status, 400);
  assert.match(renamed.error, /not a PDF/);

  const oversized = await upload(PDF, { ...type, "content-length": String(20 * 1024 * 1024 + 1) });
  assert.equal(oversized.status, 413);
  assert.match(oversized.error, /larger than 20 MB/);

  const cutOff = await upload(PDF, { ...type, "content-length": "4096" });
  assert.equal(cutOff.status, 400);
  assert.match(cutOff.error, /cut off/);

  assert.equal(stored.size, 0);
});

test("images keep the JSON upload and its limits", async (t) => {
  const { stored, upload } = setup(t);
  const image = (data) => upload(
    JSON.stringify({ filename: "a.png", contentType: "image/png", base64: Buffer.from(data).toString("base64") }),
    { "content-type": "application/json" },
  );
  const uploaded = await image(PNG);
  assert.equal(uploaded.status, 201);
  assert.deepEqual(stored.get(uploaded.data.key).data, PNG);

  assert.equal((await image(new Uint8Array(5 * 1024 * 1024 + 1))).status, 400);
  assert.equal((await image(new Uint8Array(7 * 1024 * 1024))).status, 413);
  assert.equal((await upload(PNG, { "content-type": "image/png" })).status, 400);
  assert.equal(stored.size, 1);
});
