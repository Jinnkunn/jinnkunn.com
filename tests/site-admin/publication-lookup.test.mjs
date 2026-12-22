import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

import { importServerModule } from "../helpers/server-module-hooks.mjs";

const { lookUpPublication } = await importServerModule("lib/server/publication-lookup.ts");

// Real answers from December 2026, without abstracts and reference lists.
const fixture = (name) =>
  fs.readFileSync(new URL(`../fixtures/publication-lookup/${name}`, import.meta.url), "utf8");

/** Answers requests by host name, so nothing leaves this computer. */
function serve(t, answers) {
  const mock = t.mock.method(globalThis, "fetch", async (url, init) => {
    const answer = answers[new URL(url).hostname];
    if (!answer) throw new TypeError("fetch failed");
    return typeof answer === "function" ? answer(init) : new Response(answer);
  });
  return () => mock.mock.calls.map(({ arguments: [url, { method = "GET", body = "" }] }) =>
    `${method} ${url} ${decodeURIComponent(body)}`.trim());
}

const crossref = (work) => ({ "api.crossref.org": JSON.stringify({ status: "ok", message: work }) });
const doi = { kind: "doi", id: "10.5555/12345678" };

test("a conference paper is described the way the list writes it", async (t) => {
  const requests = serve(t, { "api.crossref.org": fixture("crossref-acl.json") });
  const result = await lookUpPublication({ kind: "doi", id: "10.18653/v1/2026.findings-acl.2055" });
  assert.deepEqual(result, {
    ok: true,
    paper: {
      source: "Crossref",
      title: "Text Embedding as Treatment: A Meta Causal Approach for Robust Sentiment Classification",
      authors: ["F. Cheng", "C. Zhou", "X. Li", "H. Li", "W.-L. Wang", "J. Chen", "M. Gong", "K. Zhang"],
      year: "2026",
      venue: "Findings of the Association for Computational Linguistics: ACL 2026, pp. 41309–41320",
      venueType: "Conference",
      url: "https://aclanthology.org/2026.findings-acl.2055",
      doiUrl: "https://doi.org/10.18653/v1/2026.findings-acl.2055",
      arxivUrl: "",
      abstract: "",
    },
  });
  assert.deepEqual(requests(), ["GET https://api.crossref.org/works/10.18653%2Fv1%2F2026.findings-acl.2055"]);
});

test("a journal paper has its volume and page, and no address that only repeats the DOI", async (t) => {
  serve(t, { "api.crossref.org": fixture("crossref-softwarex.json") });
  const { paper } = await lookUpPublication({ kind: "doi", id: "10.1016/j.softx.2024.101952" });
  assert.equal(paper.title, "Maritime tracking data analysis and integration with AISdb");
  assert.equal(paper.year, "2024");
  assert.equal(paper.venue, "SoftwareX, vol. 28, p. 101952");
  assert.equal(paper.venueType, "Journal");
  assert.equal(paper.url, "");
});

test("a paper that is only on arXiv is a preprint", async (t) => {
  const requests = serve(t, { "oaipmh.arxiv.org": fixture("arxiv-preprint.xml") });
  const result = await lookUpPublication({ kind: "arxiv", id: "2602.02863" });
  assert.deepEqual(result, {
    ok: true,
    paper: {
      source: "arXiv",
      title: '"I May Not Have Articulated Myself Clearly": Diagnosing Dynamic Instability in LLM Reasoning at Inference Time',
      authors: ["J. Chen", "F. Cheng", "S. Han", "V. Keselj"],
      year: "2026",
      venue: "arXiv preprint",
      venueType: "Preprint",
      url: "",
      doiUrl: "",
      arxivUrl: "https://arxiv.org/abs/2602.02863",
      abstract: "",
    },
  });
  // arXiv caches its answers to GET requests, and with them that a new paper does not exist yet.
  assert.deepEqual(requests(), ["POST https://oaipmh.arxiv.org/oai verb=GetRecord&identifier=oai:arXiv.org:2602.02863&metadataPrefix=arXiv"]);
});

test("a preprint that has come out takes the published details and keeps its arXiv link", async (t) => {
  const answers = {
    "oaipmh.arxiv.org": fixture("arxiv-published.xml"),
    "api.crossref.org": fixture("crossref-softwarex.json"),
  };
  serve(t, answers);
  const { paper } = await lookUpPublication({ kind: "arxiv", id: "2407.08082" });
  assert.equal(paper.source, "arXiv and Crossref");
  assert.equal(paper.venue, "SoftwareX, vol. 28, p. 101952");
  assert.equal(paper.doiUrl, "https://doi.org/10.1016/j.softx.2024.101952");
  assert.equal(paper.arxivUrl, "https://arxiv.org/abs/2407.08082");

  // Without Crossref, what arXiv says is still worth having.
  delete answers["api.crossref.org"];
  t.mock.method(console, "warn", () => {});
  const preprint = (await lookUpPublication({ kind: "arxiv", id: "2407.08082" })).paper;
  assert.equal(preprint.venue, "arXiv preprint");
  assert.equal(preprint.doiUrl, "https://doi.org/10.1016/j.softx.2024.101952");
});

