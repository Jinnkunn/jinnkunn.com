import "server-only";

import { getAnnouncementsDocument } from "@/lib/announcements";
import { loadPublishedSources, publicationStoreContext } from "@/lib/server/active-publication";
import { normalizeAnnouncementsDocument } from "@/lib/shared/announcements";
import { DEFAULT_SITE_CONFIG } from "@/lib/shared/default-site-config";
import { getSiteConfig, normalizeSiteConfig } from "@/lib/site-config";

const ANNOUNCEMENTS_PATH = "filesystem/announcements.json";
const SITE_CONFIG_PATH = "filesystem/site-config.json";

export async function getClassicPresentation() {
  try {
    // Prerendering uses the files materialized from the candidate publication.
    const context = publicationStoreContext({ allowMissingRuntime: true });
    if (context?.overlayKey) {
      const { sources } = await loadPublishedSources([ANNOUNCEMENTS_PATH, SITE_CONFIG_PATH], context);
      return {
        announcements: normalizeAnnouncementsDocument(JSON.parse(sources[ANNOUNCEMENTS_PATH] ?? "null")),
        monochrome: normalizeSiteConfig(JSON.parse(sources[SITE_CONFIG_PATH] ?? "null")).appearance.monochrome,
      };
    }
  } catch {
    // A read failure should leave the page usable without reviving an old notice.
    return {
      announcements: normalizeAnnouncementsDocument(null),
      monochrome: DEFAULT_SITE_CONFIG.appearance.monochrome,
    };
  }

  return {
    announcements: getAnnouncementsDocument(),
    monochrome: getSiteConfig().appearance.monochrome,
  };
}
