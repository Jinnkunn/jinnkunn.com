// Reads rendered HTML, parsed by parse5, in the terms a test thinks in.

export const attribute = (node, name) => node.attrs?.find((item) => item.name === name)?.value;
export const descendants = (node) => (node.childNodes ?? []).flatMap((child) => [child, ...descendants(child)]);
export const text = (node) => (node.nodeName === "#text" ? node.value : (node.childNodes ?? []).map(text).join(""));
export const texts = (nodes) => nodes.map((node) => text(node).trim());
export const byTag = (node, ...tags) => descendants(node).filter(({ tagName }) => tags.includes(tagName));
export const byClass = (node, name) =>
  descendants(node).filter((item) => (attribute(item, "class") ?? "").split(/\s+/).includes(name));
