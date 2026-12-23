import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { renderToStaticMarkup } from "react-dom/server";

import { publicationListMetadata, venueSummaryText } from "../../components/publications/labels.ts";
import { publicationLinks } from "../../lib/shared/publication-links.ts";
import { parsePublicationsEntries } from "../../lib/components/parse.ts";
import { importComponentModule } from "../helpers/component-hooks.mjs";

test("publication presentation: removes resource-only additional venues without changing source records", () => {
  const venues = [
    { type: "journal", text: "SoftwareX, vol 28, 101952. Elsevier. dio: 10.1016/j.softx.2024.101952" },
    { type: "arXiv.org", text: "Available at: https://arxiv.org/abs/2407.08082", url: "https://arxiv.org/abs/2407.08082" },
    { type: "journal", text: "DOI: 10.1000/example" },
    { type: "source", text: "https://example.com/paper" },
    { type: "source", text: "", url: "https://example.com/supplement" },
  ];
  const before = structuredClone(venues);
  assert.deepEqual(publicationListMetadata({ venues }), {
    typeLabels: ["Journal"],
    venueLines: ["SoftwareX, vol 28, 101952. Elsevier"],
  });
  assert.deepEqual(venues, before);
});

test("publication presentation: preserves meaningful additional venue descriptions, without embedded URLs", () => {
  const venues = [
    { type: "conference", text: "27th International Conference on Pattern Recognition (ICPR)" },
    { type: "journal", text: "Pattern Recognition. Lecture Notes in Computer Science, vol 15303. Springer, Cham. dio: https://doi.org/10.1007/example", url: "https://doi.org/10.1007/example" },
    { type: "arXiv.org", text: "Available at: https://arxiv.org/abs/2409.00356" },
    { type: "workshop", text: "Extended workshop version" },
  ];
  assert.deepEqual(publicationListMetadata({ venues }), {
    typeLabels: ["Conference", "Journal", "Workshop"],
    venueLines: [
      "27th International Conference on Pattern Recognition (ICPR)",
      "Pattern Recognition. Lecture Notes in Computer Science, vol 15303. Springer, Cham",
      "Extended workshop version",
    ],
  });
});

test("publication presentation: one Preprint type without a redundant repository venue", () => {
  assert.deepEqual(publicationListMetadata({
    labels: ["arXiv.org", "Preprint", " Research note ", "RESEARCH NOTE", " "],
    venues: [{ type: "arXiv", text: "arXiv preprint. Available at: https://arxiv.org/abs/2510.13982" }],
  }), { typeLabels: ["Preprint", "Research note"], venueLines: [] });
  assert.deepEqual(publicationListMetadata({
    labels: ["arxiv"],
    venues: [{ type: "preprint", text: "Institutional working paper series" }],
  }), { typeLabels: ["Preprint"], venueLines: ["Institutional working paper series"] });
});

test("publication presentation: empty and legacy venue fields do not create duplicate metadata", () => {
  assert.deepEqual(publicationListMetadata({}), { typeLabels: [], venueLines: [] });
  assert.deepEqual(publicationListMetadata({ labels: ["conference"], venue: "AAAI-26" }), {
    typeLabels: ["Conference"], venueLines: ["AAAI-26"],
  });
  assert.deepEqual(publicationListMetadata({
    venues: [{ type: "journal", text: "SoftwareX" }, { type: "journal", text: "SoftwareX." }],
    venue: "SoftwareX",
  }), { typeLabels: ["Journal"], venueLines: ["SoftwareX"] });
});

test("publication search keeps the arXiv synonym without displaying raw URLs", () => {
  assert.equal(venueSummaryText({ type: "journal", text: "https://doi.org/10.1000/example" }), "");
  assert.equal(venueSummaryText({ type: "arXiv.org", text: "Available at: https://arxiv.org/abs/2407.08082" }), "arXiv preprint");
  assert.equal(venueSummaryText({ type: "journal", text: "SoftwareX. doi: 10.1000/example" }), "SoftwareX");
});

test("publication resources: promotes venue-only links and deduplicates them against the resource fields", () => {
  const arxivUrl = "https://arxiv.org/abs/2407.08082";
  const doiUrl = "https://doi.org/10.1016/j.softx.2024.101952";
  assert.deepEqual(publicationLinks({
    url: doiUrl,
    doiUrl,
    arxivUrl,
    externalUrls: [doiUrl, arxivUrl],
    venues: [
      { type: "journal", text: `SoftwareX. doi: ${doiUrl}`, url: doiUrl },
      { type: "arXiv.org", text: `Available at: ${arxivUrl}`, url: `https://www.arxiv.org/abs/2407.08082/` },
      { text: "Available at: https://example.com/supplement." },
      { url: "https://github.com/example/repo" },
      { url: "javascript:alert(1)" },
      { url: "https://user:password@example.com/private" },
    ],
  }), [
    { href: doiUrl, label: "DOI" },
    { href: arxivUrl, label: "arXiv" },
    { href: "https://example.com/supplement", label: "Paper" },
    { href: "https://github.com/example/repo", label: "Code" },
  ]);
});

