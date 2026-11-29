import { createProcessor } from "@mdx-js/mdx";

type Range = { start: number; end: number; value: string };
export type BioRun = Range & { bold: boolean; italic: boolean; link?: Range };
export type BioField = { kind: "heading" | "paragraph" | "detail" | "links"; runs: BioRun[] };
type Ast = {
  type: string; name?: string; value?: string; children?: Ast[];
  attributes?: (Ast & { value?: unknown })[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};
const processor = createProcessor({ format: "mdx" });
const containers = new Set(["div", "nav", "section", "dl", "article", "header", "main"]);
const blocks = new Set(["p", "h2", "h3", "h4", "dt", "dd", "a"]);
const inline = new Set(["a", "strong", "b", "em", "i", "span"]);
function offsets(node: Ast) {
  const start = node.position?.start.offset, end = node.position?.end.offset;
  return typeof start === "number" && typeof end === "number" ? { start, end } : null;
}
function staticAttrs(node: Ast) {
  return (node.attributes || []).every(attr => attr.type === "mdxJsxAttribute" && (attr.value === null || typeof attr.value === "string"));
}

// Only expose literal leaf ranges in the known Bio template. JSX wrappers,
// expressions, images and embedded collections are never re-serialized.
export function readBioTemplate(source: string): BioField[] | null {
  if (!source.includes("bio-page")) return null;
  let tree: Ast;
  try { tree = processor.parse(source) as Ast; } catch { return null; }
  const root = tree.children?.find(n => n.name === "div" && n.attributes?.some(a => a.name === "className" && a.value === "bio-page"));
  if (!root || !staticAttrs(root)) return null;
  const fields: BioField[] = [];
  function runs(node: Ast, style: Pick<BioRun, "bold" | "italic" | "link">): BioRun[] {
    const pos = offsets(node);
    if (!pos) return [];
    if (node.type === "text") return [{ ...pos, ...style, value: node.value || "" }];
    if (node.name && (!inline.has(node.name) || !staticAttrs(node))) return [];
    let link = style.link;
    if (node.name === "a") {
      const href = node.attributes?.find(a => a.name === "href"), at = href && offsets(href);
      if (href && at && typeof href.value === "string") {
        const raw = source.slice(at.start, at.end);
        const quote = raw.search(/['"]/);
        if (quote !== -1 && raw.endsWith(raw[quote])) link = { start: at.start + quote + 1, end: at.end - 1, value: href.value };
      }
    }
    if (!node.name && !["paragraph","heading","strong","emphasis"].includes(node.type)) return [];
    return (node.children || []).flatMap(child => runs(child, {
      bold: style.bold || ["strong","b"].includes(node.name || node.type),
      italic: style.italic || ["em","i","emphasis"].includes(node.name || node.type), link,
    }));
  }
  function collect(node: Ast) {
    if (!staticAttrs(node)) return;
    const containsBlocks = node.type === "paragraph" && node.children?.some(c => c.name && blocks.has(c.name) && c.name !== "a");
    const groupedLinks = node.type === "paragraph" && node.children?.some(c => c.name === "a") && node.children.every(c => c.name === "a" || c.type === "text" && !c.value?.trim());
    if (containsBlocks || groupedLinks || (node.name && containers.has(node.name))) {
      node.children?.forEach(collect); return;
    }
    if (!(node.name ? blocks.has(node.name) : ["paragraph","heading"].includes(node.type))) return;
    const items = node.name && node.name !== "a" ? (node.children || []).flatMap(c => runs(c, { bold: false, italic: false })) : runs(node, { bold: false, italic: false });
    if (!items.some(item => item.value.trim())) return;
    fields.push({ kind: node.type === "heading" || /^h[234]$/.test(node.name || "") ? "heading" : node.name === "a" ? "links" : node.name === "dt" ? "detail" : "paragraph", runs: items });
  }
  collect(root);
  return fields.length ? fields : null;
}

export function isBioLink(value: string) {
  if (/[\s\\]/.test(value)) return false;
  if (/^(?:\/(?!\/)|#)/.test(value)) return true;
  if (/^mailto:/i.test(value)) return /^mailto:[^@?]+@[^@?]+(?:\?.*)?$/i.test(value);
  if (!/^https?:\/\//i.test(value)) return false;
  try { return Boolean(new URL(value).hostname); } catch { return false; }
}
export function replaceBioRanges(source: string, edits: ReadonlyMap<number, { range: Range; value: string; url?: boolean }>) {
  let result = source;
  for (const { range, value, url } of [...edits.values()].sort((a,b) => b.range.start - a.range.start)) {
    if (value === range.value) continue;
    const escaped = url
      ? value.replace(/[&"'<>]/g, c => `&#${c.charCodeAt(0)};`)
      : value.replace(/[&<>{}\\`*_[\]#!~|>$^()-]/g, c => `&#${c.charCodeAt(0)};`).replace(/\r?\n/g, " ");
    result = result.slice(0, range.start) + escaped + result.slice(range.end);
  }
  return result;
}
