import type { ReactNode } from "react";
import katex from "katex";

import { ClassicLink } from "@/components/classic/classic-link";
import type { AbstractPart } from "@/lib/publications/abstract";

function renderPart({ type, value }: AbstractPart, index: number): ReactNode {
  if (type === "text") return value;
  if (type === "link") return <ClassicLink key={index} href={value}>{value}</ClassicLink>;
  const html = katex.renderToString(value, { strict: false, throwOnError: false });
  return <span key={index} dangerouslySetInnerHTML={{ __html: html }} />;
}

/** An abstract with its formulas drawn and its addresses linked. */
export function AbstractText({ paragraphs }: { paragraphs: AbstractPart[][] }) {
  return paragraphs.map((parts, index) => <p key={index}>{parts.map(renderPart)}</p>);
}
