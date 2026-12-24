import assert from "node:assert/strict";
import test from "node:test";

import { findCollectionEntries } from "../../app/site-admin/site-admin-collection-search.ts";
import { parseCollectionDraft, serializeCollectionDraft } from "../../app/site-admin/site-admin-collection-draft.ts";

const source = (name, items) => serializeCollectionDraft({ name, value: { frontmatter: `---\ntitle: ${name}\n---`, items } });

const news = source("news", [
  { id: "news-one", type: "entry", date: "2026-08-01", body: "A paper on **reasoning** was accepted." },
  { id: "news-two", type: "entry", date: "2025-02-03", body: "Joined a new lab." },
]);
const teaching = source("teaching", [
  { id: "teaching-one", term: "2026/27 Fall", period: "Sep 2026 – Dec 2026", role: "Instructor", courseCode: "CSCI 0000", courseName: "Systems" },
]);
const works = source("works", [
  { id: "works-one", category: "recent", role: "Researcher", affiliation: "Example Lab", location: "Halifax", period: "Nov 2025 – Now", body: "" },
]);
const publications = source("publications", [
  { id: "publication-one", title: "Drift in Long Chains", year: "2026", url: "", labels: [], abstract: "We guard verification.", authorsRich: [{ name: "A. Lovelace", isSelf: true }, { name: "C. Babbage", isSelf: false }] },
  { id: "publication-two", title: "Another paper", year: "2025", url: "", labels: ["Oral"], authors: ["M. Somerville"] },
]);

test("an entry is found by any of its fields and named as in its own list", () => {
  assert.deepEqual(findCollectionEntries("news", news, "reasoning"),
    [{ id: "news-one", title: "A paper on reasoning was accepted.", detail: "2026-08-01" }]);
  assert.deepEqual(findCollectionEntries("teaching", teaching, "systems"),
    [{ id: "teaching-one", title: "CSCI 0000", detail: "2026/27 Fall", description: "Systems · Instructor" }]);
  assert.deepEqual(findCollectionEntries("works", works, "halifax"),
    [{ id: "works-one", title: "Researcher", detail: "Nov 2025 – Now", description: "Example Lab · Halifax" }]);
  // The abstract and the authors count too.
  for (const search of ["drift", "verification", "babbage"]) {
    assert.deepEqual(findCollectionEntries("publications", publications, search),
      [{ id: "publication-one", title: "Drift in Long Chains", detail: "2026", description: "A. Lovelace, C. Babbage" }]);
  }
  assert.deepEqual(findCollectionEntries("publications", publications, "oral").map((entry) => entry.id), ["publication-two"]);
  assert.deepEqual(findCollectionEntries("publications", publications, "nothing like it"), []);
});

test("the id of a result opens the same entry in the editor", () => {
  const [found] = findCollectionEntries("publications", publications, "another");
  const opened = parseCollectionDraft("publications", publications).value.items.find((item) => item.id === found.id);
  assert.equal(opened.title, "Another paper");
});

test("a collection that cannot be read has no results", () => {
  assert.deepEqual(findCollectionEntries("publications", "<PublicationsEntry data='{broken' />", "broken"), []);
  assert.deepEqual(findCollectionEntries("news", "", "anything"), []);
});