test("publication resources: slides, poster and video come last under their own names", () => {
  assert.deepEqual(publicationLinks({
    slidesUrl: "https://files.example.com/slides.pdf",
    posterUrl: "https://doi.org/10.5281/zenodo.1",
    videoUrl: "https://www.youtube.com/watch?v=1",
    arxivUrl: "https://arxiv.org/abs/2407.08082",
    // An entry can have the same address from before these fields existed.
    externalUrls: ["https://files.example.com/slides.pdf", "https://github.com/example/repo"],
  }), [
    { href: "https://arxiv.org/abs/2407.08082", label: "arXiv" },
    { href: "https://files.example.com/slides.pdf", label: "Slides" },
    { href: "https://github.com/example/repo", label: "Code" },
    { href: "https://doi.org/10.5281/zenodo.1", label: "Poster" },
    { href: "https://www.youtube.com/watch?v=1", label: "Video" },
  ]);
  const doiUrl = "https://doi.org/10.1000/example";
  assert.deepEqual(publicationLinks({ doiUrl, slidesUrl: doiUrl, videoUrl: "javascript:alert(1)" }), [{ href: doiUrl, label: "DOI" }]);
});

test("publication resources: accepts optional venue fields and entries without links", () => {
  assert.deepEqual(publicationLinks({}), []);
  assert.deepEqual(publicationLinks({ venues: [{}, { text: "Test Conference 2026" }] }), []);
});

test("publication presentation: every real entry keeps its types, venue names and resource links", async () => {
  const source = await readFile(new URL("../../content/components/publications.mdx", import.meta.url), "utf8");
  const entries = parsePublicationsEntries(source);
  assert.ok(entries.some((entry) => publicationListMetadata(entry).venueLines.length && publicationLinks(entry).length));

  const formalTypes = ["Conference", "Journal", "Workshop"];
  const repository = /^(?:arxiv(?:\.org)?(?:\s+preprint)?|preprint)$/i;
  const words = (text) => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).join(" ");
  const resourceKey = (href) => {
    const { hostname, pathname, search } = new URL(href);
    return `${hostname.replace(/^www\./, "")}${pathname.replace(/\/$/, "")}${search}`;
  };

  // The list is edited on the live site, so each entry supplies its own expectations.
  for (const entry of entries) {
    const { title, labels = [], venues = [] } = entry;
    const { typeLabels, venueLines } = publicationListMetadata(entry);

    // Every formal type is shown; "Preprint" stands in only when there is none.
    const declared = [...labels, ...venues.map(({ type }) => type)].map((type) => type.trim().toLowerCase());
    const formal = formalTypes.filter((type) => declared.includes(type.toLowerCase()));
    const preprint = formal.length === 0 && declared.some((type) => repository.test(type));
    assert.deepEqual(typeLabels.filter((label) => formalTypes.includes(label)).sort(), formal, title);
    assert.deepEqual(typeLabels.filter((label) => repository.test(label)), preprint ? ["Preprint"] : [], title);

    // A venue keeps its name, without the link, identifier or repository note.
    for (const line of venueLines) {
      assert.doesNotMatch(line, /https?:|\b(?:doi|dio):|\b10\.\d{4,}\/|Available at/i, title);
      assert.doesNotMatch(line, repository, title);
    }
    for (const { text } of venues) {
      const name = words(text.split(/https?:|\b(?:doi|dio)\b|Available at|arXiv|^\s*preprint/i)[0]);
      assert.ok(!name || venueLines.some((line) => words(line).startsWith(name)), `${title}: missing venue "${name}"`);
    }

    // Every resource is linked once, however many fields repeat it.
    const links = publicationLinks(entry);
    const linked = links.map(({ href }) => resourceKey(href));
    assert.equal(new Set(linked).size, linked.length, title);
    const { doiUrl, arxivUrl, url, slidesUrl, posterUrl, videoUrl, externalUrls = [] } = entry;
    for (const href of [doiUrl, arxivUrl, url, slidesUrl, posterUrl, videoUrl, ...externalUrls, ...venues.map(({ url }) => url)]) {
      if (!/^https?:/.test(href ?? "") || !URL.canParse(href)) continue;
      assert.ok(linked.includes(resourceKey(href)), `${title}: missing link ${href}`);
    }
    for (const { href, label } of links) {
      if (["Slides", "Poster", "Video"].includes(label)) continue;
      const host = new URL(href).hostname.replace(/^www\./, "");
      assert.equal(label === "DOI", host === "doi.org", `${title}: ${label} ${href}`);
      assert.equal(label === "arXiv", host === "arxiv.org", `${title}: ${label} ${href}`);
    }
  }
});

