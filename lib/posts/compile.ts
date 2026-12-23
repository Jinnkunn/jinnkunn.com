import "server-only";

import type { ReactElement } from "react";
import { evaluate, type EvaluateOptions } from "@mdx-js/mdx";
import * as runtime from "react/jsx-runtime";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import rehypeKatex from "rehype-katex";
import rehypeSlug from "rehype-slug";
import rehypeAutolinkHeadings from "rehype-autolink-headings";
import type { MDXComponents } from "mdx/types";
import { collectPostHeadings, keepHeadingsBelowTitle, type PostHeading } from "./outline";
import { isPagePreview } from "./preview-context";
import { compactTeachingArchiveLinks } from "./teaching-archive";

type JsxNode = { name?: string | null; data?: { _mdxExplicitJsx?: boolean }; children?: JsxNode[] };

/** MDX gives only Markdown links to the link component. This does the same for a link
 * written as an <a> tag, so that all links of a page look and behave alike. */
function mapLinkTags(node: JsxNode) {
  if (node.name === "a") delete node.data?._mdxExplicitJsx;
  node.children?.forEach(mapLinkTags);
}

// Runtime MDX compile. We evaluate MDX during server render so Site Admin edits
// stored in D1 can land without a full site rebuild.
export async function compilePostMdx(source: string, { teachingPage = false } = {}): Promise<{
  Content: (props: { components?: MDXComponents }) => ReactElement;
  headings: PostHeading[];
}> {
  if (isPagePreview()) return (await import("./compile-preview")).compilePreviewMdx(source, { teachingPage });
  let headings: PostHeading[] = [];
  const options: EvaluateOptions = {
    ...runtime,
    // remark-frontmatter MUST run before any rendering plugin so the
    // `---` YAML block becomes a dedicated frontmatter AST node instead
    // of getting parsed as content. Without it, a frontmatter block
    // whose last pre-`---` line is plain text (no tags list, no blank
    // line) is interpreted as a setext H2 — we were leaking the whole
    // frontmatter into the rendered HTML.
    remarkPlugins: [[remarkFrontmatter, ["yaml"]], remarkGfm, remarkMath, ...(teachingPage ? [() => compactTeachingArchiveLinks] : [])],
    rehypePlugins: [
      () => keepHeadingsBelowTitle,
      rehypeSlug,
      () => (tree) => { headings = collectPostHeadings(tree); },
      [
        rehypeAutolinkHeadings,
        {
          behavior: "wrap",
          properties: {
            className: "notion-heading__anchor-link",
          },
        },
      ],
      [rehypeKatex, { strict: false, throwOnError: false }],
      () => (tree) => mapLinkTags(tree as JsxNode),
    ],
    development: false,
  };
  const mod = (await evaluate(source, options)) as unknown as {
    default: (props: { components?: MDXComponents }) => ReactElement;
  };
  return {
    Content: mod.default,
    headings,
  };
}
