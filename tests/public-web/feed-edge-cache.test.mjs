import test from "node:test";
import assert from "node:assert/strict";

import {
  EDGE_CACHED_FEED_PATHS,
  edgeFeedCacheKey,
  isEdgeCacheableFeedResponse,
  isEdgeCachedFeedRequest,
} from "../../cloudflare/worker-entry-guards.mjs";

const SHA = "a".repeat(64);
const VERSION = "321bde28-1137-4abc-9c0a-6a6e323752ad";

function feedResponse(headers = {}, status = 200) {
  return new Response("<rss/>", {
    status,
    headers: {
      "content-type": "application/xml; charset=utf-8",
      "cache-control": "public, max-age=3600, stale-while-revalidate=86400",
      vary: "rsc, next-router-state-tree, next-router-prefetch",
      ...headers,
    },
  });
}

test("feed edge cache: only GET requests for the listed feed paths qualify", () => {
  for (const path of EDGE_CACHED_FEED_PATHS) {
    assert.equal(isEdgeCachedFeedRequest(new Request(`https://jinkunchen.com${path}`)), true, path);
  }
  assert.equal(isEdgeCachedFeedRequest(new Request("https://jinkunchen.com/rss.xml", { method: "HEAD" })), false);
  assert.equal(isEdgeCachedFeedRequest(new Request("https://jinkunchen.com/rss.xml", { method: "POST" })), false);
  assert.equal(isEdgeCachedFeedRequest(new Request("https://jinkunchen.com/rss.xml", { headers: { rsc: "1" } })), false);
  for (const path of ["/", "/blog", "/api/search", "/site-admin", "/rss.xml/extra", "/blog/atom.xml"]) {
    assert.equal(isEdgeCachedFeedRequest(new Request(`https://jinkunchen.com${path}`)), false, path);
  }
});

test("feed edge cache: key pins the Worker version and publication and drops the query", () => {
  const key = edgeFeedCacheKey(new Request("https://jinkunchen.com/rss.xml?bust=123"), {
    workerVersion: VERSION,
    publicationSha: SHA,
  });
  assert.equal(key, `https://jinkunchen.com/__edge-cache/feed/${VERSION}/${SHA}/rss.xml`);

  const other = edgeFeedCacheKey(new Request("https://jinkunchen.com/rss.xml"), {
    workerVersion: VERSION,
    publicationSha: "b".repeat(64),
  });
  assert.notEqual(other, key, "a new publication must use a new cache entry");
});

test("feed edge cache: no key without a valid version and publication", () => {
  const request = new Request("https://jinkunchen.com/sitemap.xml");
  assert.equal(edgeFeedCacheKey(request, { workerVersion: "", publicationSha: SHA }), null);
  assert.equal(edgeFeedCacheKey(request, { workerVersion: VERSION, publicationSha: "" }), null);
  assert.equal(edgeFeedCacheKey(request, { workerVersion: VERSION, publicationSha: "not-a-sha" }), null);
  assert.equal(edgeFeedCacheKey(request, { workerVersion: "../etc", publicationSha: SHA }), null);
  assert.equal(edgeFeedCacheKey(new Request("https://jinkunchen.com/blog"), { workerVersion: VERSION, publicationSha: SHA }), null);
});

test("feed edge cache: only plain public 200 responses with a max-age are stored", () => {
  assert.equal(isEdgeCacheableFeedResponse(feedResponse()), true);
  assert.equal(isEdgeCacheableFeedResponse(feedResponse({}, 404)), false);
  assert.equal(isEdgeCacheableFeedResponse(feedResponse({}, 500)), false);
  assert.equal(isEdgeCacheableFeedResponse(feedResponse({ "set-cookie": "a=b" })), false);
  assert.equal(isEdgeCacheableFeedResponse(feedResponse({ vary: "*" })), false);
  assert.equal(isEdgeCacheableFeedResponse(feedResponse({ "cache-control": "private, max-age=3600" })), false);
  assert.equal(isEdgeCacheableFeedResponse(feedResponse({ "cache-control": "public, no-store" })), false);
  assert.equal(isEdgeCacheableFeedResponse(feedResponse({ "cache-control": "public, max-age=0" })), false);
  assert.equal(isEdgeCacheableFeedResponse(feedResponse({ "cache-control": "" })), false);
  assert.equal(isEdgeCacheableFeedResponse(null), false);
});

test("feed edge cache: an RSS response must match the publication in the cache key", () => {
  assert.equal(isEdgeCacheableFeedResponse(feedResponse(), SHA), false);
  assert.equal(isEdgeCacheableFeedResponse(feedResponse({ "x-publication-snapshot": "b".repeat(64) }), SHA), false);
  assert.equal(isEdgeCacheableFeedResponse(feedResponse({ "x-publication-snapshot": SHA }), SHA), true);
});
