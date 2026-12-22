import assert from "node:assert/strict";
import test from "node:test";

import { keepPaperSlugs, paperPages, paperSlugs, slugFromPaperTitle } from "../../lib/publications/paper-pages.ts";
import { isValidPageSlug } from "../../lib/pages/slug.ts";

const paper = (entryId, title, extra = {}) => ({ entryId, title, year: "2025", labels: [], ...extra });
const addresses = (papers) => Object.fromEntries(paperSlugs(papers));
const saveOver = (published) => (papers) => keepPaperSlugs(papers, published);

test("paper address: readable, and the same as when the page first went live", () => {
  // Titles on the site in December 2026. Links to these pages may be anywhere,
  // so a new rule must still give the same addresses.
  for (const [title, slug] of [
    ["RevGuard: Transactional, Version-Bound Contracts for LLM Document Editing", "revguard"],
    ["Text Embedding as Treatment: A Meta Causal Approach for Robust Sentiment Classification", "text-embedding-as-treatment"],
    ['"I May Not Have Articulated Myself Clearly": Diagnosing Dynamic Instability in LLM Reasoning at Inference Time', "i-may-not-have-articulated-myself-clearly"],
    ["Unified Minimax Optimization Framework for Propensity Score Estimation in Debiased Recommendation", "unified-minimax-optimization-framework"],
    ["Static Sandboxes Are Inadequate: Modeling Societal Complexity Requires Open-Ended Co-Evolution in LLM-Based Multi-Agent Simulations", "static-sandboxes-are-inadequate"],
    ["Addressing Correlated Latent Exogenous Variables in Debiased Recommender Systems", "addressing-correlated-latent-exogenous-variables"],
    ["CAB-KWS : Contrastive Augmentation: An Unsupervised Learning Approach for Keyword Spotting in Speech Technology", "cab-kws"],
    ["Maritime tracking data analysis and integration with AISDB", "maritime-tracking-data-analysis-and-integration"],
    ["Long-form evaluation of model editing", "long-form-evaluation-of-model-editing"],
    ["Addressing Unintended Bias in Toxicity Detection: An LSTM and Attention-Based Approach", "addressing-unintended-bias-in-toxicity-detection"],
    ["Transitive Halifax: An Activity-Based Search Engine for Bus Routes", "transitive-halifax"],
  ]) assert.equal(slugFromPaperTitle(title), slug);

  assert.equal(slugFromPaperTitle("Position: Agents Need Memory"), "position-agents-need-memory", "a lone common word says too little");
  assert.equal(slugFromPaperTitle("Don't Stop: Über-Modelle für alle"), "dont-stop");
  assert.equal(slugFromPaperTitle("Café Modelle"), "cafe-modelle");
});

test("paper address: always valid and never shared, whatever the titles", () => {
  const papers = [
    paper("b", "Same Title", { year: "2026" }),
    paper("a", "Same Title", { year: "2024" }),
    paper("d", "Same title!", { year: "2026" }),
    paper("c", "基于大模型的推荐系统"),
    paper("e", "推荐系统"),
    paper("f", "???", { year: "2023 and Before" }),
    paper("g", "Supercalifragilisticexpialidocious".repeat(4)),
    paper("h", "A Title With Very Many Words That Goes On and On for the Sake of It"),
  ];
  assert.deepEqual(addresses(papers), {
    a: "same-title",
    b: "same-title-2026",
    c: "paper-2025",
    d: "same-title-2026-2",
    e: "paper-2025-2",
    f: "paper-2023",
    g: "supercalifragilisticexpialidocioussupercalifragili",
    h: "a-title-with-very-many-words-that-goes",
  });
  for (const slug of Object.values(addresses(papers))) assert.ok(isValidPageSlug(`publications/${slug}`), slug);
  // The order of the list is the owner's choice and does not move anything.
  assert.deepEqual(addresses(papers.toReversed()), addresses(papers));
});

test("paper address: internal entry IDs never show", () => {
  const papers = [paper("legacy-doi-org-10-1000-1x2y3z", ""), paper("legacy-arxiv-org-abs-2601-00001-abc", "Real Title")];
  assert.doesNotMatch(Object.values(addresses(papers)).join(" "), /legacy|doi|arxiv/);
  assert.deepEqual(paperPages(papers, [], () => true).map(({ route }) => route), ["/publications/real-title"], "a paper needs a title");
});