test("an abstract comes out as plain text with its paragraphs and formulas", async (t) => {
  const arxivAbstract = async (abstract) => {
    serve(t, { "oaipmh.arxiv.org": `<arXiv><title>A report</title><abstract>${abstract}</abstract></arXiv>` });
    return (await lookUpPublication({ kind: "arxiv", id: "2312.11805" })).paper.abstract;
  };
  assert.equal(await arxivAbstract("  We measure drift\nin long talks.\n  It grows with length.\n"),
    "We measure drift in long talks.\n\nIt grows with length.");
  assert.equal(await arxivAbstract(String.raw`We \emph{gain} 5\% in \textbf{all} tests: \url{https://code.test/a\_b}, \href{https://data.test}{data}.`),
    "We gain 5% in all tests: https://code.test/a_b, data (https://data.test).");
  assert.equal(await arxivAbstract(String.raw`Cost falls from $ O(n^2) $ to \(O(n)\) for $x &lt; \text{5\%}$, or \$5 to \$3.`),
    String.raw`Cost falls from $O(n^2)$ to $O(n)$ for $x < \text{5\%}$, or $5 to $3.`);
  assert.equal(await arxivAbstract("Cost falls from $5 to $3."), "Cost falls from $5 to $3.");

  const crossrefAbstract = async (abstract) => {
    serve(t, crossref({ title: ["A report"], abstract }));
    return (await lookUpPublication(doi)).paper.abstract;
  };
  assert.equal(await crossrefAbstract("<jats:title>Abstract</jats:title>\n <jats:p>Growth of <jats:italic>E.\n coli</jats:italic> &amp;amp; friends.</jats:p>"),
    "Growth of E. coli & friends.");
  assert.equal(await crossrefAbstract("<sec><title>Methods</title><p>We count.<list><list-item><p>Twice.</p></list-item></list></p></sec>"),
    "Methods\n\nWe count.\n\nTwice.");
  assert.equal(await crossrefAbstract("We send no markup."), "We send no markup.");
});

test("a published paper has the publisher's abstract, or else the one on arXiv", async (t) => {
  const preprint = '<arXiv><title>A report</title><doi>10.5555/12345678</doi><abstract>From arXiv.</abstract></arXiv>';
  for (const [abstract, expected] of [["<jats:p>From the publisher.</jats:p>", "From the publisher."], [undefined, "From arXiv."]]) {
    serve(t, { "oaipmh.arxiv.org": preprint, ...crossref({ title: ["A report"], abstract }) });
    const { paper } = await lookUpPublication({ kind: "arxiv", id: "2312.11805" });
    assert.deepEqual([paper.source, paper.abstract], ["arXiv and Crossref", expected]);
  }
});

test("a preprint keeps the year of its first version", async (t) => {
  serve(t, { "oaipmh.arxiv.org": "<arXiv><created>2025-05-09</created><title>A revised report</title></arXiv>" });
  assert.equal((await lookUpPublication({ kind: "arxiv", id: "2312.11805" })).paper.year, "2023");
});

test("the venue and its type follow what publishers really send", async (t) => {
  for (const [file, venue, venueType] of [
    ["crossref-aaai.json", "Proceedings of the AAAI Conference on Artificial Intelligence, vol. 40, no. 19, pp. 16477–16485", "Conference"],
    ["crossref-icpr.json", "International Conference on Pattern Recognition (ICPR 2024), Lecture Notes in Computer Science, pp. 98–112", "Conference"],
    ["crossref-eccv-workshop.json", "Computer Vision – ECCV 2022 Workshops, Lecture Notes in Computer Science, pp. 660–675", "Workshop"],
  ]) {
    serve(t, { "api.crossref.org": fixture(file) });
    const { paper } = await lookUpPublication(doi);
    assert.deepEqual([paper.venue, paper.venueType], [venue, venueType], file);
  }

  serve(t, crossref({ type: "posted-content", title: ["A preprint"], institution: [{ name: "bioRxiv" }] }));
  const { paper } = await lookUpPublication(doi);
  assert.deepEqual([paper.venue, paper.venueType, paper.year], ["bioRxiv", "Preprint", ""]);
});

