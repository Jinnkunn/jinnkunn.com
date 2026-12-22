import { Fragment } from "react";

import { Badge } from "@/components/ui/badge";
import type { PublicationAuthor, PublicationStructuredEntry } from "@/lib/seo/publications-items";
import { publicationAuthors, publicationCitation } from "@/lib/shared/publication-citation";
import { publicationAnchorId, type IdentifiedPublication } from "@/lib/shared/publication-identity";

import { publicationListMetadata } from "./labels";
import { PublicationHighlightBadge } from "./publication-highlight-badge";
import { PublicationResourceLinks } from "./publication-resource-links";

function orderYearKey(year: string): number {
  const m = /\d{4}/.exec(year);
  return m ? Number(m[0]) : -1;
}

function groupsByYear(entries: IdentifiedPublication[]) {
  const map = new Map<string, IdentifiedPublication[]>();
  for (const entry of entries) {
    const year = entry.year || "Unknown";
    const arr = map.get(year) ?? [];
    arr.push(entry);
    map.set(year, arr);
  }
  return Array.from(map.entries()).sort(
    (a, b) => orderYearKey(b[0]) - orderYearKey(a[0]),
  );
}

/** Up to this many authors are always shown in full. */
const LONG_AUTHOR_LIST = 12;
const FIRST_AUTHORS = 8;

/** `moreHref` leads to the full list. Without it, or without a marked owner,
 * nobody is left out: a shortened list must still name the site's owner. */
function AuthorsLine({ authors, moreHref }: { authors: PublicationAuthor[]; moreHref?: string }) {
  if (authors.length === 0) return null;
  const shorten = moreHref && authors.length > LONG_AUTHOR_LIST && authors.some(({ isSelf }) => isSelf);
  const shown = authors
    .map((author, position) => ({ ...author, position }))
    .filter(({ isSelf, position }) => !shorten || isSelf || position < FIRST_AUTHORS);
  return (
    <span className="pub-authors highlighted-color color-gray">
      {shown.map(({ name, isSelf, position }, index) => (
        <Fragment key={position}>
          {index > 0 && (position > shown[index - 1].position + 1 ? ", … " : ", ")}
          {isSelf ? <strong className="highlighted-color color-default"><u>{name}</u></strong> : name}
        </Fragment>
      ))}
      {shown.length < authors.length && (
        <>, <a className="notion-link link" href={moreHref}>and {authors.length - shown.length} more</a></>
      )}
    </span>
  );
}

/** What is known about a paper besides its title. The list has the year in its
 * headings, so only the paper's own page shows it here. */
export function PublicationDetails({ entry, showYear, moreHref }: {
  entry: PublicationStructuredEntry;
  showYear?: boolean;
  moreHref?: string;
}) {
  const { typeLabels, venueLines } = publicationListMetadata(entry);
  const highlights = entry.highlights ?? [];
  const year = showYear && publicationCitation(entry).year;
  const hasMetadata = typeLabels.length > 0 || highlights.length > 0 || Boolean(year);

  return (
    <div className="pub-details notion-semantic-string">
      <AuthorsLine authors={publicationAuthors(entry)} moreHref={moreHref} />
      {hasMetadata && (
        <span className="pub-meta-line ds-meta-row">
          {typeLabels.map((label) => (
            <Badge key={label} className="pub-type-tag" variant="outline" size="sm">
              {label}
            </Badge>
          ))}
          {year && <time className="highlighted-color color-gray" dateTime={year}>{year}</time>}
          {highlights.length > 0 && (
            <span className="pub-highlight-list ds-meta-list">
              {highlights.map((highlight) => (
                <PublicationHighlightBadge key={highlight} highlight={highlight} />
              ))}
            </span>
          )}
        </span>
      )}
      {venueLines.map((text) => (
        <span key={text} className="pub-venue-line highlighted-color color-gray">
          {text}
        </span>
      ))}
      <PublicationResourceLinks entry={entry} />
    </div>
  );
}

/** `href` is the paper's own page, if it has one. */
export function PublicationRow({ entry, href }: { entry: IdentifiedPublication; href?: string }) {
  const title = entry.title || "Untitled publication";
  const anchor = publicationAnchorId(entry.entryId);

  return (
    <div id={anchor} tabIndex={-1} className="pub-entry">
      <div className="pub-title-line notion-semantic-string">
        <strong className="pub-title-text">{href ? <a className="pub-title-link" href={href}>{title}</a> : title}</strong>{" "}
        <a className="pub-permalink" href={`#${anchor}`} aria-label={`Link to ${title}`} title="Link to this publication">#</a>
      </div>
      <PublicationDetails entry={entry} moreHref={href} />
    </div>
  );
}

export function PublicationList({ entries, routes }: {
  entries: IdentifiedPublication[];
  /** Where each paper's page is, by entry ID. */
  routes?: ReadonlyMap<string, string>;
}) {
  const groups = groupsByYear(entries);

  return (
    <>
      {groups.map(([year, items]) => (
        <section key={year} className="publication-year">
          <span className="notion-heading__anchor" />
          <h2 className="notion-heading notion-semantic-string">{year}</h2>
          {items.map((entry) => (
            <PublicationRow key={entry.entryId} entry={entry} href={routes?.get(entry.entryId)} />
          ))}
        </section>
      ))}
    </>
  );
}
