import { notFound, redirect } from "next/navigation";

import { loadPublishedSource } from "@/lib/server/active-publication";
import { SITE_CONFIG_SOURCE, cvUrlFromSiteConfig } from "@/lib/shared/cv-link";

// When a CV is set, the deployed Worker answers /cv before Next.js runs. This
// page covers the rest: no CV, a /cv behind GitHub sign-in, and local servers.
export const dynamic = "force-dynamic";

export default async function CvPage() {
  const { source } = await loadPublishedSource(SITE_CONFIG_SOURCE);
  const cvUrl = cvUrlFromSiteConfig(source);
  if (!cvUrl) notFound();
  redirect(cvUrl);
}
