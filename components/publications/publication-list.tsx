import { Fragment, type ReactNode } from "react";

import { abstractParagraphs } from "@/lib/publications/abstract";
import type { PublicationAuthor, PublicationStructuredEntry } from "@/lib/seo/publications-items";
import { publicationAuthors, publicationCitation } from "@/lib/shared/publication-citation";
import { publicationAnchorId, type IdentifiedPublication } from "@/lib/shared/publication-identity";

import { AbstractText } from "./abstract-text";
import { isFormalType, publicationListMetadata } from "./labels";
import { PublicationHighlight } from "./publication-highlight";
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
          {isSelf ? <strong className="highlighted-color color-default">{name}</strong> : <span>{name}</span>}
        </Fragment>
      ))}
      {shown.length < authors.length && (
        <>, <a className="notion-link link" href={moreHref}>and {authors.length - shown.length} more</a></>
      )}
    </span>
  );
}

/** Where a paper appeared. A venue's name says what kind it is, so "Conference" and
 * the like only stand in for a missing name. */
function VenueLines({ entry, showYear }: { entry: PublicationStructuredEntry; showYear?: boolean }) {
  const { typeLabels, venueLines } = publicationListMetadata(entry);
  const [venue = "", ...otherVenues] = venueLines;
  const year = showYear && !/\b(?:19|20)\d\d\b/.test(venue) && publicationCitation(entry).year;
  const facts = [
    venue,
    ...typeLabels.filter((label) => !venue || !isFormalType(label)),
    year && <time dateTime={year}>{year}</time>,
    ...(entry.highlights ?? []).filter((text) => text.trim()).map((text) => <PublicationHighlight key={text} highlight={text} />),
  ].filter(Boolean);
  return (
    <>
      {facts.length > 0 && (
        <span className="pub-venue-line highlighted-color color-gray">
          {facts.map((fact, index) => <Fragment key={index}>{index > 0 && " · "}{fact}</Fragment>)}
        </span>
      )}
      {otherVenues.map((text) => (
        <span key={text} className="pub-venue-line highlighted-color color-gray">{text}</span>
      ))}
    </>
  );
}

/** What is known about a paper besides its title. The list has the year in its
 * headings, so only the paper's own page shows it here. */
export function PublicationDetails({ entry, showYear, moreHref }: {
  entry: PublicationStructuredEntry;
  showYear?: boolean;
  moreHref?: string;
}) {
  return (
    <div className="pub-details notion-semantic-string">
      <AuthorsLine authors={publicationAuthors(entry)} moreHref={moreHref} />
      <VenueLines entry={entry} showYear={showYear} />
      <PublicationResourceLinks entry={entry} />
    </div>
  );
}

/** One paper in a `PublicationRows` list. `href` is the paper's own page, if it has one. */
export function PublicationRow({ entry, href }: { entry: IdentifiedPublication; href?: string }) {
  const title = entry.title || "Untitled publication";
  const abstract = abstractParagraphs(entry.abstract);

  return (
    <li id={publicationAnchorId(entry.entryId)} tabIndex={-1} className="notion-list-item pub-entry">
      <div className="pub-title-line notion-semantic-string">
        <strong className="pub-title-text">{href ? <a className="pub-title-link" href={href}>{title}</a> : title}</strong>
      </div>
      <PublicationDetails entry={entry} moreHref={href} />
      {abstract.length > 0 && (
        <details>
          <summary aria-label={`Abstract of ${title}`}>
            <span className="notion-toggle__trigger_icon" aria-hidden="true"><span>‣</span></span>
          </summary>
          <div className="pub-abstract"><AbstractText paragraphs={abstract} /></div>
        </details>
      )}
    </li>
  );
}

export function PublicationRows({ children }: { children: ReactNode }) {
  return <ul className="notion-bulleted-list pub-entries">{children}</ul>;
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
          <PublicationRows>
            {items.map((entry) => (
              <PublicationRow key={entry.entryId} entry={entry} href={routes?.get(entry.entryId)} />
            ))}
          </PublicationRows>
        </section>
      ))}
    </>
  );
}
