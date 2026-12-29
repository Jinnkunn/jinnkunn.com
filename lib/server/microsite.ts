import { readFile } from "node:fs/promises";
import path from "node:path";
import { micrositeFiles, micrositeRoutes, type Microsite } from "../shared/microsites.ts";

const types = new Map([
  [".css", "text/css; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".woff2", "font/woff2"],
  [".txt", "text/plain; charset=utf-8"],
  [".srt", "application/x-subrip"],
  [".vtt", "text/vtt; charset=utf-8"],
]);

// A static route handler preserves the submitted document, including its own
// head. It never mounts the classic layout, global CSS or Analytics.
export function micrositeHandlers(site: Microsite) {
  return {
    generateStaticParams() {
      return micrositeFiles(site).map(({ route }) => ({ file: route.split("/").slice(2) }));
    },
    async GET(_request: Request, { params }: { params: Promise<{ file?: string[] }> }) {
      const { file = [] } = await params;
      const entry = micrositeRoutes.get(["", site.slug, ...file].join("/"));
      if (!entry) return new Response(null, { status: 404 });
      // Local Next.js preview. The Worker streams this URL on the same origin
      // in staging and production so the browser honors <a download>.
      if (entry.kind === "media") return Response.redirect(entry.url, 302);
      const document = entry.kind === "page";
      const type = document ? "text/html; charset=utf-8" : types.get(path.extname(entry.route));
      if (!type) throw new Error(`Unsupported microsite file: ${entry.route}`);
      const source = path.join(process.cwd(), "microsites", entry.route, document ? "index.html" : "");
      const headers = new Headers({ "content-type": type });
      if (entry.unlisted) headers.set("x-robots-tag", "noindex, nofollow");
      return new Response(new Uint8Array(await readFile(source)), { headers });
    },
  };
}
