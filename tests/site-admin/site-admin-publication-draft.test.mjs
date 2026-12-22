import assert from "node:assert/strict";
import test from "node:test";

import {
  applyLookup,
  findDuplicatePublication,
  newPublication,
} from "../../app/site-admin/site-admin-publication-draft.ts";
import { PUBLICATION_ENTRY_FIELDS } from "../../app/site-admin/site-admin-structured-collection-schema.ts";
import { publicationCitation } from "../../lib/shared/publication-citation.ts";
import { parsePaperId } from "../../lib/shared/publication-lookup.ts";

const field = (key) => PUBLICATION_ENTRY_FIELDS.find((item) => item.key === key);
const read = ({ draft }, ...keys) => keys.map((key) => field(key).read(draft));
const type = (form, key, value) => ({ ...form, draft: field(key).write(form.draft, value) });

const conference = {
  source: "Crossref",
  title: "Notes on the Engine",
  authors: ["A. Lovelace", "C. Babbage"],
  year: "2026",
  venue: "Proceedings of the 5th Engine Conference, pp. 1–9",
  venueType: "Conference",
  url: "https://proceedings.example.test/7",
  doiUrl: "https://doi.org/10.5555/ENGINE.7",
  arxivUrl: "",
  abstract: "",
};
const preprint = {
  ...conference,
  source: "arXiv",
  title: "Notes on the engine",
  year: "2025",
  venue: "arXiv preprint",
  venueType: "Preprint",
  url: "",
  doiUrl: "",
  arxivUrl: "https://arxiv.org/abs/2512.00007",
  abstract: "The engine weaves patterns.\n\nIt does not think.",
};
const listed = (entry) => ({ id: entry.title, year: "2024", url: "", labels: [], ...entry });
const items = [
  listed({ title: "An older paper", authorsRich: [{ name: "A. Lovelace", isSelf: true }, { name: "M. Somerville", isSelf: false }] }),
];

test("a lookup fills the form and highlights the owner", () => {
  const form = applyLookup(newPublication({ defaultYear: "2024" }), conference, items);
  assert.deepEqual(
    read(form, "title", "year", "authors", "selfAuthor", "venue", "venueType", "url", "doiUrl", "arxivUrl"),
    ["Notes on the Engine", "2026", "A. Lovelace, C. Babbage", "A. Lovelace",
      "Proceedings of the 5th Engine Conference, pp. 1–9", "Conference",
      "https://proceedings.example.test/7", "https://doi.org/10.5555/ENGINE.7", ""],
  );
  assert.deepEqual(form.kept, []);
});

test("nobody is highlighted when the list does not say who the owner is", () => {
  assert.deepEqual(read(applyLookup(newPublication({}), conference, []), "selfAuthor"), [""]);
  const twice = { ...conference, authors: ["A. Lovelace", "A. Lovelace"] };
  assert.deepEqual(read(applyLookup(newPublication({}), twice, items), "selfAuthor"), [""]);
});

test("what the owner entered stays, and the lookup's value is mentioned", () => {
  let form = type(newPublication({}), "title", "My title");
  form = type(form, "venue", "Engine Conference (oral)");
  form = type(form, "highlights", "Best paper");
  form = applyLookup(form, conference, items);
  // The form itself wrote "Venue" as the type, so that gives way.
  assert.deepEqual(read(form, "title", "venue", "venueType", "highlights", "authors"),
    ["My title", "Engine Conference (oral)", "Conference", "Best paper", "A. Lovelace, C. Babbage"]);
  assert.deepEqual(form.kept, [
    { label: "Title", found: "Notes on the Engine" },
    { label: "Venue", found: "Proceedings of the 5th Engine Conference, pp. 1–9" },
  ]);

  // Corrections to what a lookup filled in survive the next lookup too.
  form = applyLookup(newPublication({}), conference, items);
  form = applyLookup(type(form, "authors", "A. Lovelace"), conference, items);
  assert.deepEqual(read(form, "authors", "selfAuthor"), ["A. Lovelace", "A. Lovelace"]);
  assert.deepEqual(form.kept, [{ label: "Authors", found: "A. Lovelace, C. Babbage" }]);

  // A whole abstract is too long to mention.
  form = applyLookup(type(newPublication({}), "abstract", "My summary."), { ...preprint, abstract: "word ".repeat(300) }, items);
  assert.deepEqual(read(form, "abstract"), ["My summary."]);
  assert.deepEqual(form.kept, [{ label: "Abstract", found: `${"word ".repeat(24).trim()}…` }]);
});

