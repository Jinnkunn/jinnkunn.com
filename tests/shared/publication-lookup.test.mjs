import assert from "node:assert/strict";
import test from "node:test";

import { parsePaperId } from "../../lib/shared/publication-lookup.ts";

test("a DOI is found however it was copied", () => {
  const id = "10.1145/3442188.3445922";
  for (const pasted of [
    id,
    ` doi:${id}. `,
    `https://doi.org/${id}`,
    `https://doi.org/${id.replace("/", "%2F")}`,
    `https://dl.acm.org/doi/pdf/${id}?download=true`,
    `Bender et al. 2021. In FAccT '21. https://doi.org/${id}`,
  ]) assert.deepEqual(parsePaperId(pasted), { kind: "doi", id }, pasted);

  assert.equal(parsePaperId("https://link.springer.com/content/pdf/10.1007/978-3-031-78122-3_7.pdf").id, "10.1007/978-3-031-78122-3_7");
  assert.equal(parsePaperId("https://www.frontiersin.org/articles/10.3389/frai.2020.00001/full").id, "10.3389/frai.2020.00001");
  assert.equal(parsePaperId("10.1016/S0140-6736(20)30183-5").id, "10.1016/S0140-6736(20)30183-5");
  // The end of this DOI could pass for an arXiv ID.
  assert.deepEqual(parsePaperId("10.1109/MDM52706.2021.00045"), { kind: "doi", id: "10.1109/MDM52706.2021.00045" });
});

test("an arXiv paper is found by ID, link or arXiv's own DOI", () => {
  for (const pasted of [
    "2602.02863",
    "arXiv: 2602.02863v2",
    "arXiv:2602.02863v1 [cs.AI] 2 Feb 2026",
    "https://www.arxiv.org/abs/2602.02863v3",
    "https://arxiv.org/pdf/2602.02863v1.pdf",
    "arxiv.org/html/2602.02863v1#S1",
    "10.48550/arXiv.2602.02863",
    "https://doi.org/10.48550/ARXIV.2602.02863",
  ]) assert.deepEqual(parsePaperId(pasted), { kind: "arxiv", id: "2602.02863" }, pasted);
  assert.deepEqual(parsePaperId("https://arxiv.org/abs/1412.6980v9"), { kind: "arxiv", id: "1412.6980" });
});

test("text without a usable identifier is refused", () => {
  for (const pasted of [
    "",
    "10.1145",
    "2602.123",
    "2602.0286",
    "https://arxiv.org/abs/2602.0286v1",
    "1412.69801",
    "2613.12345",
    "2602.1234567",
    "10.48550/arXiv.2613.00001",
    "https://aclanthology.org/2026.findings-acl.2055/",
    "RevGuard: Transactional, Version-Bound Contracts for LLM Document Editing",
  ]) assert.equal(parsePaperId(pasted), null, pasted);
});
