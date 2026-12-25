import { sitemapSectionResponse } from "@/lib/server/published-sitemap";

export const runtime = "nodejs";

export async function GET(req: Request) {
  return sitemapSectionResponse(req, "publications");
}
