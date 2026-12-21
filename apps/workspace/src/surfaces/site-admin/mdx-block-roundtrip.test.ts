import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { parseMdxBlocks, serializeMdxBlocks } from "./mdx-blocks";

const repoRoot = path.resolve(process.cwd(), "../..");

function readRepoFile(relativePath: string): string {
  return readFileSync(path.join(repoRoot, relativePath), "utf8");
}

function readHomeMdx(): string {
  const home = JSON.parse(readRepoFile("content/home.json")) as { bodyMdx?: string };
  return home.bodyMdx ?? "";
}

// Same legacy markup as an archived course page. Those pages can be password-
// protected and are never in this repository, so the words here are made up.
const LEGACY_COURSE_PAGE = `<span className="notion-heading__anchor" />
<h1 className="notion-heading notion-semantic-string">Example Course</h1>

<hr />

<blockquote className="notion-quote">

<span className="highlighted-color color-gray">Example Term<br />Example Faculty<br />Example University</span>

</blockquote>

<details>

<summary><em><strong>Example toggle title</strong></em></summary>

<p className="notion-text notion-text__content notion-semantic-string"><span className="highlighted-color color-gray">Text before </span><span className="highlighted-background bg-yellow"><strong><a href="https://example.com/" className="notion-link link" target="_blank" rel="noopener noreferrer">a marked link</a></strong></span><span className="highlighted-color color-gray">, and text after it.</span></p>

<p className="notion-text notion-text__content notion-semantic-string"><span className="highlighted-color color-gray">A second paragraph inside the toggle.</span></p>

</details>

<hr />

<span className="notion-heading__anchor" />
<h2 className="notion-heading notion-semantic-string">Example Section</h2>

<p className="notion-text notion-text__content notion-semantic-string"><span className="highlighted-color color-gray">A paragraph (with brackets) — and a dash.</span></p>

<blockquote className="notion-quote">

<span className="highlighted-color color-gray">One line (with / punctuation).</span>

</blockquote>
`;

describe("content MDX block roundtrip contract", () => {
  const fixtures = [
    { name: "home", source: readHomeMdx },
    { name: "news page", source: () => readRepoFile("content/pages/news.mdx") },
    { name: "publications page", source: () => readRepoFile("content/pages/publications.mdx") },
    { name: "teaching page", source: () => readRepoFile("content/pages/teaching.mdx") },
    { name: "works page", source: () => readRepoFile("content/pages/works.mdx") },
    { name: "teaching archive page", source: () => readRepoFile("content/pages/teaching/archive.mdx") },
    { name: "legacy course page", source: () => LEGACY_COURSE_PAGE },
  ];

  for (const fixture of fixtures) {
    it(`keeps ${fixture.name} serialization idempotent`, () => {
      const first = serializeMdxBlocks(parseMdxBlocks(fixture.source()));
      const second = serializeMdxBlocks(parseMdxBlocks(first));
      expect(second).toBe(first);
    });
  }

  it("keeps inline spaces around bold/link/gray/icon-link boundaries", () => {
    const source =
      '<span data-color="gray">research primarily focuses on</span> **Explainable AI**, <span data-color="gray">and</span> **Visualization**, plus **<span data-link-style="icon">[blog](/blog)</span>**';
    const serialized = serializeMdxBlocks(parseMdxBlocks(source)).trimEnd();
    expect(serialized).toBe(source);
  });
});
