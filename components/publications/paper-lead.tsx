import { abstractParagraphs } from "@/lib/publications/abstract";
import type { PublicationStructuredEntry } from "@/lib/seo/publications-items";

import { AbstractText } from "./abstract-text";
import { PublicationDetails } from "./publication-list";

/** What a paper's page shows above its own text: the details from the list, then the abstract. */
export function PaperLead({ entry }: { entry: PublicationStructuredEntry }) {
  const paragraphs = abstractParagraphs(entry.abstract);
  return (
    <>
      <PublicationDetails entry={entry} showYear />
      {paragraphs.length > 0 && (
        <section className="mdx-post__body ds-prose" aria-labelledby="abstract">
          <h2 id="abstract">Abstract</h2>
          <AbstractText paragraphs={paragraphs} />
        </section>
      )}
    </>
  );
}
