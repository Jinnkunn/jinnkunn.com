import { describe, expect, it } from "vitest";

import { createMdxBlock, parseMdxBlocks, serializeMdxBlocks } from "./mdx-blocks";

// Chinese paragraphs are indented with full-width spaces (U+3000), which
// Markdown renders as text. Every edit re-serializes the whole body, so an
// indent that is trimmed here also disappears from blocks nobody touched.
const FULL = "\u3000";
const INDENT = FULL + FULL;

function roundTrip(source: string): string {
  return serializeMdxBlocks(parseMdxBlocks(source));
}

describe("full-width indents in MDX blocks", () => {
  it.each([
    ["the first paragraph", `${INDENT}第一段。\n\n第二段。\n`],
    ["a later paragraph", `第一段。\n\n${INDENT}第二段。\n`],
    ["a line inside a paragraph", `第一行\n${INDENT}第二行\n`],
    ["the end of a paragraph", `第一段。${FULL}\n\n第二段。\n`],
    ["a paragraph with marks", `${INDENT}**重点**和<u>下划线</u>\n`],
    ["a heading", `## ${FULL}标题\n`],
    ["a quote", `> ${INDENT}第一行\n> ${INDENT}第二行\n`],
    ["a styled quote", `<blockquote className="intro">\n\n${INDENT}引言\n\n</blockquote>\n`],
    ["a callout", `> [!NOTE]\n> ${INDENT}提示\n`],
    ["a bulleted list", `- ${FULL}甲\n- ${FULL}乙\n`],
    ["a numbered list", `1. ${FULL}甲\n2. ${FULL}乙\n`],
    ["a todo list", `- [ ] ${FULL}甲\n- [x] ${FULL}乙\n`],
    ["table cells", `| ${FULL}甲 | 乙${FULL} |\n| --- | --- |\n| ${FULL}丙 | 丁 |\n`],
    ["an image caption", `<figure><img src="/a.png" alt="" /><figcaption>${FULL}图注</figcaption></figure>\n`],
    ["raw MDX", `${INDENT}{1 + 1}\n`],
    ["a toggle", `<details>\n<summary>${FULL}标题</summary>\n\n${INDENT}正文\n\n</details>\n`],
    ["a column", `<Columns count={2}>\n<Column>\n\n${INDENT}左\n\n</Column>\n<Column>\n\n右\n\n</Column>\n</Columns>\n`],
    ["a colored block", `<Color bg="gray">\n\n${INDENT}正文\n\n</Color>\n`],
    ["a news entry", `<NewsEntry date="2026-01-02">\n\n${INDENT}正文\n\n</NewsEntry>\n`],
    ["a works entry", `<WorksEntry category="recent" role="R" period="P">\n\n${INDENT}正文\n\n</WorksEntry>\n`],
    ["teaching entry notes", `<TeachingEntry term="T" period="P" role="R" courseCode="C" courseName="N">\n\n${INDENT}备注\n\n</TeachingEntry>\n`],
  ])("keeps them in %s", (_name, source) => {
    expect(roundTrip(source)).toBe(source);
  });

  it("puts them in the block text, where the editor shows them", () => {
    const blocks = parseMdxBlocks(`${INDENT}正文\n\n- ${FULL}甲\n- ${FULL}乙\n\n- [ ] ${FULL}丙\n`);
    expect(blocks.map((block) => block.text)).toEqual([
      `${INDENT}正文`,
      `${FULL}甲\n${FULL}乙`,
      `${FULL}丙`,
    ]);
  });

  it("keeps list indents after an edit resets the list markers", () => {
    const [list] = parseMdxBlocks(`- ${FULL}甲\n- ${FULL}乙\n`);
    expect(serializeMdxBlocks([{ ...list, markers: undefined }])).toBe(`- ${FULL}甲\n- ${FULL}乙\n`);
  });

  it("keeps a paragraph that holds only full-width spaces", () => {
    const source = `甲\n\n${INDENT}\n\n乙\n`;
    expect(parseMdxBlocks(source)).toHaveLength(3);
    expect(roundTrip(source)).toBe(source);
  });

  it("still trims ordinary spaces, tabs and line breaks", () => {
    expect(roundTrip(`甲\n\n  ${INDENT}乙 \t\n`)).toBe(`甲\n\n${INDENT}乙\n`);
    expect(serializeMdxBlocks([{ ...createMdxBlock("paragraph"), text: "\n \t甲\t \n" }])).toBe("甲\n");
    expect(serializeMdxBlocks([{ ...createMdxBlock("heading"), level: 2, text: "  标题  " }])).toBe("## 标题\n");
  });

  // Markdown needs a space or tab after these markers and allows only those
  // before them, so the public site shows each line as plain text.
  it.each([`#${FULL}标题`, `-${FULL}甲`, `1.${FULL}甲`, `${FULL}- 甲`, `${FULL}# 标题`])(
    "reads %j as a paragraph",
    (line) => {
      const blocks = parseMdxBlocks(`${line}\n`);
      expect(blocks.map(({ type, text }) => ({ type, text }))).toEqual([{ type: "paragraph", text: line }]);
      expect(serializeMdxBlocks(blocks)).toBe(`${line}\n`);
    },
  );

  // `**　　重点**` is not bold in Markdown, so the indent has to move out.
  it.each([
    ["bold", `<strong>${INDENT}重点</strong>说明`, `${INDENT}**重点**说明`],
    ["italic", `<em>${INDENT}重点</em>说明`, `${INDENT}*重点*说明`],
    [
      "colored",
      `<span className="highlighted-color color-gray">${INDENT}重点</span>说明`,
      `${INDENT}<span data-color="gray">重点</span>说明`,
    ],
  ])("moves them out of legacy %s markup", (_name, html, markdown) => {
    expect(roundTrip(`<p className="notion-text">${html}</p>\n`)).toBe(`${markdown}\n`);
  });
});

// Pages imported from Notion can have the space between two words inside a mark.
describe("spaces at the edges of legacy marks", () => {
  it.each([
    ["bold text", "one<strong> two </strong>three", "one **two** three"],
    ["italic text", "one<em> two </em>three", "one *two* three"],
    ["nested marks", "one<strong><em> two </em></strong>three", "one ***two*** three"],
    [
      "colored text",
      `one<span className="highlighted-color color-red"> two </span>three`,
      `one <span data-color="red">two</span> three`,
    ],
    ["underlined text", "one<u> two </u>three", "one<u> two </u>three"],
    ["a link", `one<a href="/a"> two </a>three`, "one[ two ](/a)three"],
    ["a span without color", `one<span className="notion-semantic-string"> two </span>three`, "one two three"],
    ["bold text that ends in a line break", "<strong>one<br/></strong>two", "**one**\ntwo"],
  ])("keeps them around %s", (_name, html, markdown) => {
    expect(roundTrip(`<p className="notion-text">${html}</p>\n`)).toBe(`${markdown}\n`);
    expect(roundTrip(`${html}\n`)).toBe(`${markdown}\n`);
  });
});
