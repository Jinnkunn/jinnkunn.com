import { createHash } from "node:crypto";

import { publicationListMetadata } from "../../components/publications/labels.ts";
import { clipDescription } from "../../packages/content-core/src/mdx-description.ts";
import type { PostEntry } from "../../packages/content-core/src/posts-types.ts";
import type { PublicationStructuredEntry } from "../../packages/content-core/src/publications.ts";
import { publicationCitation } from "../shared/publication-citation.ts";
import { sharePictureAssetPath } from "../shared/static-release.ts";
import type { SiteConfig } from "../site-config.ts";
import { getMetadataBase } from "./metadata.ts";
import { personName } from "./structured-data.ts";

/** The picture other sites show for a link to an article or a paper.
 * scripts/build/share-pictures.mjs draws it from the alternative text, which
 * holds one part per line: title, details, note, owner, site. */
export type SharePicture = {
  url: string;
  width: number;
  height: number;
  type: string;
  alt: string;
};

/** Count this up when scripts/build/share-pictures.mjs draws the same words
 * differently. Other sites keep a picture for as long as its address stays. */
const DRAWING = 1;

// The pictures use the site's own font. It has these characters, but no
// Chinese and no emoji.
const DRAWABLE = /^[ -~\u00a1-\u00ac\u00ae-\u0113\u0116-\u012b\u012e-\u0137\u0139-\u013e\u0141-\u0148\u014a-\u014d\u0150-\u017e\u01a0\u01a1\u01af\u01b0\u1ea0-\u1ef9–—‘’“”•…→−≈≠≤≥]*$/u;

/** A text in the length that fits, or "" if the font cannot show it. */
function drawable(text: string, maxLength: number): string {
  const line = clipDescription(text.normalize("NFC").replace(/\s+/g, " ").trim(), maxLength);
  return DRAWABLE.test(line) ? line : "";
}

function sharePicture(
  cfg: SiteConfig,
  pathname: string,
  words: { title: string; details: string; note: string },
): SharePicture | undefined {
  const address = `/share${pathname}.jpg`;
  const title = drawable(words.title, 150);
  const owner = drawable(personName(cfg), 40);
  if (!title || !owner || !sharePictureAssetPath(address)) return undefined;
  const alt = [title, drawable(words.details, 130), drawable(words.note, 80), owner, getMetadataBase().host].join("\n");
  const version = createHash("sha256").update(`${DRAWING}\n${alt}`).digest("hex").slice(0, 8);
  return { url: `${address}?v=${version}`, width: 1200, height: 630, type: "image/jpeg", alt };
}

export function articleSharePicture(cfg: SiteConfig, post: PostEntry): SharePicture | undefined {
  const { href, title, description, dateIso, dateText } = post;
  return sharePicture(cfg, href, { title, details: description ?? "", note: dateIso ? dateText : "" });
}

function authorLine(authors: string[]): string {
  const named = authors.filter((_, index) => authors.slice(0, index + 1).join(", ").length <= 120);
  return `${named.join(", ")}${named.length < authors.length ? " et al." : ""}`;
}

/** Where a paper appeared, the way people say it: "KDD 2025", "Findings of ACL 2026", "SoftwareX, 2024". */
function shortVenue(paper: PublicationStructuredEntry): string {
  const { venue, year } = publicationCitation(paper);
  if (!venue) return [publicationListMetadata(paper).typeLabels[0], year].filter(Boolean).join(", ");
  const name = venue.name
    .replace(/^Proceedings of (?:the )?/i, "")
    .replace(/^(Findings of) the Association for Computational Linguistics: /i, "$1 ");
  const acronym = /\(([A-Z][A-Za-z]*[A-Z][\w-]*(?: ?['’]?\d{2,4})?)\)/.exec(name)?.[1];
  const short = acronym ?? name.split(",")[0].replace(/\s*\([^)]*\)/g, "");
  if (/\b(?:19|20)\d{2}\b|[-'’]\d{2}$/.test(short)) return short;
  // A conference can print its papers a year later.
  const held = /\b(?:19|20)\d{2}\b/.exec(venue.name)?.[0] ?? year;
  return [short, held].filter(Boolean).join(acronym ? " " : ", ");
}

export function paperSharePicture(
  cfg: SiteConfig,
  pathname: string,
  paper: PublicationStructuredEntry,
): SharePicture | undefined {
  return sharePicture(cfg, pathname, {
    title: paper.title,
    details: authorLine(publicationCitation(paper).authors),
    note: shortVenue(paper),
  });
}
