import type { BlogPostIndexItem } from "@/lib/blog";

function blockId(entry: BlogPostIndexItem): string {
  return `block-list-${entry.slug.replace(/[^a-z0-9_-]+/gi, "-").toLowerCase()}`;
}

/** A post is a row like a paper or a job: a bold title, then quieter lines below it. */
function PostRow({ entry }: { entry: BlogPostIndexItem }) {
  const description = entry.description?.trim();
  const minutes = entry.readingMinutes ?? 0;
  return (
    <li id={blockId(entry)} className="notion-list-item notion-collection-list__item">
      <strong><a href={entry.href} className="blog-index-title">{entry.title}</a></strong>
      {description ? <div className="blog-index-description">{description}</div> : null}
      {entry.dateText || minutes > 0 ? (
        <div className="blog-index-meta">
          {entry.dateIso ? <time dateTime={entry.dateIso}>{entry.dateText}</time> : entry.dateText}
          {entry.dateText && minutes > 0 ? " · " : null}
          {minutes > 0 ? `${minutes} min read` : null}
        </div>
      ) : null}
    </li>
  );
}

export function BlogIndexList({ entries }: { entries: BlogPostIndexItem[] }) {
  return (
    <div className="notion-collection inline">
      {/* h2, not h3: the page title is the only h1 and there is nothing
        * between it and this section, so h3 skipped a level. */}
      <h2>Posts</h2>
      {entries.length === 0 ? (
        <p className="notion-text notion-text__content notion-semantic-string">No posts yet.</p>
      ) : (
        <ul id="blog-list" className="notion-bulleted-list blog-index">
          {entries.map((entry) => <PostRow key={entry.slug} entry={entry} />)}
        </ul>
      )}
    </div>
  );
}
