// Finds formulas that the site cannot show. A page prints such a formula in red,
// as it was typed, and neither the build nor any other check fails because of it.

import { createProcessor } from "@mdx-js/mdx";
import katex from "katex";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import type { PluggableList } from "unified";
import {
  parseNewsComponentDraft, parseTeachingComponentDraft, parseWorksComponentDraft,
} from "../../app/site-admin/site-admin-structured-collection-model.ts";
import { readPublicationsDocument } from "../../packages/content-core/src/publications.ts";
import { abstractParagraphs } from "../publications/abstract.ts";
import type { ContentProblem } from "./content-inventory.ts";

type Passage = { field: string; entryId?: string; text: string };
type MarkdownNode = {
  type: string; value?: string; lang?: string | null; meta?: string | null; children?: MarkdownNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};

const EXCERPT_LENGTH = 60;
const MOVE_DOLLARS = "In Source mode, put $$ on a line of its own above and below it.";

// The syntax of lib/posts/compile.ts. A "$" in code, in a comment or in the
// frontmatter starts no formula on the page, so it must not start one here.
const remarkPlugins: PluggableList = [[remarkFrontmatter, ["yaml"]], remarkGfm, remarkMath];
const mdx = createProcessor({ remarkPlugins });
const markdown = createProcessor({ remarkPlugins, format: "md" });

function parse(text: string): MarkdownNode {
  try {
    return mdx.parse(text) as MarkdownNode;
  } catch {
    // A formula that does not end also takes in closing tags such as </Callout>,
    // and MDX then refuses the text. Plain Markdown still finds the formula.
    return markdown.parse(text) as MarkdownNode;
  }
}

/** What to do about a formula that KaTeX cannot read, or null if it can. */
function correction(value: string, displayMode: boolean): string | null {
  try {
    katex.renderToString(value, { displayMode, strict: false, throwOnError: true });
    return null;
  } catch (error) {
    const reason = error instanceof katex.ParseError ? error.rawMessage : "";
    const [, name] = /^(?:Undefined control sequence|No such environment): (.+)$/.exec(reason) ?? [];
    return name ? `“${name}” is misspelled or not supported here.` : "Check it for typing mistakes, such as a missing }.";
  }
}

function inlineCorrection(value: string): string | null {
  const advice = correction(value, false);
  // Some formulas, such as align, need lines of their own.
  if (advice && !correction(value, true)) return MOVE_DOLLARS;
  if (advice && !/[\\^_{}]/.test(value)) return "Check it for typing mistakes, or write \\$ in Source mode if you mean a dollar sign.";
  return advice;
}

function blockCorrection({ value = "", meta }: MarkdownNode, typed: string): string | null {
  const ends = /\n[ \t>]*\${2,}[ \t]*$/.test(typed);
  // KaTeX may well read what these mistakes leave. Yet the page drops the words behind
  // the opening $$, and a formula that does not end takes in the paragraphs after it.
  if (meta || (!ends && /\n\s*\n/.test(value.trim()))) return MOVE_DOLLARS;
  const advice = correction(value, true);
  return advice && (!ends || value.includes("$$")) ? MOVE_DOLLARS : advice;
}

function message(formula: string, advice: string | null): string[] {
  if (!advice) return [];
  const characters = Array.from(formula.replace(/\s+/g, " ").trim());
  const start = characters.slice(0, EXCERPT_LENGTH).join("");
  const excerpt = characters.length > EXCERPT_LENGTH ? `${start.replace(/ [^ ]*$/, "")}…` : start;
  return [`This formula will not display correctly: “${excerpt}”. ${advice}`];
}

function markdownMessages(text: string): string[] {
  // Reading a text takes far longer than this test, and most have no formula.
  if (!/\$|(?:```|~~~)\s*math\b/.test(text)) return [];
  const visit = (node: MarkdownNode): string[] => {
    const { type, value = "", position } = node;
    if (type === "inlineMath") return message(value, inlineCorrection(value));
    if (type === "code" && node.lang === "math") return message(value, correction(value, true));
    if (type === "math") {
      const typed = text.slice(position?.start.offset, position?.end.offset);
      return message(typed.replace(/^\$+|\$+\s*$/g, ""), blockCorrection(node, typed));
    }
    return node.children?.flatMap(visit) ?? [];
  };
  return visit(parse(text));
}

function abstractMessages(text: string): string[] {
  return abstractParagraphs(text).flat().flatMap(({ type, value }) =>
    type === "formula" ? message(value, correction(value, false)) : []);
}

/** The parts of a saved file that can have formulas on the site. */
function passages(path: string, source: string): Passage[] {
  if (/^(posts|pages)\/.+\.mdx$/.test(path)) return [{ field: "body", text: source }];
  const body = (entry: { id: string; body?: string }) => ({ field: "body", entryId: entry.id, text: entry.body ?? "" });
  switch (path) {
    case "home.json": return [{ field: "bodyMdx", text: String(JSON.parse(source).bodyMdx ?? "") }];
    case "components/news.mdx": return parseNewsComponentDraft(source).items.flatMap((item) => item.type === "entry" ? [body(item)] : []);
    case "components/teaching.mdx": return parseTeachingComponentDraft(source).items.map(body);
    case "components/works.mdx": return parseWorksComponentDraft(source).items.map(body);
    case "components/publications.mdx": return readPublicationsDocument(source, { strict: true }).entries
      .map((entry) => ({ field: "abstract", entryId: entry.entryId, text: entry.abstract ?? "" }));
    default: return [];
  }
}

export function formulaProblems(path: string, source: string): ContentProblem[] {
  let found: Passage[];
  // Other checks report a file that cannot be read.
  try { found = passages(path, source); } catch { return []; }
  return found.flatMap(({ text, ...place }) =>
    (place.field === "abstract" ? abstractMessages(text) : markdownMessages(text)).map((problem) => ({ ...place, message: problem })));
}