test("titles and names come out as plain text", async (t) => {
  serve(t, { "api.crossref.org": fixture("crossref-facct.json") });
  assert.equal((await lookUpPublication(doi)).paper.title, "On the Dangers of Stochastic Parrots: Can Language Models Be Too Big? 🦜");

  serve(t, crossref({
    title: ["Growth of <i>E.\n coli</i> &amp; friends"],
    author: [
      { given: "D.L.", family: "Parnas" },
      { given: "Jean-Baptiste", family: "Alayrac" },
      { given: "Vinicius Monteiro", family: "de Lira", suffix: "Jr." },
      { family: "Plato" },
      { name: "The ENCODE Project Consortium" },
    ],
  }));
  const { paper } = await lookUpPublication(doi);
  assert.equal(paper.title, "Growth of E. coli & friends");
  assert.deepEqual(paper.authors, ["D. L. Parnas", "J.-B. Alayrac", "V. M. de Lira Jr.", "Plato", "The ENCODE Project Consortium"]);

  serve(t, { "oaipmh.arxiv.org": `<arXiv><title>Don&#39;t &lt;stop&gt;</title><authors>
    <author><keyname>Gemini Team</keyname></author>
    <author><keyname>:</keyname></author>
    <author><keyname>van der Maaten</keyname><forenames>Laurens</forenames></author>
    <author><keyname>Logan</keyname><forenames>Robert L.</forenames><suffix>IV</suffix></author>
  </authors></arXiv>` });
  const preprint = (await lookUpPublication({ kind: "arxiv", id: "2312.11805" })).paper;
  assert.equal(preprint.title, "Don't <stop>");
  assert.deepEqual(preprint.authors, ["Gemini Team", "L. van der Maaten", "R. L. Logan IV"]);
});

test("a paper that does not exist gets a clear answer", async (t) => {
  serve(t, {
    "api.crossref.org": () => new Response("Resource not found.", { status: 404 }),
    "oaipmh.arxiv.org": fixture("arxiv-unknown.xml"),
  });
  assert.deepEqual(await lookUpPublication(doi), {
    ok: false,
    status: 404,
    code: "PUBLICATION_NOT_FOUND",
    error: "Crossref has no paper with this DOI. Check it, or fill in the form yourself.",
  });
  const unknown = await lookUpPublication({ kind: "arxiv", id: "2602.99999" });
  assert.equal(unknown.error, "arXiv has no paper with this ID. Check it, or fill in the form yourself.");
});

test("a service that hangs is given up on, before or during its answer", async (t) => {
  // The timer behind AbortSignal.timeout does not keep Node running.
  const running = setInterval(() => {}, 1000);
  t.after(() => clearInterval(running));
  const hanging = [
    ({ signal }) => new Promise((resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
    }),
    ({ signal }) => new Response(new ReadableStream({
      start: (stream) => signal.addEventListener("abort", () => stream.error(signal.reason)),
    })),
  ];
  for (const answer of hanging) {
    serve(t, { "api.crossref.org": answer });
    assert.deepEqual(await lookUpPublication(doi, { timeoutMs: 20 }), {
      ok: false,
      status: 504,
      code: "PUBLICATION_LOOKUP_TIMEOUT",
      error: "Crossref did not answer in time. Try again, or fill in the form yourself.",
    });
  }
});

test("a broken, oversized or redirecting answer counts as no answer", async (t) => {
  t.mock.method(console, "warn", () => {});
  for (const [label, answer] of Object.entries({
    "server error": () => new Response("", { status: 500 }),
    "too many requests": () => new Response("", { status: 429 }),
    redirect: () => new Response(null, { status: 302, headers: { location: "https://example.test/" } }),
    "another page": "<html>Down for maintenance</html>",
    oversized: " ".repeat(1024 * 1024 + 1),
    unreachable: undefined,
  })) {
    const requests = serve(t, { "api.crossref.org": answer, "oaipmh.arxiv.org": answer });
    for (const [paper, service] of [[doi, "Crossref"], [{ kind: "arxiv", id: "2602.02863" }, "arXiv"]]) {
      assert.deepEqual(await lookUpPublication(paper), {
        ok: false,
        status: 502,
        code: "PUBLICATION_LOOKUP_FAILED",
        error: `${service} could not answer. Try again later, or fill in the form yourself.`,
      }, label);
    }
    assert.equal(requests().length, 2, label);
  }
});

test("the services are not told who is asking", async (t) => {
  let request;
  serve(t, { "api.crossref.org": (init) => { request = init; return new Response("{}", { status: 404 }); } });
  await lookUpPublication(doi);
  assert.deepEqual(request.headers, { "user-agent": "publication-metadata-lookup/1.0" });
  assert.equal(request.redirect, "manual");
});
