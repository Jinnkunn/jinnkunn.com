// The dates a publication stores for its pages (lib/shared/publication-sitemap.ts).

import assert from "node:assert/strict";
import test from "node:test";

import { publicationPageDates, readPublicationPageDates } from "../../lib/shared/publication-sitemap.ts";

const SHA = "a".repeat(64);
const OTHER = "b".repeat(64);
const WHEN = "2026-11-05T12:00:00.000Z";
const row = (routePath, lastmod, more = {}) => ({ routePath, kind: "page", draft: false, protected: false, lastmod, ...more });

test("publication page dates: only public pages with a date on record have one", () => {
  assert.deepEqual(publicationPageDates({ sha: SHA }, [
    row("/bio", WHEN),
    // A date in another form is stored in the one form.
    row("/blog/post", "2026-10-01"),
    row("/imported", null),
    row("/empty", ""),
    row("/nonsense", "last week"),
    // The time 0 is how a publisher marks a file that no save accounts for.
    row("/undated", "1970-01-01T00:00:00.000Z"),
    row("/unfinished", WHEN, { draft: true }),
    row("/private", WHEN, { protected: true }),
    // Where two rows share an address, the first public one is the page that is listed.
    row("/bio", "2026-12-01T00:00:00.000Z"),
    row("/twice", null),
    row("/twice", WHEN),
    row("/shared", WHEN, { draft: true }),
    row("/shared", "2026-10-02T00:00:00.000Z"),
    row("no-slash", WHEN),
    null,
    "a string",
  ]), {
    version: 1,
    snapshotSha: SHA,
    lastmod: { "/bio": WHEN, "/blog/post": "2026-10-01T00:00:00.000Z", "/shared": "2026-10-02T00:00:00.000Z" },
  });
  assert.throws(() => publicationPageDates({ sha: "short" }, []), /Invalid published page dates/);
  assert.throws(() => publicationPageDates({ sha: SHA }, { "/bio": WHEN }), /Invalid published page dates/);
});

test("publication page dates: read only for the publication they were stored with", () => {
  const stored = publicationPageDates({ sha: SHA }, [row("/bio", WHEN)]);
  assert.deepEqual([...readPublicationPageDates(stored, SHA)], [["/bio", Date.parse(WHEN)]]);
  // Stored by a round trip through the database.
  assert.deepEqual([...readPublicationPageDates(JSON.parse(JSON.stringify(stored)), SHA)], [["/bio", Date.parse(WHEN)]]);

  // No dates of its own: an older publisher, other content, or another format.
  for (const value of [null, undefined, "text", [], {}, { ...stored, version: 2 }, { ...stored, lastmod: [WHEN] }, { ...stored, lastmod: null }]) {
    assert.equal(readPublicationPageDates(value, SHA), null);
  }
  assert.equal(readPublicationPageDates(stored, OTHER), null);

  // A date that cannot be read is no date, and the others still count.
  const mixed = { version: 1, snapshotSha: SHA, lastmod: { "/bio": WHEN, "/odd": 5, "/nonsense": "last week", "/zero": "1970-01-01T00:00:00.000Z" } };
  assert.deepEqual([...readPublicationPageDates(mixed, SHA)], [["/bio", Date.parse(WHEN)]]);
});
