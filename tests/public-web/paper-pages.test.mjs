// The list on /publications and the page of each paper, rendered from the
// components visitors get.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { parse } from "parse5";
import { renderToReadableStream } from "react-dom/server";

import { buildContentIndexes } from "../../scripts/build/prebuild.mjs";
import { importComponentModule } from "../helpers/component-hooks.mjs";

const list = await importComponentModule("app/(classic)/publications/page.tsx");
const pages = await importComponentModule("app/(classic)/[...slug]/page.tsx");
const { publicationAnchorId } = await importComponentModule("lib/shared/publication-identity.ts");

const REVGUARD = {
  entryId: "legacy-0123456789abcdef",
  title: "RevGuard: Transactional Code Review",
  year: "2026",
  url: "https://arxiv.org/abs/2601.00001",
  arxivUrl: "https://arxiv.org/abs/2601.00001",
  labels: ["conference"],
  venues: [{ type: "conference", text: "Findings of Testing" }],
  authorsRich: [{ name: "X. Yu", isSelf: false }, { name: "J. Chen", isSelf: true }],
};
const DRIFT = {
  entryId: "drift",
  title: "Measuring Drift in Long Conversations",
  year: "2025",
  labels: ["preprint"],
  authorsRich: [{ name: "J. Chen", isSelf: true }],
};

let saved = Date.now() / 1000;

