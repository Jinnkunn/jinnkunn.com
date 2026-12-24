import { decodeCharacters } from "./markdown-text.ts";

/** `part` tells that lines which stay the same are left out. */
export type TextChange = { before: string; after: string; part?: true };

/** A text without its marks. Links and pictures keep their addresses, because those can change on their own. */
function readable(source: string): string {
  return decodeCharacters(source
    .replace(/<a\b[^>]*?\bhref=["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/g, "$2 ($1)")
    .replace(/<[^>]+>/g, "")
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, "Image: $1 ($2)")
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1 ($2)")
    .replace(/^#{1,6}\s+/gm, ""))
    .replace(/\n(?:[^\S\n]*\n){2,}/g, "\n\n")
    .trim();
}

const COMPARED_CELLS = 250_000;

/** The runs of lines that differ, found through the longest lines both texts share. */
function differingRuns(before: string[], after: string[]): [string[], string[]][] {
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  let end = 0;
  while (start < shorter && before[start] === after[start]) start++;
  while (end < shorter - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  const old = before.slice(start, before.length - end);
  const next = after.slice(start, after.length - end);
  if (!old.length && !next.length) return [];
  // Two very long texts are not worth the wait: everything between the first and the last difference will do.
  if (!old.length || !next.length || old.length * next.length > COMPARED_CELLS) return [[old, next]];
  const width = next.length + 1;
  const shared = new Uint16Array((old.length + 1) * width);
  for (let i = old.length - 1; i >= 0; i--) for (let j = next.length - 1; j >= 0; j--) {
    shared[i * width + j] = old[i] === next[j] ? shared[(i + 1) * width + j + 1] + 1
      : Math.max(shared[(i + 1) * width + j], shared[i * width + j + 1]);
  }
  const runs: [string[], string[]][] = [];
  let run: [string[], string[]] | null = null;
  for (let i = 0, j = 0; i < old.length || j < next.length;) {
    if (i < old.length && j < next.length && old[i] === next[j]) { run = null; i++; j++; continue; }
    if (!run) runs.push(run = [[], []]);
    if (j === next.length || (i < old.length && shared[(i + 1) * width + j] >= shared[i * width + j + 1])) run[0].push(old[i++]);
    else run[1].push(next[j++]);
  }
  return runs;
}

/**
 * What to compare when a text changes: only the lines that differ, so that nobody has to look for one word in a long
 * page. Nothing is returned when just the spacing changed.
 */
export function textChange(before: string, after: string): TextChange | null {
  const whole = { before: readable(before), after: readable(after) };
  const [old, next] = [before, after].map((text) => text.split("\n").map((line) => line.trimEnd()).filter(Boolean));
  if (!old.length && !next.length) return null;
  if (!old.length || !next.length) return whole.before || whole.after ? whole : { before: before.trim(), after: after.trim() };
  const runs = differingRuns(old, next);
  if (!runs.length) return null;
  const parts = runs.map((run) => {
    const source = run.map((lines) => lines.map((line) => line.trim()).join("\n"));
    const text = source.map(readable);
    // Where only the marks changed, the marks are what there is to see.
    return text[0] === text[1] || text.some((side, index) => !side && source[index]) ? source : text;
  });
  const kept = old.length > runs.reduce((count, [lines]) => count + lines.length, 0);
  if (!kept) return whole.before === whole.after || !whole.before || !whole.after ? { before: parts[0][0], after: parts[0][1] } : whole;
  const [from, to] = [0, 1].map((side) => parts.map((part) => part[side]).filter(Boolean).join("\n…\n"));
  // A line that only moved reads the same on both sides. The whole text shows where it went.
  return from === to ? whole : { before: from, after: to, part: true };
}
