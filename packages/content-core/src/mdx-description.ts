// Fallback meta description for MDX pages and posts: the first prose line of
// the body that is long enough to stand on its own. Shared by pages-meta and
// posts-meta so both read the same way.

export const DESC_MIN_LEN = 60;
export const DESC_MAX_LEN = 200;

const MD_IMAGE = /!\[[^\]]*\]\([^)]*\)/g;
const MD_LINK = /\[([^\]]+)\]\([^)]+\)/g;

// A line made only of links and separators ("Scholar | ORCID | GitHub") is
// navigation, not a summary of the page.
function isLinkBar(line: string): boolean {
  const links = line.match(MD_LINK) || [];
  if (links.length < 2) return false;
  const residue = line
    .replace(MD_LINK, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/[*_~`|·•,/\\–—-]+/g, " ")
    .trim();
  return residue.length === 0;
}

function plainText(line: string): string {
  return line
    .replace(/^\s*(?:>\s*|#{1,6}\s+|[-+]\s+|\d+\.\s+)/, "")
    .replace(MD_IMAGE, " ")
    .replace(MD_LINK, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    // Emphasis markers: **bold**, *italic*, __bold__, ~~strike~~. Single
    // underscores stay, since they appear inside identifiers and URLs.
    .replace(/\*+|__|~~/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Shortens a text to the length of a description, after a whole word. */
export function clipDescription(text: string, maxLength = DESC_MAX_LEN): string {
  if (text.length <= maxLength) return text;
  const slice = text.slice(0, maxLength);
  const lastSpace = slice.lastIndexOf(" ");
  const trimmed = (lastSpace > DESC_MIN_LEN ? slice.slice(0, lastSpace) : slice).replace(
    /[,;:\s]+$/,
    "",
  );
  return `${trimmed}…`;
}

export function extractDescriptionFromBody(body: string, explicit?: string): string | null {
  if (explicit && explicit.trim()) return explicit.trim();
  for (const line of body.split(/\n+/)) {
    if (isLinkBar(line)) continue;
    const raw = plainText(line);
    if (raw.length >= DESC_MIN_LEN) return clipDescription(raw);
  }
  return null;
}