test("looking up another paper replaces what the last lookup filled in", () => {
  const other = { ...conference, title: "Another paper", authors: ["M. Somerville"], url: "", doiUrl: "https://doi.org/10.5555/8" };
  const form = applyLookup(applyLookup(newPublication({}), conference, items), other, items);
  assert.deepEqual(read(form, "title", "authors", "selfAuthor", "url", "doiUrl"),
    ["Another paper", "M. Somerville", "", "", "https://doi.org/10.5555/8"]);
  assert.deepEqual(form.kept, []);
});

test("the DOI and the arXiv ID of one paper add up, in either order", () => {
  for (const [first, second] of [[conference, preprint], [preprint, conference]]) {
    const form = applyLookup(applyLookup(newPublication({}), first, items), second, items);
    assert.deepEqual(read(form, "year", "venueType", "doiUrl", "arxivUrl", "abstract"),
      ["2026", "Conference", "https://doi.org/10.5555/ENGINE.7", "https://arxiv.org/abs/2512.00007", preprint.abstract]);
    assert.equal(form.paper.source, "arXiv and Crossref");
  }
});

test("an old paper joins the group for its year, and its citation keeps the year", () => {
  const grouped = [listed({ title: "Before", year: "2023 and Before" }), ...items];
  const old = { ...conference, year: "2021" };
  const form = applyLookup(newPublication({}), old, grouped);
  assert.deepEqual(read(form, "year", "venue"),
    ["2023 and Before", "Proceedings of the 5th Engine Conference, pp. 1–9, 2021"]);
  const { year, venue } = publicationCitation(form.draft);
  assert.deepEqual([year, venue.name, venue.pages], ["2021", "Proceedings of the 5th Engine Conference", "1--9"]);

  assert.deepEqual(read(applyLookup(newPublication({}), { ...old, venue: "" }, grouped), "venue"), [""]);
  assert.deepEqual(read(applyLookup(newPublication({}), old, items), "year"), ["2021"]);
  // Adding to a group is a choice of year.
  const chosen = applyLookup(newPublication({ chosenYear: "2024" }), old, grouped);
  assert.deepEqual([read(chosen, "year"), chosen.kept], [["2024"], [{ label: "Year", found: "2023 and Before" }]]);
});

test("a paper that is already listed is recognised by DOI, arXiv ID or title", () => {
  const byDoi = listed({ title: "Listed with a DOI", doiUrl: "https://doi.org/10.5555/engine.7" });
  const byArxiv = listed({ title: "Listed with arXiv", arxivUrl: "https://www.arxiv.org/abs/2512.00007v2" });
  const byTitle = listed({ title: "Notes on “the Engine”" });
  const empty = newPublication({}).draft;
  const { draft } = applyLookup(newPublication({}), conference, []);

  assert.equal(findDuplicatePublication(draft, null, [byTitle, byDoi]), byDoi);
  assert.equal(findDuplicatePublication(draft, null, [byTitle, byArxiv]), byTitle);
  // The pasted identifier is enough, even if the service cannot be reached.
  assert.equal(findDuplicatePublication(empty, parsePaperId("arXiv:2512.00007"), [byDoi, byArxiv]), byArxiv);
  assert.equal(findDuplicatePublication(empty, parsePaperId("10.5555/ENGINE.7"), [byArxiv, byDoi]), byDoi);
  assert.equal(findDuplicatePublication(draft, null, items), undefined);
  assert.equal(findDuplicatePublication(empty, null, [byDoi, byArxiv, byTitle]), undefined);
});
