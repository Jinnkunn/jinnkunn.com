// An abstract is plain text with formulas in dollar signs and web addresses. Its
// page shows these parts, and the check before publishing reads the formulas.

/** A formula in dollar signs, or a web address without the punctuation behind it.
 * Prices are no formulas: "$5 and $10" has a space before its second dollar sign,
 * and in "$5-$10" a digit follows both. */
const FORMULA_OR_LINK = /(\$(?!\s|\d[^$]*\$\d)[^$]+(?<!\s)\$|https?:\/\/[^\s"'<>()[\]]*[^\s"'<>()[\].,;:!?])/;

export type AbstractPart = { type: "text" | "formula" | "link"; value: string };

/** The paragraphs of an abstract, each in parts. A formula comes without its dollar signs. */
export function abstractParagraphs(abstract?: string): AbstractPart[][] {
  return (abstract ?? "").split(/\n\s*\n/).filter((text) => text.trim()).map((text) =>
    text.split(FORMULA_OR_LINK).map((value, index): AbstractPart => {
      if (index % 2 === 0) return { type: "text", value };
      return value.startsWith("$") ? { type: "formula", value: value.slice(1, -1) } : { type: "link", value };
    }));
}
