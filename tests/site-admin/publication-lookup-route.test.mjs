import assert from "node:assert/strict";
import fs from "node:fs";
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
const route = await import("../../app/api/site-admin/publication-lookup/route.ts");

const ANSWER = fs.readFileSync(new URL("../fixtures/publication-lookup/crossref-acl.json", import.meta.url), "utf8");
const DOI = "10.18653/v1/2026.findings-acl.2055";

function setup(t, answer = () => new Response(ANSWER)) {
  const env = {
    SITE_ADMIN_AUTH_MODE: "legacy",
    SITE_ADMIN_EMAILS: "lookup-fixture@example.test",
    SITE_ADMIN_APP_TOKEN_SECRET: "local-fixture-secret-only",
  };
  for (const [key, value] of Object.entries(env)) {
    const original = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (original === undefined) delete process.env[key];
      else process.env[key] = original;
    });
  }
  const outgoing = t.mock.method(globalThis, "fetch", async () => answer());
  const { token } = issueSiteAdminAppToken(env.SITE_ADMIN_EMAILS, { environment: "staging" });
  const lookUp = async (body, { ip = "192.0.2.1", authorized = true } = {}) => {
    const response = await route.POST(new NextRequest("https://staging.example.test/api/site-admin/publication-lookup", {
      method: "POST",
      body: JSON.stringify(body),
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": ip,
        ...(authorized ? { authorization: `Bearer ${token}` } : {}),
      },
    }));
    return { status: response.status, ...(await response.json()) };
  };
  return { lookUp, requests: () => outgoing.mock.calls.map((call) => call.arguments[0]) };
}

test("a signed-in owner gets the paper behind an identifier", async (t) => {
  const { lookUp, requests } = setup(t);
  const { status, data } = await lookUp({ id: DOI });
  assert.equal(status, 200);
  assert.equal(data.paper.year, "2026");
  assert.deepEqual(requests(), [`https://api.crossref.org/works/${encodeURIComponent(DOI)}`]);
});

test("nothing is requested without a sign-in", async (t) => {
  const { lookUp, requests } = setup(t);
  assert.equal((await lookUp({ id: DOI }, { authorized: false })).status, 401);
  assert.deepEqual(requests(), []);
});

test("only a bare DOI or arXiv ID is accepted, never an address", async (t) => {
  const { lookUp, requests } = setup(t);
  for (const id of [
    undefined,
    42,
    "",
    "https://example.test/paper.json",
    `https://doi.org/${DOI}`,
    `${DOI}?mailto=someone`,
    "../../members/78",
    "2602.02863&max_results=2000",
    "10.48550/arXiv.2602.02863",
  ]) {
    const { status, error } = await lookUp({ id }, { ip: "192.0.2.2" });
    assert.equal(status, 400, String(id));
    assert.match(error, /^This is not a complete DOI or arXiv ID\./);
  }
  assert.deepEqual(requests(), []);
});

test("a failed lookup passes on its status and a message for the form", async (t) => {
  const { lookUp } = setup(t, () => new Response("Resource not found.", { status: 404 }));
  const { status, code, error } = await lookUp({ id: "10.1145/3442188.9999999" }, { ip: "192.0.2.3" });
  assert.deepEqual([status, code], [404, "PUBLICATION_NOT_FOUND"]);
  assert.match(error, /no paper with this DOI/);
});

test("lookups are limited to 20 a minute", async (t) => {
  const { lookUp, requests } = setup(t);
  const statuses = [];
  for (let count = 0; count < 21; count += 1) statuses.push((await lookUp({ id: DOI }, { ip: "192.0.2.4" })).status);
  assert.deepEqual([...new Set(statuses.slice(0, 20)), statuses[20]], [200, 429]);
  assert.equal(requests().length, 20);
});
