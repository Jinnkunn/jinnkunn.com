// When the HTML in the browser is not what React rendered, React reports an
// error and draws the whole page again. Two things cause that here: browsers
// move some elements, such as a <figure> inside a <p>, and React itself leaves
// some out, which it only mentions in the console.

import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { parseFragment, serialize } from "parse5";
import { createElement } from "react";
import { renderToReadableStream } from "react-dom/server";

import { importComponentModule } from "../helpers/component-hooks.mjs";

const { compilePostMdx } = await importComponentModule("lib/posts/compile.ts");
const { postMdxComponents } = await importComponentModule("components/posts-mdx/components.tsx");
const { withPreviewSources } = await importComponentModule("lib/posts/preview-context.ts");

async function render(source) {
  const { Content } = await compilePostMdx(source);
  const stream = await renderToReadableStream(createElement(Content, { components: postMdxComponents }));
  await stream.allReady;
  return new Response(stream).text();
}

const tags = (html) => html.match(/<\/?[a-z][a-z0-9-]*(?=(?:"[^"]*"|[^">])*>)/gi) ?? [];

test("browsers get every post the way React rendered it", async (t) => {
  const { mock: complaints } = t.mock.method(console, "error", () => {});
  for (const file of fs.readdirSync("content/posts")) {
    const source = fs.readFileSync(`content/posts/${file}`, "utf8");
    for (const [where, html] of [
      ["published", await render(source)],
      ["preview", await withPreviewSources({}, () => render(source))],
    ]) {
      assert.deepEqual(tags(serialize(parseFragment(html))), tags(html), `${file}, ${where}`);
      assert.deepEqual(complaints.calls.map((call) => call.arguments), [], `${file}, ${where}`);
    }
  }
});

test("a link written as a tag is the link that Markdown makes", async () => {
  for (const href of ["/works", "https://example.com/"]) {
    const [markdown, tag] = [`See [this page](${href}).`, `See <a href="${href}">this page</a>.`];
    const published = await render(markdown);
    assert.match(published, /<a [^>]*class="notion-link link"/);
    assert.equal(await render(tag), published);
    assert.equal(await withPreviewSources({}, () => render(tag)), published);
  }
});

test("an image that is drawn as a chart stands outside the paragraph", async () => {
  const image = (name) => `![Description](https://cdn.jinkunchen.com/blog/6/${name}.png)`;
  const html = await render(["Before", image("bucket_trends_gsm8k300_llama_greedy"), image("photo"), "After"].join("\n\n"));
  assert.match(html, /<p>Before<\/p>\s*<figure class="mdx-chart">.*<\/figure>\s*<p><img [^>]*photo\.png[^>]*\/><\/p>\s*<p>After<\/p>/s);
});
