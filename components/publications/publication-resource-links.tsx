import { ClassicLink } from "@/components/classic/classic-link";
import type { PublicationStructuredEntry } from "@/lib/seo/publications-items";
import { publicationBibtex } from "@/lib/shared/publication-citation";
import { publicationLinks } from "@/lib/shared/publication-links";

export function PublicationResourceLinks({ entry }: { entry: PublicationStructuredEntry }) {
  const links = publicationLinks(entry);
  const bibtex = publicationBibtex(entry);
  if (!links.length && !bibtex) return null;
  return <span className="pub-resource-links" role="group" aria-label="Publication resources">
    {links.map(({ href, label }) => <ClassicLink key={href} href={href} aria-label={`${label} (opens in a new tab)`}>{label}</ClassicLink>)}
    {/* Copying needs JavaScript, so lib/client/notion/citation.ts reveals this button. */}
    {bibtex && <button type="button" className="notion-link link pub-cite" hidden data-bibtex={bibtex} data-label="BibTeX" aria-label={`Copy BibTeX for ${entry.title}`}>BibTeX</button>}
  </span>;
}
