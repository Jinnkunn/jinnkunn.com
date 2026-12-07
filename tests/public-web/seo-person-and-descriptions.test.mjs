import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { extractDescriptionFromBody } from "../../packages/content-core/src/mdx-description.ts";
import { parsePageFile } from "../../lib/pages/meta.ts";
import { parsePostFile } from "../../lib/posts/meta.ts";
import { buildPageMetadata } from "../../lib/seo/metadata.ts";
import { extractProfileLinks } from "../../lib/seo/profile-links.ts";
import {
  buildBlogPostStructuredData,
  buildHomeStructuredData,
} from "../../lib/seo/structured-data.ts";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const read = (rel) => fs.readFileSync(path.join(repoRoot, rel), "utf8");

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

test("description: a bar of profile links is skipped, not used as the summary", () => {
  const body = [
    "**<span data-link-style=\"icon\">[Google Scholar](https://scholar.google.ca/x)</span> | <span>[ORCID](https://orcid.org/x)</span> | [GitHub](https://github.com/x)**",
    "",
    "<PublicationsBlock />",
  ].join("\n");
  assert.equal(extractDescriptionFromBody(body), null);
});

test("description: emphasis markers never leak into the text", () => {
  const body = "**Bold lead** and *italic* words in a paragraph that is long enough to describe the page.";
  assert.equal(
    extractDescriptionFromBody(body),
    "Bold lead and italic words in a paragraph that is long enough to describe the page.",
  );
});

test("description: prose with a few inline links is still a description", () => {
  const body = "I study [explainable AI](https://example.com/xai) and [visualization](https://example.com/vis) at Dalhousie University.";
  assert.equal(
    extractDescriptionFromBody(body),
    "I study explainable AI and visualization at Dalhousie University.",
  );
});

test("description: images, headings and list markers are stripped; explicit wins", () => {
  assert.equal(
    extractDescriptionFromBody("![Portrait](https://cdn.example.com/p.png)\n\n## A heading that is definitely long enough to be picked up here"),
    "A heading that is definitely long enough to be picked up here",
  );
  assert.equal(extractDescriptionFromBody("anything", "  Explicit.  "), "Explicit.");
});

// Content is released from the site-admin database, not this checkout, so the
// content-reading test below checks only invariants of the extractor.
test("description: every page and post in content/ yields clean text", () => {
  for (const [dir, parse] of [["content/pages", parsePageFile], ["content/posts", parsePostFile]]) {
    for (const file of fs.readdirSync(path.join(repoRoot, dir)).filter((f) => f.endsWith(".mdx"))) {
      const { entry } = parse(file.replace(/\.mdx$/, ""), read(`${dir}/${file}`), { allowIncomplete: true });
      if (!entry.description) continue;
      assert.doesNotMatch(entry.description, /\*\*|\]\(|<\/?[a-z]/i, `${dir}/${file}: ${entry.description}`);
      assert.doesNotMatch(entry.description, /^[\s|*#>-]/, `${dir}/${file}: ${entry.description}`);
    }
  }
});

test("profile links: only person profiles qualify, normalized and de-duplicated", () => {
  const links = extractProfileLinks([
    "[Scholar](https://scholar.google.ca/citations?user=mKiJ_0EAAAAJ&hl=en) [ORCID](https://orcid.org/0009-0004-5792-2097)",
    "[LinkedIn](https://www.linkedin.com/in/jinnkunn/) [X](https://x.com/_jinnkunn) [GitHub](https://github.com/Jinnkunn)",
    '<a href="https://www.researchgate.net/profile/Jinkun-Chen-4">RG</a> https://www.semanticscholar.org/author/Jinkun-Chen/2282086065',
    // Not profiles: a paper, a repo, a status, someone else's site, a duplicate.
    "https://arxiv.org/abs/2510.13982 https://github.com/Jinnkunn/jinnkunn.com https://x.com/_jinnkunn/status/1 https://web.cs.dal.ca/~vlado/",
    "[again](https://orcid.org/0009-0004-5792-2097/)",
  ]);
  assert.deepEqual(links, [
    "https://scholar.google.ca/citations?user=mKiJ_0EAAAAJ",
    "https://orcid.org/0009-0004-5792-2097",
    "https://www.linkedin.com/in/jinnkunn",
    "https://x.com/_jinnkunn",
    "https://github.com/Jinnkunn",
    "https://www.researchgate.net/profile/Jinkun-Chen-4",
    "https://www.semanticscholar.org/author/Jinkun-Chen/2282086065",
  ]);
});

test("person structured data: sameAs and portrait image, omitted sameAs when empty", () => {
  const [person] = buildHomeStructuredData(cfg, { sameAs: ["https://orcid.org/0009-0004-5792-2097", "http://insecure.example"] });
  assert.equal(person["@type"], "Person");
  assert.deepEqual(person.sameAs, ["https://orcid.org/0009-0004-5792-2097"]);
  assert.match(person.image, /^https?:\/\/[^/]+\/assets\/profile\.png$/);
  const [bare] = buildHomeStructuredData(cfg);
  assert.equal("sameAs" in bare, false);
});

test("blog posting structured data uses the same article image as Open Graph", () => {
  const { frontmatter } = parsePostFile("x", [
    "---",
    "title: An example article",
    "date: 2025-06-17",
    "cover: /assets/article-cover.png",
    "ogImage: /assets/article-social.png",
    "---",
    "Article text.",
  ].join("\n"));
  const input = {
    slug: "x", pathname: "/blog/x", type: "article", title: frontmatter.title, description: "",
  };
  const overriddenCfg = { ...cfg, seo: { ...cfg.seo, pageOverrides: { "/blog/x": { ogImage: "/assets/override.png" } } } };
  for (const [settings, articleImages, expected] of [
    [overriddenCfg, frontmatter, "/assets/override.png"],
    [cfg, frontmatter, "/assets/article-social.png"],
    [cfg, { cover: frontmatter.cover }, "/assets/article-cover.png"],
  ]) {
    const metadata = buildPageMetadata({ ...input, cfg: settings, articleImages });
    const article = buildBlogPostStructuredData(settings, { ...input, articleImages }).find((obj) => obj["@type"] === "BlogPosting");
    assert.equal(metadata.openGraph.images[0].url, expected);
    assert.equal(article.image, new URL(expected, metadata.metadataBase).href);
  }
});

test("blog posting omits the article image when only the site portrait is configured", () => {
  const data = buildBlogPostStructuredData(cfg, { slug: "x", title: "X", description: "D" });
  const person = data.find((obj) => obj["@type"] === "Person");
  const article = data.find((obj) => obj["@type"] === "BlogPosting");
  assert.match(person.image, /\/assets\/profile\.png$/);
  assert.equal("image" in article, false);
});
