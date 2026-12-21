import { CALENDAR_SYNC_MAX_AGE_MS, DOCS_SIGN_IN_PLACE } from "../../lib/shared/calendar-sync-status.ts";
import { publicCalendarFreshness } from "../../packages/calendar-core/src/public-calendar.ts";
import { verifyPublicCalendarFeeds } from "../_lib/verify-public-calendar.mjs";

// The public feeds do not say who syncs or when that sign-in ends, so this
// names the usual cause and points to the page that knows.
function staleMessage(verifiedAt, now) {
  const hours = Math.floor((now - Date.parse(verifiedAt)) / 3_600_000);
  return `The public calendar has not been updated since ${verifiedAt.slice(0, 16).replace("T", " ")} UTC (${hours} hours ago). ` +
    "Most likely cause: the Jinnkunn Docs website sign-in has expired. " +
    `To fix it, open ${DOCS_SIGN_IN_PLACE} and sign in again. ` +
    "If Docs is still signed in, check that the Mac is awake and online. " +
    "The Publish tab in Site Admin shows when the sign-in ends.";
}

try {
  const summary = await verifyPublicCalendarFeeds((path) => fetch(`https://jinkunchen.com${path}`, {
    method: "GET", redirect: "manual", signal: AbortSignal.timeout(12_000),
  }), {
    // Allow the production cache window to converge before alerting on skew.
    retryDelays: [0, 30_000, 60_000, 120_000, 180_000],
    requireVerifiedAt: true,
  });
  const now = Date.now();
  const freshness = publicCalendarFreshness(summary.verifiedAt, now, CALENDAR_SYNC_MAX_AGE_MS);
  if (freshness !== "current") throw new Error(freshness === "stale"
    ? staleMessage(summary.verifiedAt, now)
    : "The public verification time is not usable.");
  console.log("[public-calendar-health]", JSON.stringify(summary));
} catch (error) {
  const message = error instanceof SyntaxError ? "Invalid calendar JSON." : error.message;
  console.error("[public-calendar-health]", message);
  // Shows the reason on the run page, not only inside the log.
  if (process.env.GITHUB_ACTIONS) console.log(`::error title=Public calendar::${message}`);
  process.exitCode = 1;
}
