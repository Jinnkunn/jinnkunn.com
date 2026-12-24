const NAMED_CHARACTERS: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Editors write some characters as codes, so that nothing takes them for marks: "&#33;" is "!". */
export function decodeCharacters(text: string): string {
  return text.replace(/&(?:#(\d{1,6})|#x([\da-f]{1,5})|(amp|lt|gt|quot|apos|nbsp));/gi, (_, decimal, hex, name) =>
    name ? NAMED_CHARACTERS[name.toLowerCase()] : String.fromCodePoint(decimal ? Number(decimal) : parseInt(hex, 16)));
}

/** The words of a short Markdown text on one line, without its links and marks. */
export function markdownText(markdown: string): string {
  return decodeCharacters(markdown
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]*>/g, "")
    .replace(/&#\w+;|[*_`#>]/g, (found) => found.length > 1 ? found : ""))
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
