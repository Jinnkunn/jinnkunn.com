import "server-only";

import { ClassicLink } from "@/components/classic/classic-link";
import { loadPaperRoutes, loadPublicPublications } from "@/lib/publications/public-entries";
import { publicationAnchorId } from "@/lib/shared/publication-identity";
import { publicationLinks } from "@/lib/shared/publication-links";

const TOPICS = [
  { label: "Explainable and responsible AI", resource: "arxiv.org/abs/2506.07517" },
  { label: "Memory and evolving agents", resource: "arxiv.org/abs/2510.13982" },
  { label: "AI for Science and visualization", resource: "doi.org/10.1016/j.softx.2024.101952" },
];

export async function BioResearchReading() {
  const entries = await loadPublicPublications();
  const routes = await loadPaperRoutes(entries);
  const rows = TOPICS.flatMap(({ label, resource }) => {
    const entry = entries.find((entry) => publicationLinks(entry).some(({ href }) => {
      const url = new URL(href);
      return `${url.hostname.replace(/^www\./, "")}${url.pathname.replace(/\/$/, "")}` === resource;
    }));
    if (!entry) return [];
    // A paper whose page is protected still has its place in the list.
    const href = routes.get(entry.entryId) ?? `/publications#${publicationAnchorId(entry.entryId)}`;
    return [{ label, title: entry.title, href }];
  });
  if (!rows.length) return null;

  return (
    <section className="reading-guide bio-research-reading" aria-labelledby="bio-research-reading">
      <h2 id="bio-research-reading">Selected research reading</h2>
      <dl>
        {rows.map(({ label, title, href }) => (
          <div key={href}>
            <dt>{label}</dt>
            <dd><ClassicLink href={href}>{title}</ClassicLink></dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
