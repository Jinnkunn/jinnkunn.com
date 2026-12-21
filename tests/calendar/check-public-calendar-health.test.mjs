import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { buildPublicCalendarIcs } from "@jinnkunn/calendar-core/ics";
import { normalizePublicCalendarRuntimeData } from "@jinnkunn/calendar-core/public";

const script = fileURLToPath(new URL("../../scripts/qa/check-public-calendar-health.mjs", import.meta.url));

// Runs the real script. Only fetch is replaced, so no request leaves the test.
function check(hoursAgo, env = {}) {
  const verifiedAt = new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
  const data = normalizePublicCalendarRuntimeData({ events: [] });
  data.observationSnapshot = { revision: 42, verifiedAt, eventIds: [] };
  const headers = { "X-Calendar-Revision": "42", "X-Calendar-Verified-At": verifiedAt };
  const feeds = {
    "/api/public/calendar": [JSON.stringify(data), { ...headers, "Content-Type": "application/json" }],
    "/api/public/calendar/calendar.ics": [buildPublicCalendarIcs(data), { ...headers, "Content-Type": "text/calendar" }],
  };
  const stub = `const feeds = ${JSON.stringify(feeds)};
    globalThis.fetch = async (url) => {
      const [body, headers] = feeds[new URL(url).pathname];
      return new Response(body, { headers });
    };`;
  const { status, stdout, stderr } = spawnSync(process.execPath, [
    "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
    "--import", `data:text/javascript,${encodeURIComponent(stub)}`, script,
  ], { encoding: "utf8", env: { ...process.env, GITHUB_ACTIONS: "", ...env } });
  return { status, stdout, stderr, verifiedAt };
}

test("calendar health check: a recent update passes", () => {
  const { status, stdout, stderr } = check(23);
  assert.equal(status, 0, stderr);
  assert.match(stdout, /"revision":42/);
});

test("calendar health check: an old update reports its time, the likely cause, and the fix", () => {
  const { status, stdout, stderr, verifiedAt } = check(59);
  assert.equal(status, 1);
  assert.ok(stderr.includes(`not been updated since ${verifiedAt.slice(0, 10)} ${verifiedAt.slice(11, 16)} UTC (59 hours ago)`), stderr);
  assert.match(stderr, /Most likely cause: the Jinnkunn Docs website sign-in has expired\./);
  assert.match(stderr, /open Settings > Website Calendar \(设置 > 网站日历\) in Jinnkunn Docs on the Mac and sign in again\./);
  assert.equal(stdout, "");
});

test("calendar health check: GitHub shows the same reason on the run page", () => {
  const { stdout, stderr } = check(59, { GITHUB_ACTIONS: "true" });
  assert.equal(stdout, stderr.replace("[public-calendar-health] ", "::error title=Public calendar::"));
});
