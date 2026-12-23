import { ClassicLink } from "@/components/classic/classic-link";
import type { PostEntry } from "@jinnkunn/content-core/posts";

/** The posts that link to a paper, at the end of the paper's page. */
export function PaperPosts({ posts }: { posts: Pick<PostEntry, "href" | "title">[] }) {
  if (!posts.length) return null;
  return (
    <nav className="reading-guide" aria-labelledby="paper-posts">
      <h2 id="paper-posts">From the blog</h2>
      <ul>
        {posts.map(({ href, title }) => (
          <li key={href}><ClassicLink href={href}>{title}</ClassicLink></li>
        ))}
      </ul>
    </nav>
  );
}
