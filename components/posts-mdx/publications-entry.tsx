import "server-only";

import { PublicationRow, PublicationRows } from "@/components/publications/publication-list";
import { parsePublicationEntryData } from "@/lib/components/parse";
import { loadPaperRoutes } from "@/lib/publications/public-entries";
import { identifyPublications } from "@/lib/shared/publication-identity";

export async function PublicationsEntry({ data }: { data?: string }) {
  const parsed = parsePublicationEntryData(data);
  if (!parsed) return null;
  const [entry] = identifyPublications([parsed]);
  const routes = await loadPaperRoutes([entry]);
  return <PublicationRows><PublicationRow entry={entry} href={routes.get(entry.entryId)} /></PublicationRows>;
}
