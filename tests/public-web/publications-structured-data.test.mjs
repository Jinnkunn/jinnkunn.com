import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import { parsePublicationsEntries } from "../../lib/components/parse.ts";
import { buildPublicationsStructuredData } from "../../lib/seo/structured-data.ts";
import { publicationAuthors } from "../../lib/shared/publication-citation.ts";

const cfg = {
  siteName: "Jinkun Chen.",
  lang: "en",
  seo: {
    title: "Jinkun Chen",
    description: "Personal site.",
    favicon: "/assets/favicon.png",
    ogImage: "/assets/profile.png",
  },
  nav: { top: [], more: [] },
};

/** Authors of each paper as `*` for the site owner's Person node, or a name. */
function structuredAuthors(items) {
  const data = buildPublicationsStructuredData(cfg, { title: "Publications", description: "", items });
  const owner = data.find((node) => node["@type"] === "Person")["@id"];
  const read = (author) => {
    if (author["@id"] === owner) return "*";
    assert.deepEqual(Object.keys(author), ["@type", "name"]);
    return author.name;
  };
  const papers = data.find((node) => node["@type"] === "ItemList")?.itemListElement ?? [];
  return papers.map(({ item: { author } }) => Array.isArray(author) ? author.map(read) : read(author));
}

test("publications-structured-data: buildPublicationsStructuredData emits ItemList + ScholarlyArticle", () => {
  const data = buildPublicationsStructuredData(cfg, {
    title: "Publications",
    description: "Research publications",
    items: [
      {
        title: "Static Sandboxes Are Inadequate",
        year: "2025",
        url: "https://arxiv.org/abs/2510.13982",
        labels: ["arXiv.org"],
        authors: ["J. Chen", "S. Badshah"],
        externalUrls: ["https://arxiv.org/abs/2510.13982", "https://doi.org/10.1000/x"],
        doiUrl: "https://doi.org/10.1000/x",
      },
    ],
  });

  const itemList = data.find((obj) => obj?.["@type"] === "ItemList");
  assert.ok(itemList);
  assert.equal(itemList.numberOfItems, 1);
  const first = itemList.itemListElement?.[0];
  assert.equal(first?.["@type"], "ListItem");
  assert.equal(first?.item?.["@type"], "ScholarlyArticle");
  assert.equal(first?.item?.headline, "Static Sandboxes Are Inadequate");
  assert.equal(first?.item?.datePublished, "2025-01-01");
  assert.equal(first?.item?.url, "https://doi.org/10.1000/x");
  assert.deepEqual(first?.item?.author, [
    { "@type": "Person", name: "J. Chen" },
    { "@type": "Person", name: "S. Badshah" },
  ]);
  assert.equal(first?.item?.identifier, "https://doi.org/10.1000/x");
});

test("publications-structured-data: credits the authors the page shows, in order", () => {
  const paper = { title: "Paper", year: "2026", url: "", labels: [] };
  const rich = (...names) => names.map((name) => ({ name, isSelf: name === "J. Chen" }));
  const many = Array.from({ length: 30 }, (_, index) => `Author ${index + 1}`);
  assert.deepEqual(structuredAuthors([
    { ...paper, authorsRich: rich("W. Dai", "Y. Jiang", "J. Chen", "X. Sun") },
    { ...paper, authors: [], authorsRich: rich("J. Chen", " S. Han ", " ") },
    { ...paper, authors: ["Out of date"], authorsRich: rich("S. Zhang", "J. Chen") },
    { ...paper, authors: ["A. Smith", "B. Doe"], authorsRich: [] },
    { ...paper, authorsRich: rich(...many) },
    paper,
  ]), [
    ["W. Dai", "Y. Jiang", "*", "X. Sun"],
    ["*", "S. Han"],
    ["S. Zhang", "*"],
    ["A. Smith", "B. Doe"],
    many,
    "*",
  ]);
});

// Papers are released from the site-admin database, not this checkout, so this
// checks only what must hold for any entry.
test("publications-structured-data: every paper in content/ credits all its authors", async () => {
  const source = await readFile(new URL("../../content/components/publications.mdx", import.meta.url), "utf8");
  const entries = parsePublicationsEntries(source).filter((entry) => entry.title.trim() && publicationAuthors(entry).length);
  assert.deepEqual(
    structuredAuthors(entries),
    entries.map((entry) => publicationAuthors(entry).map(({ name, isSelf }) => isSelf ? "*" : name)),
  );
});
