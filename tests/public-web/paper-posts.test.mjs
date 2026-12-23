import assert from "node:assert/strict";
import test from "node:test";

import { linksToPaper } from "../../lib/publications/paper-posts.ts";

const PAGE = {
  paper: {
    entryId: "drift-2601",
    title: "Measuring Drift",
    year: "2026",
    labels: [],
    arxivUrl: "https://arxiv.org/abs/2601.00001",
    doiUrl: "https://doi.org/10.1016/j.Test.2024.101952",
    url: "https://openreview.net/forum?id=AbC123",
    externalUrls: ["https://github.com/example/drift"],
    slidesUrl: "https://files.test/drift.pdf",
  },
  route: "/publications/measuring-drift",
  alias: "/publications/drift-notes",
};

test("a post links to a paper by any of its addresses", () => {
  for (const source of [
    "Related paper: [Measuring Drift](/publications/measuring-drift).",
    "[Measuring Drift](</publications/measuring-drift/>)",
    "[abstract](/publications/measuring-drift#abstract)",
    "[notes](/publications/drift-notes)",
    '<a className="link" href="/publications/measuring-drift">Measuring Drift</a>',
    '<LinkItem href={"/publications/measuring-drift"} label="Paper" />',
    "[here](https://jinkunchen.com/publications/measuring-drift)",
    "[in the list](/publications#paper-drift-2601)",
    "[arXiv](https://arxiv.org/abs/2601.00001)",
    "[PDF](https://www.arxiv.org/pdf/2601.00001v3)",
    "It is at https://arxiv.org/abs/2601.00001.",
    "[DOI](https://doi.org/10.48550/arXiv.2601.00001)",
    "[DOI](https://doi.org/10.1016/j.test.2024.101952)",
    "[review](https://openreview.net/forum?id=AbC123)",
  ]) assert.equal(linksToPaper(source, PAGE), true, source);
});

test("a post does not link to a paper by naming something else", () => {
  for (const source of [
    "",
    "Measuring Drift, 2601.00001, /publications/measuring-drift",
    "[another paper](/publications/measuring-drift-again)",
    "[all papers](/publications)",
    "[another place in the list](/publications#paper-drift-26011)",
    "[another paper](https://arxiv.org/abs/2601.00002)",
    "[another review](https://openreview.net/forum?id=XyZ)",
    "[the code](https://github.com/example/drift)",
    "[the slides](https://files.test/drift.pdf)",
    "[another site](https://elsewhere.test/publications/measuring-drift)",
    "[broken](https://[)",
  ]) assert.equal(linksToPaper(source, PAGE), false, source);
});
