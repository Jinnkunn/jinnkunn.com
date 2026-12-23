import type { ReactNode } from "react";
import katex from "katex";

import { ClassicLink } from "@/components/classic/classic-link";
import { abstractParagraphs, type AbstractPart } from "@/lib/publications/abstract";
import type { PublicationStructuredEntry } from "@/lib/seo/publications-items";

import { PublicationDetails } from "./publication-list";

function renderPart({ type, value }: AbstractPart, index: number): ReactNode {
  if (type === "text") return value;
  if (type === "link") return <ClassicLink key={index} href={value}>{value}</ClassicLink>;
  const html = katex.renderToString(value, { strict: false, throwOnError: false });
  return <span key={index} dangerouslySetInnerHTML={{ __html: html }} />;
}

/** What a paper's page shows above its own text: the details from the list, then the abstract. */
export function PaperLead({ entry }: { entry: PublicationStructuredEntry }) {
  const paragraphs = abstractParagraphs(entry.abstract);
  return (
    <>
      <PublicationDetails entry={entry} showYear />
      {paragraphs.length > 0 && (
        <section className="mdx-post__body ds-prose" aria-labelledby="abstract">
          <h2 id="abstract">Abstract</h2>
          {paragraphs.map((parts, index) => <p key={index}>{parts.map(renderPart)}</p>)}
        </section>
      )}
    </>
  );
}