test("paper address: a new title keeps the old address, however often it changes", () => {
  const original = [paper("a", "First Title"), paper("b", "Another Paper")];
  let published = original;
  for (const title of ["Second Title", "Third Title: With a Subtitle", "Another Paper", "First Title"]) {
    const saved = saveOver(published)([{ ...published[0], title }, published[1]]);
    assert.deepEqual(addresses(saved), { a: "first-title", b: "another-paper" }, title);
    published = saved;
  }
});

test("paper address: drafted titles follow the title until the paper is published", () => {
  const save = saveOver([paper("a", "First Title")]);
  const drafted = save([paper("a", "First Title"), paper("new", "Working Title")]);
  assert.deepEqual(drafted[1], paper("new", "Working Title"), "nothing is stored while the title says it all");
  const renamed = save([drafted[0], { ...drafted[1], title: "Final Title" }]);
  assert.deepEqual(addresses(renamed), { a: "first-title", new: "final-title" });
});

test("paper address: a new paper never takes an address in use", () => {
  const published = [paper("a", "Same Title", { year: "2026" })];
  // It is older, so without the published list it would come first.
  const older = paper("b", "Same Title", { year: "2020" });
  const saved = saveOver(published)([older, published[0]]);
  assert.deepEqual(addresses(saved), { a: "same-title", b: "same-title-2020" });
  // The owner can publish either one alone, and both stay where they are.
  assert.deepEqual(addresses([saved[0]]), { b: "same-title-2020" });
  assert.deepEqual(addresses([published[0], saved[0]]), { a: "same-title", b: "same-title-2020" });
  // A title that was given up is still the address of the paper that had it.
  const moved = saveOver(published)([{ ...published[0], title: "New Title" }, paper("c", "Same Title", { year: "2027" })]);
  assert.deepEqual(addresses(moved), { a: "same-title", c: "same-title-2027" });
});

test("paper address: a copy of an entry, or a damaged address, gets its own", () => {
  const published = [paper("a", "New Title", { slug: "old-title" })];
  const copied = saveOver(published)([published[0], { ...published[0], entryId: "copy" }]);
  assert.deepEqual(addresses(copied), { a: "old-title", copy: "new-title" });
  for (const slug of ["", "Not Valid", "nested/address", "../bio", "a".repeat(61)]) {
    assert.deepEqual(addresses([paper("a", "New Title", { slug })]), { a: "new-title" }, slug);
  }
  assert.equal(new Set(Object.values(addresses([paper("a", "One", { slug: "same" }), paper("b", "Two", { slug: "same" })]))).size, 2);
});

test("paper page: a page written by hand is recognised by title or address", () => {
  const pages = (papers, written, isPublic = () => true) =>
    paperPages(papers, written, isPublic).map(({ paper: { entryId }, route, alias, page }) => ({ entryId, route, alias, page: page?.slug }));
  const [first, second] = [paper("a", "First Title"), paper("b", "Second Title")];
  const own = { entryId: "a", route: "/publications/first-title", alias: undefined, page: undefined };
  const at = (slug, title = "First Title") => ({ slug: `publications/${slug}`, title });

  assert.deepEqual(pages([first], [at("notes")]), [{ entryId: "a", route: "/publications/notes", alias: "/publications/first-title", page: "publications/notes" }]);
  assert.deepEqual(pages([first], [at("first-title", "My Notes")]), [{ ...own, page: "publications/first-title" }]);
  assert.deepEqual(pages([first], [{ slug: "works/first-title", title: "First Title" }]), [own], "only pages below /publications count");
  // The paper got a new title, the page still has the first one.
  assert.equal(pages([paper("a", "New Title", { slug: "first-title" })], [at("notes")])[0].page, "publications/notes");
  // A page about one paper that sits at the address of another belongs to the first.
  assert.deepEqual(pages([first, second], [at("second-title")]), [
    { entryId: "a", route: "/publications/second-title", alias: "/publications/first-title", page: "publications/second-title" },
  ]);
  assert.deepEqual(pages([first, first], []), [own], "a paper shown twice still has one page");
});
