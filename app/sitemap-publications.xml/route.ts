import { getOriginFromRequest } from "@/lib/server/http";
import { loadPublicationsSitemap } from "@/lib/server/publications-sitemap";
import { renderSitemapUrlsetXml, sitemapXmlResponse } from "@/lib/server/sitemap-xml";

export const runtime = "nodejs";

export async function GET(req: Request) {
  const origin = getOriginFromRequest(req);
  const { urls, snapshotSha } = await loadPublicationsSitemap();
  const response = sitemapXmlResponse(renderSitemapUrlsetXml(origin, urls));
  response.headers.set("x-publication-snapshot", snapshotSha);
  return response;
}
