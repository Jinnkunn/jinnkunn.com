import type { ReactNode } from "react";
import katex from "katex";

import { ClassicLink } from "@/components/classic/classic-link";
import type { PublicationStructuredEntry } from "@/lib/seo/publications-items";

import { PublicationDetails } from "./publication-list";

/** A formula in dollar signs, or a web address without the punctuation behind it.
 * Prices are no formulas: "$5 and $10" has a space before its second dollar sign,
 * and in "$5-$10" a digit follows both. */
const FORMULA_OR_LINK = /(\$(?!\s|\d[^$]*\$\d)[^$]+(?<!\s)\$|https?:\/\/[^\s"'<>()[\]]*[^\s"'<>()[\].,;:!?])/;

function withFormulasAndLinks(text: string): ReactNode[] {
  return text.split(FORMULA_OR_LINK).map((part, index) => {
    if (index % 2 === 0) return part;
    if (!part.startsWith("$")) return <ClassicLink key={index} href={part}>{part}</ClassicLink>;
    const html = katex.renderToString(part.slice(1, -1), { strict: false, throwOnError: false });
    return <span key={index} dangerouslySetInnerHTML={{ __html: html }} />;
  });
}

/** What a paper's page shows above its own text: the details from the list, then the abstract. */
export function PaperLead({ entry }: { entry: PublicationStructuredEntry }) {
  const paragraphs = (entry.abstract ?? "").split(/\n\s*\n/).filter((text) => text.trim());
  return (
    <>
      <PublicationDetails entry={entry} showYear />
      {paragraphs.length > 0 && (
        <section className="mdx-post__body ds-prose" aria-labelledby="abstract">
          <h2 id="abstract">Abstract</h2>
          {paragraphs.map((text, index) => <p key={index}>{withFormulasAndLinks(text)}</p>)}
        </section>
      )}
    </>
  );
}
