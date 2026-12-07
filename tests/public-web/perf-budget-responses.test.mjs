import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";

import { trackPageBytes } from "../../scripts/qa/perf-budget.mjs";

function response({ status, type, body, encodedSize }) {
  return {
    url: () => "https://example.test/resource",
    status: () => status,
    request: () => ({
      method: () => "GET",
      resourceType: () => type,
      sizes: async () => ({ responseBodySize: encodedSize }),
    }),
    body: async () => {
      if (!body) throw new Error("Unable to read response body");
      return body;
    },
  };
}

test("the total performance budget includes downloaded HTTP error responses", async () => {
  const page = new EventEmitter();
  const read = trackPageBytes(page);
  const body = Buffer.from(Array.from({ length: 1024 }, (_, i) => i % 251));
  page.emit("response", response({ status: 200, type: "document", body }));
  page.emit("response", response({ status: 404, type: "fetch", body }));
  const { kb } = await read();
  assert.ok(kb.total > kb.document);
});

test("the performance budget uses transferred bytes when the response body is unavailable", async () => {
  const page = new EventEmitter();
  const read = trackPageBytes(page);
  page.emit("response", response({ status: 302, type: "image", encodedSize: 4096 }));
  page.emit("response", response({ status: 304, type: "image" }));
  const { kb } = await read();
  assert.equal(kb.image, 4);
  assert.equal(kb.total, 4);
});

test("the performance budget rejects an unmeasurable response", async () => {
  const page = new EventEmitter();
  const read = trackPageBytes(page);
  page.emit("response", response({ status: 200, type: "stylesheet" }));
  await assert.rejects(read(), /Unable to measure the response for https:\/\/example\.test\/resource/);
});