test("publication presentation: both rendering paths show authors, venue, labels and links, in this order", async () => {
  const { PublicationList } = await importComponentModule("components/publications/publication-list.tsx");
  const { PublicationsEntry } = await importComponentModule("components/posts-mdx/publications-entry.tsx");
  const entry = {
    entryId: "fixture", title: "A Fixture Paper", year: "2026", labels: ["conference"], highlights: ["oral"],
    venues: [{ type: "conference", text: "Conference on Fixtures" }], arxivUrl: "https://arxiv.org/abs/2601.00001",
    authorsRich: [{ name: "J. Chen", isSelf: true }, { name: "X. Yu", isSelf: false }],
  };
  const inline = renderToStaticMarkup(await PublicationsEntry({ data: JSON.stringify(entry) }));
  assert.ok(renderToStaticMarkup(PublicationList({ entries: [entry] })).includes(inline), "an entry in a page looks like one in the list");
  const parts = ["pub-title-line", "pub-authors", "pub-venue-line", "pub-highlight", "pub-resource-links"];
  const positions = parts.map((name) => inline.search(new RegExp(`class="(?:[^"]* )?${name}[ "]`)));
  assert.ok(positions.every((position, index) => position > (positions[index - 1] ?? 0)), JSON.stringify(positions));
  assert.doesNotMatch(inline, /<details|aria-expanded|<br/, "nothing is folded away");
});

test("publication presentation: one line says where a paper appeared, and what is special about it", async () => {
  const { PublicationDetails } = await importComponentModule("components/publications/publication-list.tsx");
  const lines = (entry, showYear) => {
    const markup = renderToStaticMarkup(PublicationDetails({ entry: { title: "A Fixture Paper", year: "2026", ...entry }, showYear }));
    return [...markup.matchAll(/<span class="pub-venue-line[^"]*">(.*?)<\/span>/g)].map(([, line]) => line.replace(/<[^>]+>/g, ""));
  };
  const conference = { labels: ["conference"], venues: [{ type: "conference", text: "Conference on Fixtures" }] };
  assert.deepEqual(lines(conference), ["Conference on Fixtures"], "the name already says that it is a conference");
  assert.deepEqual(lines(conference, true), ["Conference on Fixtures · 2026"]);
  assert.deepEqual(lines({ ...conference, highlights: ["oral", " ", "Best paper"] }), ["Conference on Fixtures · Oral presentation · Best paper"]);
  assert.deepEqual(lines({ venues: [{ type: "conference", text: "Fixtures 2025" }] }, true), ["Fixtures 2025"], "the venue names a year itself");
  assert.deepEqual(lines({ labels: ["conference"] }), ["Conference"], "a venue without a name");
  assert.deepEqual(lines({ labels: ["arXiv"], venues: [{ type: "arXiv.org", text: "https://arxiv.org/abs/2601.00001" }] }), ["Preprint"]);
  assert.deepEqual(lines({ labels: ["Dataset"], venues: [{ type: "journal", text: "Journal of Fixtures" }, { type: "workshop", text: "Fixture Workshop" }] }), [
    "Journal of Fixtures · Dataset", "Fixture Workshop",
  ]);
  assert.deepEqual(lines({}), []);
});

test("publication citation: both rendering paths offer BibTeX, but only once a script can copy it", async () => {
  const read = (path) => readFile(new URL(`../../${path}`, import.meta.url), "utf8");
  const row = await read("components/publications/publication-list.tsx");
  assert.match(row, /<PublicationResourceLinks entry=\{entry\} \/>/);
  const links = await read("components/publications/publication-resource-links.tsx");
  const button = /<button [^>]*className="notion-link link pub-cite"[^>]*>/.exec(links)?.[0] ?? "";
  assert.match(button, / hidden /, "Without JavaScript the button would do nothing, so the page arrives without it");
  assert.match(button, /data-bibtex=\{bibtex\}/);
  // static.css resets every button with `all: unset`, which also undoes `hidden`.
  assert.match(await read("app/(classic)/publications.css"), /\.pub-cite\[hidden\] \{\s*visibility: hidden;/);
  assert.match(await read("lib/client/notion/citation.ts"), /addEventListener\("click", copyCitation\);\s*button\.hidden = false;/);
  assert.match(await read("components/notion-block-behavior.tsx"), /mod\.initCitationButtons\(root\)/);
});
