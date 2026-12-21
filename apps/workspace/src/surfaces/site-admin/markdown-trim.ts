// Markdown ignores only spaces, tabs and line endings at the edges of a block.
// A full-width space (U+3000) there is text: it is how Chinese paragraphs are
// indented. `String.prototype.trim` and `\s` would delete it.

export function trimMarkdownStart(value: string): string {
  return value.replace(/^[ \t\r\n]+/, "");
}

export function trimMarkdown(value: string): string {
  return trimMarkdownStart(value).replace(/[ \t\r\n]+$/, "");
}
