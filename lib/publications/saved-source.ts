import "server-only";

import { loadPublishedSource } from "@/lib/server/active-publication";
import {
  readPublicationsDocument,
  writePublicationsDocument,
  type IdentifiedPublication,
} from "../../packages/content-core/src/publications";
import { keepPaperSlugs } from "./paper-pages";

const PUBLICATIONS_SOURCE = "components/publications.mdx";

async function publishedPapers(readSaved: () => Promise<string | null>): Promise<IdentifiedPublication[]> {
  let source: string | null;
  try {
    ({ source } = await loadPublishedSource(PUBLICATIONS_SOURCE));
  } catch {
    // Saving has to work without the published list. The saved one is the next best guide.
    source = await readSaved();
  }
  return source ? readPublicationsDocument(source).entries : [];
}

/** A new title, or an earlier version of the list, must not move a paper's page
 * that is already public. Returns `source` as it is when no address needs storing. */
export async function keepPublishedAddresses(
  source: string,
  readSaved: () => Promise<string | null>,
): Promise<string> {
  const doc = readPublicationsDocument(source, { strict: true });
  const entries = keepPaperSlugs(doc.entries, await publishedPapers(readSaved));
  if (entries.every(({ slug }, index) => slug === doc.entries[index].slug)) return source;
  return writePublicationsDocument(JSON.stringify({ ...doc, entries }));
}