/** Content with these papers, which the pages are then built from. */
function useContent(t, papers, { frontmatter = "", protect = [], written = {}, posts = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "paper-pages-"));
  const cwd = process.cwd();
  t.after(() => {
    process.chdir(cwd);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const write = (file, content) => {
    const target = path.join(root, "content", file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    // JSON files are cached by modification time.
    fs.utimesSync(target, (saved += 10), saved);
  };
  write("components/publications.mdx", JSON.stringify({
    version: 1, kind: "publications", frontmatter: '---\ntitle: "Publications"\n---', entries: papers,
  }));
  write("pages/publications.mdx", `---\ntitle: Publications\n${frontmatter}---\n\n<PublicationsBlock />\n`);
  write("filesystem/protected-routes.json", JSON.stringify(
    protect.map((route) => ({ id: route, path: route, mode: "exact", token: "test", auth: "password" })),
  ));
  for (const [slug, source] of Object.entries(written)) write(`pages/${slug}.mdx`, source);
  for (const [slug, source] of Object.entries(posts)) write(`posts/${slug}.mdx`, source);
  process.chdir(root);
}

const props = (route) => ({ params: Promise.resolve({ slug: route.slice(1).split("/") }) });

async function visit(route) {
  const element = await (route === "/publications" ? list.default() : pages.default(props(route)));
  const stream = await renderToReadableStream(element);
  await stream.allReady;
  return parse(await new Response(stream).text());
}

/** Every address under /publications/ that gets a page. */
async function builtPages() {
  const params = await pages.generateStaticParams();
  return params.map(({ slug }) => `/${slug.join("/")}`).filter((route) => route.startsWith("/publications/")).sort();
}

const attribute = (node, name) => node.attrs?.find((item) => item.name === name)?.value;
const descendants = (node) => (node.childNodes ?? []).flatMap((child) => [child, ...descendants(child)]);
const text = (node) => (node.nodeName === "#text" ? node.value : (node.childNodes ?? []).map(text).join(""));
const byTag = (node, ...tags) => descendants(node).filter(({ tagName }) => tags.includes(tagName));
const byClass = (node, name) =>
  descendants(node).filter((item) => (attribute(item, "class") ?? "").split(/\s+/).includes(name));
const texts = (nodes) => nodes.map((node) => text(node).trim());
/** The parts below the title, in the order a reader meets them. */
const lines = (page) => texts(byClass(page, "pub-details").flatMap(({ childNodes }) => childNodes));

function isVisible(node) {
  for (let current = node; current; current = current.parentNode) {
    if (attribute(current, "hidden") !== undefined || attribute(current, "aria-hidden") === "true") return false;
    if (/(?:^|\s)closed(?:\s|$)/.test(attribute(current, "class") ?? "") || current.tagName === "details") return false;
  }
  return true;
}

function authorNames(count, self) {
  return Array.from({ length: count }, (_, index) => ({ name: `Author ${index + 1}`, isSelf: index + 1 === self }));
}

test("paper list: shows the authors without a click and links every title to the paper's page", async (t) => {
  useContent(t, [REVGUARD, DRIFT]);
  const rows = byClass(await visit("/publications"), "pub-entry");
  assert.deepEqual(rows.map((row) => {
    const [title] = byClass(row, "pub-title-link");
    const [authors] = byClass(row, "pub-authors");
    assert.ok(isVisible(authors), "authors are not folded away");
    return { title: text(title), href: attribute(title, "href"), authors: text(authors), anchor: attribute(row, "id") };
  }), [
    { title: REVGUARD.title, href: "/publications/revguard", authors: "X. Yu, J. Chen", anchor: publicationAnchorId(REVGUARD.entryId) },
    { title: DRIFT.title, href: "/publications/measuring-drift-in-long-conversations", authors: "J. Chen", anchor: publicationAnchorId(DRIFT.entryId) },
  ]);
  const [authors] = byClass(rows[0], "pub-authors");
  assert.deepEqual(texts(byTag(authors, "strong")), ["J. Chen"], "the owner's name stands out");
  assert.deepEqual(rows.flatMap((row) => byTag(row, "button")).filter(isVisible), [], "nothing has to be opened");
  assert.deepEqual(rows.flatMap((row) => byTag(row, "details")), [], "a paper without an abstract has a bullet, not a triangle");
});

test("paper list: a long author list is shortened but always names the owner", async (t) => {
  const paper = (entryId, authorsRich) => ({ ...DRIFT, entryId, title: `Paper ${entryId}`, authorsRich });
  useContent(t, [
    paper("late", authorNames(30, 20)),
    paper("early", authorNames(30, 3)),
    paper("next", authorNames(13, 9)),
    paper("short", authorNames(12, 12)),
    paper("unmarked", authorNames(30, 0)),
  ]);
  const everyone = (count) => authorNames(count).map(({ name }) => name).join(", ");
  const firstEight = everyone(8);
  const rows = byClass(await visit("/publications"), "pub-entry");
  assert.deepEqual(rows.map((row) => text(byClass(row, "pub-authors")[0])), [
    `${firstEight}, … Author 20, and 21 more`,
    `${firstEight}, and 22 more`,
    `${everyone(9)}, and 4 more`,
    everyone(12),
    everyone(30),
  ]);
  const [more] = byTag(byClass(rows[0], "pub-authors")[0], "a");
  assert.equal(attribute(more, "href"), "/publications/paper-late");
  assert.equal(text(byClass(await visit("/publications/paper-late"), "pub-authors")[0]), everyone(30), "the page names everyone");
});

test("paper page: made from the entry, with nothing to write", async (t) => {
  useContent(t, [REVGUARD]);
  assert.deepEqual(await builtPages(), ["/publications/revguard"]);
  const page = await visit("/publications/revguard");
  assert.deepEqual(texts(byTag(page, "h1")), [REVGUARD.title]);
  assert.deepEqual(texts(byClass(page, "notion-breadcrumb__title")), ["Home", "Publications", REVGUARD.title]);
  assert.deepEqual(lines(page), ["X. Yu, J. Chen", "Findings of Testing · 2026", "arXivBibTeX"]);
  const [cite] = byClass(page, "pub-cite");
  assert.match(attribute(cite, "data-bibtex"), /^@inproceedings\{yu2026revguard,/);

  const metadata = await pages.generateMetadata(props("/publications/revguard"));
  assert.equal(metadata.description, "X. Yu, J. Chen. Findings of Testing, 2026.");
  assert.equal(new URL(metadata.alternates.canonical, "https://site.test").pathname, "/publications/revguard");
  assert.equal(metadata.other.citation_title, REVGUARD.title);
  assert.deepEqual(metadata.other.citation_author, ["X. Yu", "J. Chen"]);
  const [data] = byTag(page, "script").map((script) => JSON.parse(text(script)));
  assert.ok(data.some((node) => node["@type"] === "ScholarlyArticle" && node.name === REVGUARD.title));
});

test("paper page: shows the abstract with its formulas and links, and the list keeps it folded away", async (t) => {
  const abstract = "It costs $5 and <b>saves</b> $O(n^2)$ steps,\nabout $\\sim$2, for $10-$20.\n\n \nCode: https://code.test/revguard.";
  useContent(t, [{ ...REVGUARD, abstract, slidesUrl: "https://files.test/revguard.pdf" }]);
  const page = await visit("/publications/revguard");
  assert.deepEqual(texts(byTag(page, "h2")), ["Abstract"]);
  const [section] = byClass(page, "mdx-post__body");
  const [first, second, ...others] = byTag(section, "p");
  assert.deepEqual(others, []);
  assert.match(text(first), /^It costs \$5 and <b>saves<\/b> .+ steps,\nabout .+2, for \$10-\$20\.$/s);
  assert.deepEqual(texts(byTag(first, "annotation")), ["O(n^2)", "\\sim"], "formulas are typeset, prices are not");
  assert.equal(text(second), "Code: https://code.test/revguard.");
  assert.deepEqual(byTag(second, "a").map((link) => attribute(link, "href")), ["https://code.test/revguard"]);
  assert.equal(lines(page).at(-1), "arXivSlidesBibTeX");

  const [data] = byTag(page, "script").map((script) => JSON.parse(text(script)));
  const article = data.find((node) => node["@type"] === "ScholarlyArticle");
  assert.equal(article.abstract, abstract);
  assert.deepEqual(article.sameAs, [REVGUARD.arxivUrl], "the slides are not the paper");
  assert.equal(
    (await pages.generateMetadata(props("/publications/revguard"))).description,
    "It costs $5 and <b>saves</b> $O(n^2)$ steps, about $\\sim$2, for $10-$20. Code: https://code.test/revguard.",
    "search results show the abstract",
  );

  const [row] = byClass(await visit("/publications"), "pub-entry");
  assert.equal(lines(row).at(-1), "arXivSlidesBibTeX");
  const [fold] = byTag(row, "details");
  assert.equal(attribute(fold, "open"), undefined);
  assert.equal(attribute(byTag(fold, "summary")[0], "aria-label"), `Abstract of ${REVGUARD.title}`);
  assert.deepEqual(byTag(fold, "p").map(text), [first, second].map(text), "the text from the paper's page");
});

test("paper page: a long abstract is cut after a word for search results", async (t) => {
  useContent(t, [{ ...REVGUARD, abstract: `${"Reviews of code take time. ".repeat(20)}End.` }]);
  const { description, openGraph } = await pages.generateMetadata(props("/publications/revguard"));
  assert.match(description, /^(?:Reviews of code take time\. ){7}Reviews of…$/);
  assert.equal(openGraph.description, description);
});

test("paper page: names the posts that link to the paper, newest first", async (t) => {
  const post = (date, body, frontmatter = "") => `---\ntitle: Post of ${date}\ndate: ${date}\n${frontmatter}---\n\n${body}\n`;
  const link = "See [RevGuard](/publications/revguard).";
  useContent(t, [REVGUARD, DRIFT], {
    protect: ["/blog/protected"],
    posts: {
      older: post("2026-01-02", link),
      newer: post("2026-03-04", "See [the preprint](https://arxiv.org/pdf/2601.00001v2)."),
      unrelated: post("2026-03-05", "RevGuard is a review tool."),
      unfinished: post("2026-03-06", link, "draft: true\n"),
      protected: post("2026-03-07", link),
    },
  });
  const page = await visit("/publications/revguard");
  const [posts] = byTag(page, "nav").filter((nav) => attribute(nav, "aria-labelledby") === "paper-posts");
  assert.deepEqual(texts(byTag(posts, "h2")), ["From the blog"]);
  assert.deepEqual(byTag(posts, "a").map((item) => [text(item), attribute(item, "href")]), [
    ["Post of 2026-03-04", "/blog/newer"],
    ["Post of 2026-01-02", "/blog/older"],
  ]);
  assert.doesNotMatch(text(await visit("/publications/measuring-drift-in-long-conversations")), /From the blog/);
});

test("paper page: a formula with a mistake in it does not break the page", async (t) => {
  useContent(t, [{ ...REVGUARD, abstract: String.raw`We bound $\frac{1$ from below.` }]);
  assert.match(text(byClass(await visit("/publications/revguard"), "mdx-post__body")[0]), /We bound .*\\frac\{1.* from below\./s);
});

test("paper page: what is not known leaves no empty line or heading behind", async (t) => {
  // "2023 and Before" is a heading of the list, not the year of the paper.
  useContent(t, [{ entryId: "bare", title: "A Bare Record", year: "2023 and Before", labels: [], abstract: " \n\n " }]);
  const page = await visit("/publications/a-bare-record");
  assert.deepEqual(lines(page), ["BibTeX"]);
  assert.deepEqual(byTag(page, "h2", "h3", "h4", "h5", "h6"), []);
  assert.deepEqual([...byClass(page, "mdx-post__meta"), ...byClass(page, "mdx-post__body")], []);
  assert.doesNotMatch(text(page), /undefined|null|2023/);
  const { other } = await pages.generateMetadata(props("/publications/a-bare-record"));
  assert.deepEqual(other, { citation_title: "A Bare Record" });
});

test("paper page: a page written by hand supplies the text and keeps its address", async (t) => {
  useContent(t, [REVGUARD, { ...DRIFT, abstract: "We measure drift." }], {
    written: { "publications/my-review-tool": `---\ntitle: "${REVGUARD.title}"\nupdated: 2026-07-02\n---\n\nWritten by hand.\n` },
    posts: { review: "---\ntitle: On reviews\ndate: 2026-07-03\n---\n\n[The paper](/publications/my-review-tool)\n" },
  });
  assert.deepEqual(await builtPages(), [
    "/publications/measuring-drift-in-long-conversations", "/publications/my-review-tool", "/publications/revguard",
  ]);
  const [row] = byClass(await visit("/publications"), "pub-entry");
  assert.equal(attribute(byClass(row, "pub-title-link")[0], "href"), "/publications/my-review-tool");

  // The paper's own address shows the same page and names the main one.
  for (const route of ["/publications/my-review-tool", "/publications/revguard"]) {
    const page = await visit(route);
    assert.deepEqual(texts(byClass(page, "mdx-post__body")), ["Written by hand."], route);
    assert.equal(lines(page)[0], "X. Yu, J. Chen", route);
    assert.match(text(page), /Written by hand\.\s*From the blogOn reviews/, route);
    const { alternates } = await pages.generateMetadata(props(route));
    assert.equal(new URL(alternates.canonical, "https://site.test").pathname, "/publications/my-review-tool", route);
  }
  const { routes } = buildContentIndexes();
  assert.deepEqual(routes.filter(({ routePath }) => !routePath.startsWith("/blog")).map(({ routePath, kind }) => [routePath, kind]), [
    ["/publications", "page"],
    ["/publications/measuring-drift-in-long-conversations", "paper"],
    ["/publications/my-review-tool", "page"],
  ]);
});

test("paper page: a written page at the paper's address replaces the generated one, a draft does not", async (t) => {
  const source = (frontmatter) => `---\ntitle: Notes on a review tool\n${frontmatter}---\n\nWritten by hand.\n`;
  await t.test("published", async (t) => {
    useContent(t, [REVGUARD], { written: { "publications/revguard": source("") } });
    const page = await visit("/publications/revguard");
    assert.deepEqual(texts(byTag(page, "h1")), ["Notes on a review tool"]);
    assert.deepEqual(texts(byClass(page, "mdx-post__body")), ["Written by hand."]);
    assert.equal(lines(page)[0], "X. Yu, J. Chen");
  });
  await t.test("draft", async (t) => {
    useContent(t, [REVGUARD], { written: { "publications/revguard": source("draft: true\n") } });
    assert.deepEqual(await builtPages(), ["/publications/revguard"]);
    const page = await visit("/publications/revguard");
    assert.deepEqual(texts(byTag(page, "h1")), [REVGUARD.title]);
    assert.doesNotMatch(text(page), /Written by hand|Notes on a review tool/);
    // One row for the address, or it would count as a draft that leaked.
    const { routes, searchIndex } = buildContentIndexes();
    assert.deepEqual(routes.filter(({ routePath }) => routePath === "/publications/revguard").map(({ kind, draft }) => [kind, draft]), [["paper", false]]);
    assert.doesNotMatch(JSON.stringify({ routes, searchIndex }), /Written by hand|Notes on a review tool/);
  });
});

test("paper page: none while /publications is a draft or protected", async (t) => {
  for (const [name, options] of [["draft", { frontmatter: "draft: true\n" }], ["protected", { protect: ["/publications"] }]]) {
    await t.test(name, async (t) => {
      useContent(t, [REVGUARD, DRIFT], options);
      assert.deepEqual(await builtPages(), []);
      await assert.rejects(visit("/publications/revguard"), /404/);
      const { routes, searchIndex } = buildContentIndexes();
      assert.deepEqual(routes.filter(({ routePath }) => routePath !== "/publications"), []);
      assert.doesNotMatch(JSON.stringify(searchIndex), /RevGuard|revguard/);
    });
  }
});

test("paper page: a protected address gets no public page, and nothing leads there", async (t) => {
  const page = `---\ntitle: "${REVGUARD.title}"\n---\n\nFor reviewers only.\n`;
  await t.test("the paper's own address", async (t) => {
    useContent(t, [REVGUARD, DRIFT], { protect: ["/publications/revguard"] });
    assert.deepEqual(await builtPages(), ["/publications/measuring-drift-in-long-conversations"]);
    const [row] = byClass(await visit("/publications"), "pub-entry");
    assert.deepEqual(byClass(row, "pub-title-link"), []);
    assert.equal(text(byClass(row, "pub-title-text")[0]), REVGUARD.title);
  });
  await t.test("the address of a written page", async (t) => {
    useContent(t, [REVGUARD], { protect: ["/publications/for-reviewers"], written: { "publications/for-reviewers": page } });
    const [row] = byClass(await visit("/publications"), "pub-entry");
    assert.equal(attribute(byClass(row, "pub-title-link")[0], "href"), "/publications/revguard");
    assert.doesNotMatch(text(await visit("/publications/revguard")), /For reviewers only/);
    assert.doesNotMatch(JSON.stringify(buildContentIndexes().searchIndex), /For reviewers only|for-reviewers/);
  });
});

test("bio: leads to the pages of the papers it recommends, and describes the person", async (t) => {
  const reading = { ...DRIFT, entryId: "reading", title: "Explaining Models", arxivUrl: "https://arxiv.org/abs/2506.07517" };
  const written = { bio: "---\ntitle: BIO\ndescription: A researcher.\n---\n\nI study language models.\n" };
  const links = (page) => byTag(byClass(page, "bio-research-reading")[0], "a").map((link) => attribute(link, "href"));
  await t.test("public paper", async (t) => {
    useContent(t, [reading], { written });
    const page = await visit("/bio");
    assert.deepEqual(links(page), ["/publications/explaining-models"]);
    const [data] = byTag(page, "script").map((script) => JSON.parse(text(script)));
    const profile = data.find((node) => node["@type"] === "ProfilePage");
    assert.equal(new URL(profile.url).pathname, "/bio");
    assert.equal(profile.mainEntity.description, "A researcher.");
  });
  await t.test("paper whose page is protected", async (t) => {
    useContent(t, [reading], { written, protect: ["/publications/explaining-models"] });
    assert.deepEqual(links(await visit("/bio")), [`/publications#${publicationAnchorId("reading")}`]);
  });
});

// Releases run this against the content they ship.
test("paper page: list, build, search and route list agree on the site's own papers", async () => {
  const { routes, searchIndex } = buildContentIndexes();
  const listed = byClass(await visit("/publications"), "pub-title-link").map((link) => attribute(link, "href")).sort();
  assert.equal(new Set(listed).size, listed.length, "no two papers share an address");
  const built = await builtPages();
  for (const route of listed) assert.ok(built.includes(route), `${route} is linked but not built`);
  const found = searchIndex.flatMap(({ publications = [] }) => publications.map(({ route }) => route)).filter(Boolean).sort();
  assert.deepEqual(found, listed);
  const known = new Map(routes.map((row) => [row.routePath, row]));
  assert.equal(known.size, routes.length, "one row per address");
  for (const route of listed) assert.deepEqual([known.get(route)?.draft, known.get(route)?.protected], [false, false], route);
});
