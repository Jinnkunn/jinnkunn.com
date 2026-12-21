import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { parsePublicationsEntries } from "../../lib/components/parse.ts";
import { publicationAuthors, publicationBibtex } from "../../lib/shared/publication-citation.ts";

const paper = (title, fields = {}) => ({ title, year: "2026", url: "", labels: [], ...fields });
const people = (...names) => names.map((name) => ({ name: name.replace("*", ""), isSelf: name.endsWith("*") }));

/** Reads one entry by BibTeX's own rules: every brace counts, even one after a backslash. */
function parseBibtex(source) {
  const head = /^@([a-z]+)\{([a-z][a-z0-9]*),\n/.exec(source);
  assert.ok(head, `Entry type and key: ${source}`);
  const fields = {};
  let at = head[0].length;
  while (source[at] !== "}") {
    const name = /^ {2}([a-z]+) = \{/i.exec(source.slice(at));
    assert.ok(name && !(name[1] in fields), `One named field per line: ${source.slice(at)}`);
    const start = at + name[0].length;
    let end = start;
    for (let depth = 1; depth > 0; end += 1) {
      assert.ok(end < source.length, `Braces are balanced: ${source}`);
      if (source[end] === "{") depth += 1;
      if (source[end] === "}") depth -= 1;
    }
    fields[name[1]] = source.slice(start, end - 1);
    assert.notEqual(fields[name[1]], "", `${name[1]} is left out rather than empty`);
    at = source[end] === "," ? end + 2 : end + 1;
    assert.equal(source[at - 1], "\n");
  }
  assert.equal(source.slice(at), "}");
  return { type: head[1], key: head[2], fields };
}

test("bibtex: a conference paper with a DOI and pages", () => {
  assert.equal(publicationBibtex(paper("Text Embedding as Treatment: A Meta Causal Approach", {
    url: "https://aclanthology.org/2026.findings-acl.2055/",
    doiUrl: "https://doi.org/10.18653/v1/2026.findings-acl.2055",
    labels: ["conference"],
    authorsRich: people("F. Cheng", "W.-L. Wang", "J. Chen*"),
    venues: [{ type: "conference", text: "Findings of the Association for Computational Linguistics: ACL 2026, pp. 41309–41320" }],
  })), `@inproceedings{cheng2026text,
  title = {Text Embedding as Treatment: A Meta Causal Approach},
  author = {F. Cheng and W.-L. Wang and J. Chen},
  booktitle = {Findings of the Association for Computational Linguistics: ACL 2026},
  pages = {41309--41320},
  year = {2026},
  doi = {10.18653/v1/2026.findings-acl.2055},
  url = {https://aclanthology.org/2026.findings-acl.2055/}
}`);
});

test("bibtex: a journal article number, and a preprint of a published paper", () => {
  const { type, fields } = parseBibtex(publicationBibtex(paper("Maritime tracking data analysis and integration with AISDB", {
    year: "2024",
    authorsRich: people("G. Spadon", "J. Chen*"),
    venues: [
      { type: "journal", text: "SoftwareX, vol 28, 101952. Elsevier. dio: 10.1016/j.softx.2024.101952" },
      { type: "arXiv.org", text: "Available at: https://arxiv.org/abs/2407.08082" },
    ],
  })));
  assert.equal(type, "article");
  assert.deepEqual(fields, {
    title: "Maritime tracking data analysis and integration with {AISDB}",
    author: "G. Spadon and J. Chen",
    journal: "SoftwareX",
    volume: "28",
    pages: "101952",
    year: "2024",
    doi: "10.1016/j.softx.2024.101952",
    eprint: "2407.08082",
    archivePrefix: "arXiv",
  });
  assert.equal(parseBibtex(publicationBibtex(paper("Issue", {
    venues: [{ type: "journal", text: "Transactions on Testing, vol. 35, no. 4, pp. 1-12" }],
  }))).fields.number, "4");
});

test("bibtex: entries without a DOI, a venue or anything but a title are still valid", () => {
  const preprint = parseBibtex(publicationBibtex(paper("Static Sandboxes Are Inadequate", {
    year: "2025",
    arxivUrl: "https://www.arxiv.org/pdf/2510.13982v2",
    labels: ["arXiv.org"],
    authorsRich: people("J. Chen*", "S. Badshah"),
    venues: [{ type: "arXiv.org", text: "Available at: https://arxiv.org/abs/2510.13982" }],
  })));
  assert.equal(preprint.type, "misc");
  assert.deepEqual(preprint.fields, {
    title: "Static Sandboxes Are Inadequate",
    author: "J. Chen and S. Badshah",
    year: "2025",
    eprint: "2510.13982",
    archivePrefix: "arXiv",
    url: "https://arxiv.org/abs/2510.13982",
  });

  const noDoi = parseBibtex(publicationBibtex(paper("RevGuard", {
    venues: [{ type: "conference", text: "Findings of the ACL: EACL 2027" }],
  })));
  assert.deepEqual([noDoi.type, noDoi.fields], [
    "inproceedings",
    { title: "{RevGuard}", booktitle: "Findings of the ACL: EACL 2027", year: "2026" },
  ]);

  assert.equal(publicationBibtex(paper("Only a title", { year: "" })), "@misc{only,\n  title = {Only a title}\n}");
  assert.equal(publicationBibtex(paper("  ")), "");
});

test("bibtex: older entries with a plain venue and author list", () => {
  assert.deepEqual(parseBibtex(publicationBibtex(paper("Legacy", {
    labels: ["conference"], authors: ["A. Smith", "J. Chen"], venue: "AAAI-26",
  }))), {
    type: "inproceedings", key: "smith2026legacy",
    fields: { title: "Legacy", author: "A. Smith and J. Chen", booktitle: "AAAI-26", year: "2026" },
  });
});

test("bibtex: a publisher page is not a DOI, and a year heading is not a year", () => {
  const { fields } = parseBibtex(publicationBibtex(paper("Transitive Halifax", {
    year: "2023 and Before",
    doiUrl: "https://ieeexplore.ieee.org/document/9474872",
    externalUrls: ["https://github.com/example/code"],
    venues: [{ type: "conference", text: "2021 22nd IEEE International Conference on Mobile Data Management (MDM), Toronto, ON, Canada, 2021, pp. 233-235, doi: 10.1109/MDM52706.2021.00045" }],
  })));
  assert.deepEqual(fields, {
    title: "Transitive Halifax",
    booktitle: "2021 22nd IEEE International Conference on Mobile Data Management (MDM), Toronto, ON, Canada",
    pages: "233--235",
    year: "2021",
    doi: "10.1109/MDM52706.2021.00045",
    url: "https://ieeexplore.ieee.org/document/9474872",
  });
  assert.equal("year" in parseBibtex(publicationBibtex(paper("Undated", { year: "2023 and Before" }))).fields, false);
});

test("bibtex: special characters are escaped and never unbalance the entry", () => {
  const { key, fields } = parseBibtex(publicationBibtex(paper(
    "\"Quoted\" & 100% {of} $5 #1 a_b ~ ^ \\ “curly” ‘it’s’ – LLM-based }{",
    { authorsRich: people("José Müller", "A & B*"), url: "https://example.com/{x}?a=1&b=2" },
  )));
  assert.equal(key, "muller2026quoted");
  assert.equal(fields.title, "``Quoted'' \\& 100\\% \\textbraceleft{}of\\textbraceright{} \\$5 \\#1 a\\_b \\textasciitilde{} \\textasciicircum{} \\textbackslash{} ``curly'' `it's' -- {LLM}-based \\textbraceright{}\\textbraceleft{}");
  assert.equal(fields.author, "José Müller and A \\& B");
  assert.doesNotMatch(fields.url, /[{}]/);
  assert.equal(parseBibtex(publicationBibtex(paper("没有拉丁字母的标题"))).key, "paper2026");
});

// Papers are released from the site-admin database, not this checkout, so this
// checks only what must hold for any entry.
test("bibtex: every paper in content/ gets a valid entry", async () => {
  const source = await readFile(new URL("../../content/components/publications.mdx", import.meta.url), "utf8");
  for (const entry of parsePublicationsEntries(source).filter(({ title }) => title.trim())) {
    const { type, fields } = parseBibtex(publicationBibtex(entry));
    assert.match(type, /^(?:inproceedings|article|misc)$/);
    assert.equal("author" in fields, publicationAuthors(entry).length > 0, entry.title);
  }
});
