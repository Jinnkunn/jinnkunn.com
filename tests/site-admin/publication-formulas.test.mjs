// KaTeX prints a formula that it cannot read in red instead of failing, so a
// broken one gets published unnoticed. The review before publishing lists them.

import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToReadableStream } from "react-dom/server";

import { assertPublicationReady, publicationValidation } from "../../lib/shared/publication-validation.ts";
import { readPublicationSnapshot } from "../../scripts/_lib/publication-snapshot-files.mjs";
import { importComponentModule } from "../helpers/component-hooks.mjs";

const { compilePostMdx } = await importComponentModule("lib/posts/compile.ts");
const { postMdxComponents } = await importComponentModule("components/posts-mdx/components.tsx");

const tex = String.raw;
const post = (body, draft = false) => `---\ntitle: "Costs $5 & $\\\\foo$"\ndate: 2026-10-24\ndraft: ${draft}\n---\n\n${body}\n`;
const validate = (body, draft) => publicationValidation({ "posts/test.mdx": post(body, draft) });
const messages = (body) => validate(body).warnings.map((issue) => issue.message);

/** How many formulas the public page shows in red. */
async function redFormulas(source) {
  const { Content } = await compilePostMdx(source);
  const stream = await renderToReadableStream(createElement(Content, { components: postMdxComponents }));
  await stream.allReady;
  const html = await new Response(stream).text();
  return html.split('<span class="katex').filter((part) => /^-error"|color:#cc0000/.test(part)).length;
}

const OWN_LINES = "In Source mode, put $$ on a line of its own above and below it.";
const TYPING = "Check it for typing mistakes, such as a missing }.";
const ALIGN = tex`\begin{align}
a &= b \\
c &= d
\end{align}`;

test("a formula that swallows the rest of its post is one warning and does not block", () => {
  const sources = { "posts/test.mdx": post(`Before\n\n$$${ALIGN}$$\n\n## Conclusion\n\nThe text after $x$ was shown in red.`) };
  const { blockers, warnings } = publicationValidation(sources);
  assert.deepEqual(blockers, []);
  assert.deepEqual(warnings, [{
    path: "posts/test.mdx", hidden: false, field: "body",
    message: tex`This formula will not display correctly: “\begin{align} a &= b \\ c &= d \end{align}$$ ## Conclusion…”. ${OWN_LINES}`,
  }]);
  assert.doesNotThrow(() => assertPublicationReady({ sources }));
});

test("what a page shows in red is reported, with a way to fix it", async (t) => {
  for (const [name, body, excerpt, advice] of [
    ["$$ behind the last line", `$$\n${ALIGN}$$`, tex`\begin{align} a &= b \\ c &= d \end{align}`, OWN_LINES],
    ["align within a sentence", tex`We have $$\begin{align} a &= b \end{align}$$ here.`, tex`\begin{align} a &= b \end{align}`, OWN_LINES],
    ["block with a missing brace", "$$\n\\frac{1}{2\n$$", tex`\frac{1}{2`, TYPING],
    ["missing brace in a table", tex`| Share |
| --- |
| $\frac{1}{2$ |`, tex`\frac{1}{2`, TYPING],
    ["code block for formulas", "```math\n\\frac{1}{2\n```", tex`\frac{1}{2`, TYPING],
    ["unknown command", tex`- Take $\foo{x}$.`, tex`\foo{x}`, tex`“\foo” is misspelled or not supported here.`],
    ["unknown environment", "$$\n\\begin{foo}\na\n\\end{foo}\n$$", tex`\begin{foo} a \end{foo}`, "“foo” is misspelled or not supported here."],
    ["prices", "It costs $5 & then $10.", "5 & then", tex`Check it for typing mistakes, or write \$ in Source mode if you mean a dollar sign.`],
  ]) await t.test(name, async () => {
    assert.deepEqual(messages(body), [`This formula will not display correctly: “${excerpt}”. ${advice}`]);
    assert.equal(await redFormulas(post(body)), 1);
  });
});

test("correct formulas, code, comments and prices are not reported", async (t) => {
  for (const [name, body] of [
    ["align between $$ lines", `Before\n\n$$\n${ALIGN}\n$$\n\nAfter`],
    ["windows line ends", `$$\n${ALIGN}\n$$\n\nAfter`.replaceAll("\n", "\r\n")],
    ["empty line in a formula", "$$\na\n\nb\n$$  \n\nAfter"],
    ["formula in a list and a quote", "- Item\n\n  $$\n  a = b\n  $$\n\n> $$\n> a = b\n>\n> c\n> $$"],
    ["formula on one line", "$$E = mc^2$$ and $E$"],
    ["code", "Run `echo $PATH_{ $HOME` or:\n\n```sh\necho $PATH ^ $HOME_{\n```"],
    ["comment", tex`{/* $\foo$ */}`],
    ["prices", "It costs $5 and then $10."],
    ["escaped prices", tex`It costs \$5 & then \$10.`],
  ]) await t.test(name, async () => {
    assert.deepEqual(messages(body), []);
    assert.equal(await redFormulas(post(body)), 0);
  });
});

test("a misplaced $$ is reported even if KaTeX can read what is left", async () => {
  // The page drops the first line of one formula and takes a paragraph into the other.
  for (const [body, excerpt] of [
    ["$$E = mc^2\n$$\n\nAfter", "E = mc^2"],
    ["$$\nE = mc^2\n\nA paragraph.", "E = mc^2 A paragraph."],
  ]) {
    assert.deepEqual(messages(body), [`This formula will not display correctly: “${excerpt}”. ${OWN_LINES}`]);
    assert.equal(await redFormulas(post(body)), 0);
  }
  assert.deepEqual(messages("$$\nE = mc^2\n\n"), [], "nothing follows the open formula, so the page is fine");
});

test("a formula that swallows a closing tag is reported although MDX cannot read the post", async () => {
  const body = "<Callout>\n\n$$\na = b\n\n</Callout>";
  await assert.rejects(redFormulas(post(body)), /closing tag/);
  assert.deepEqual(messages(body), [`This formula will not display correctly: “a = b </Callout>”. ${OWN_LINES}`]);
});

test("a formula in a hidden draft counts among the draft warnings", () => {
  const { blockers, warnings } = validate(tex`$\foo$`, true);
  assert.deepEqual(blockers, []);
  assert.deepEqual(warnings.map(({ path, hidden }) => [path, hidden]), [["posts/test.mdx", true]]);
});

test("Home, pages, collections and abstracts are read too, and an entry is named", () => {
  const broken = tex`We bound $\frac{1}{2$.`;
  const { blockers, warnings } = publicationValidation({
    "pages/test.mdx": post(broken),
    "home.json": JSON.stringify({ title: "Home", bodyMdx: broken }),
    "components/news.mdx": `<NewsEntry entryId="news-a" date="2026-10-24">\n${broken}\n</NewsEntry>`,
    "components/teaching.mdx": `<TeachingEntry entryId="teaching-a" term="2026/27 Fall Term" courseCode="CSCI1000">\n${broken}\n</TeachingEntry>`,
    "components/works.mdx": `<WorksEntry entryId="works-a" category="recent" role="Intern" period="Nov 2025 - Now">\n${broken}\n</WorksEntry>`,
    "components/publications.mdx": `<PublicationsEntry data='${JSON.stringify({ entryId: "paper-a", title: "Paper", year: "2026", labels: [], abstract: `It costs $5 & then $10.\n\n${broken}` })}' />`,
  });
  assert.deepEqual(blockers, []);
  assert.deepEqual(warnings.map(({ path, entryId, field }) => [path, entryId, field]), [
    ["pages/test.mdx", undefined, "body"],
    ["home.json", undefined, "bodyMdx"],
    ["components/news.mdx", "news-a", "body"],
    ["components/teaching.mdx", "teaching-a", "body"],
    ["components/works.mdx", "works-a", "body"],
    ["components/publications.mdx", "paper-a", "abstract"],
  ]);
  assert.deepEqual([...new Set(warnings.map((issue) => issue.message))], [tex`This formula will not display correctly: “\frac{1}{2”. ${TYPING}`]);
});

test("the site's own content has no warning that its pages do not confirm", async () => {
  const { sources } = readPublicationSnapshot(process.cwd());
  const { warnings } = publicationValidation(sources);
  for (const [path, source] of Object.entries(sources)) {
    const count = warnings.filter((issue) => issue.path === path && !issue.hidden).length;
    assert.equal(count, path.startsWith("posts/") ? await redFormulas(source) : 0, path);
  }
});
