import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readPublicationsDocument, writePublicationsDocument, legacyPublicationsSource, publicationEntryProblems, publicationLinks } from "../../packages/content-core/src/publications.ts";
import { parsePublicationsEntries } from "../../lib/components/parse.ts";

test("Publications migration is reversible without changing order, links, or anchors", () => {
  const old = readFileSync(new URL("../../content/components/publications.mdx", import.meta.url), "utf8");
  const stored = writePublicationsDocument(old);
  const json = JSON.parse(stored);
  assert.equal(json.version, 1);
  assert.equal(json.kind, "publications");
  assert.ok(json.entries.length >= 8);
  assert.deepEqual(parsePublicationsEntries(stored), parsePublicationsEntries(old));
  assert.deepEqual(parsePublicationsEntries(stored).map(publicationLinks), parsePublicationsEntries(old).map(publicationLinks));
  assert.equal(writePublicationsDocument(legacyPublicationsSource(readPublicationsDocument(stored))), stored);
  assert.doesNotMatch(stored, /<PublicationsEntry/);
});

test("Publications keep an abstract with any characters, and check the links to slides, poster and video", () => {
  const paper = {
    title: "One", year: "2026", slidesUrl: "https://files.example.com/one.pdf",
    abstract: "It's <b>5</b> % & {x}: $a < b$, \"quoted\".\n\nSecond paragraph \\ `end`",
  };
  const source = legacyPublicationsSource({ kind: "publications", version: 1, frontmatter: "---\ntitle: Papers\n---", entries: [paper] });
  const [stored] = readPublicationsDocument(writePublicationsDocument(source)).entries;
  assert.equal(stored.abstract, paper.abstract);
  // The identity of an entry from before IDs were stored does not depend on its slides.
  const { title, year } = paper;
  const [previous] = readPublicationsDocument(legacyPublicationsSource({ kind: "publications", version: 1, frontmatter: "", entries: [{ title, year }] })).entries;
  assert.equal(stored.entryId, previous.entryId);

  assert.deepEqual(publicationEntryProblems({ ...paper, posterUrl: "poster.pdf", videoUrl: "" }).map(({ field }) => field), ["posterUrl"]);
  assert.throws(() => writePublicationsDocument(source.replace('"slidesUrl":"https://files.example.com/one.pdf"', '"slidesUrl":5')));
});

test("Publications migration rejects a future schema, duplicate IDs and unrecognized legacy text", () => {
  assert.throws(() => writePublicationsDocument('{"version":2,"kind":"publications"}'), /Unsupported/);
  const entries = [{ entryId: "same", title: "One", year: "2026" }, { entryId: "same", title: "Two", year: "2026" }];
  assert.throws(() => writePublicationsDocument(JSON.stringify({ version: 1, kind: "publications", frontmatter: "---\ntitle: Papers\n---", entries })), /unique entry IDs/);
  assert.throws(() => writePublicationsDocument("---\ntitle: Papers\n---\n\nDo not discard this paragraph."), /custom source/);
});
