/** The words of a short Markdown text on one line, without its links and marks. */
export function markdownText(markdown: string): string {
  return markdown
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]*>/g, "")
    .replace(/[*_`#>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The start of a text, cut between two words. */
export function firstWords(text: string, length = 90): string {
  if (text.length <= length) return text;
  const start = text.slice(0, length);
  const space = start.lastIndexOf(" ");
  return `${start.slice(0, space > length / 2 ? space : length).trimEnd()}…`;
}
