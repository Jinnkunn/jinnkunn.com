import Script from "next/script";

import SiteFooter from "@/components/site-footer";
import SiteNav from "@/components/site-nav";
import NotionBlockBehavior from "@/components/notion-block-behavior";
import ViewportCssVars from "@/components/viewport-css-vars";
import { announcementFrameData, SiteAnnouncement } from "@/components/site-announcement";
import { MonochromeSchedule, ScheduledSiteAnnouncement } from "@/components/site-presentation-schedule";
import { getActiveMonochromeAppearance } from "@/lib/appearance";
import { getClassicPresentation } from "@/lib/server/classic-presentation";
import { getAnnouncementSchedule } from "@/lib/shared/announcements";

// Route-scoped global CSS for the classic (1:1) version.
// Next.js v16 no longer reliably applies `head.tsx` link tags in route groups,
// so we import a tiny CSS shim that @imports the public Super/Notion styles.
import "./classic.css";
import "./design-system-bridge.css";
import "./search.css";
import "./toc.css";
import "./lightbox.css";
import "./publications.css";
import "./calendar.css";
import "./blog-index.css";
import "./news.css";
import "./teaching.css";
import "./works.css";
import "./home.css";
import "./bio.css";
import "./posts-mdx.css";
import "./page-overrides.css";
import "./notion-blocks.css";
import "./navigation.css";
import "./runtime-polish.css";
import "./announcement.css";
import "./monochrome.css";

export default async function ClassicLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const { announcements, monochrome: monochromeSettings } = await getClassicPresentation();
  const { announcement, refreshAt } = getAnnouncementSchedule(announcements);
  const monochrome = getActiveMonochromeAppearance(monochromeSettings);
  return (
    <>
      <div
        className="super-root"
        data-announcement-active={announcement ? "true" : undefined}
        data-monochrome-mode={monochrome ? "true" : undefined}
        data-monochrome-scope={monochrome?.scope}
        data-monochrome-media={monochrome?.desaturateMedia ? "true" : undefined}
      >
        <a className="skip-link" href="#main-content">
          Skip to content
        </a>
        <SiteNav />
        {/* Align a few CSS breakouts (breadcrumbs) with the navbar even when scrollbars are present. */}
        <ViewportCssVars />
        {/* Lightweight JS to restore Notion interactions that otherwise require client hydration. */}
        <NotionBlockBehavior />
        {refreshAt !== null ? <ScheduledSiteAnnouncement initial={announcement ? announcementFrameData(announcement) : null} refreshAt={refreshAt}>
          {announcement ? <SiteAnnouncement announcement={announcement} /> : null}
        </ScheduledSiteAnnouncement> : announcement ? <SiteAnnouncement announcement={announcement} /> : null}
        {monochromeSettings.enabled && (monochromeSettings.startsAt || monochromeSettings.endsAt) ? <MonochromeSchedule config={monochromeSettings} /> : null}
        <div id="content-wrapper" className="super-content-wrapper">
          {children}
        </div>
        <SiteFooter />
      </div>

      {/* Cloudflare email decode (used by original HTML for obfuscated email addresses) */}
      <Script
        data-cfasync="false"
        src="/cdn-cgi/scripts/5c5dd728/cloudflare-static/email-decode.min.js"
        strategy="afterInteractive"
      />
    </>
  );
}
