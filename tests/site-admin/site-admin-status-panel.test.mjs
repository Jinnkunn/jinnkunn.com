import test from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { parseSiteAdminStatusResult } from "../../lib/site-admin/status-contract.ts";
import { deriveSiteAdminStatus } from "../../lib/site-admin/status-model.ts";
import { importComponentModule } from "../helpers/component-hooks.mjs";
import { importServerModule } from "../helpers/server-module-hooks.mjs";

// The service asks Cloudflare for its deployments when these are set, and a release
// runs the tests with them set.
for (const name of ["CF_PAGES", "CF_ACCOUNT_ID", "CLOUDFLARE_ACCOUNT_ID"]) delete process.env[name];
process.env.SITE_ADMIN_STORAGE = "local";

const { SiteAdminStatusView } = await importComponentModule("components/site-admin/status/view.tsx");
const { buildPreflight, buildSiteAdminStatusPayload } = await importServerModule("lib/server/site-admin-status-service.ts");
const { builtRoutePaths } = await importServerModule("lib/server/sitemap-core.ts");

/** What the live Worker answers when nothing is wrong. It cannot see on a disk the
 * files that the build compiled into it, so those have `exists: false`. The checks of
 * the saved content are set here too: a release runs the tests with that content, and
 * a menu link to a page that is not there yet must not stop it. */
async function healthyWorker() {
  const local = await buildSiteAdminStatusPayload();
  const compiledIn = { exists: false };
  return {
    ...local,
    env: { ...local.env, hasNextAuthSecret: true, hasDeployTarget: true, githubAllowlistCount: 1 },
    files: {
      ...local.files,
      routesManifest: compiledIn,
      syncMeta: compiledIn,
      searchIndex: compiledIn,
      routesJson: compiledIn,
    },
    preflight: {
      ...local.preflight,
      routeOverrides: { ok: true, orphanPageIds: [], duplicatePaths: [] },
      navigation: { ok: true, invalidInternalHrefs: [] },
    },
    // Content in D1 has no commit to compare with the running build.
    source: { storeKind: "db", repo: "d1:SITE_ADMIN_DB", branch: null, headSha: null, headCommitTime: null, pendingDeploy: null },
  };
}

const headline = (payload) => deriveSiteAdminStatus(payload).banner;

function panel(payload) {
  const { banner, readiness, deploymentLink } = deriveSiteAdminStatus(payload);
  return renderToStaticMarkup(createElement(SiteAdminStatusView, {
    payload, banner, readiness, deploymentLink, deployBusy: false, deployRes: null, onDeploy() {},
  }));
}

test("site-admin-status-panel: a healthy site is up to date and offers no deploy", async () => {
  const payload = await healthyWorker();
  assert.equal(headline(payload).title, "Up-to-date");

  const html = panel(payload);
  assert.doesNotMatch(html, /Deploy recommended|unavailable/);
  assert.doesNotMatch(html, /<button/);
});

test("site-admin-status-panel: still says when something needs attention", async () => {
  const healthy = await healthyWorker();

  const pending = { ...healthy, source: { ...healthy.source, pendingDeploy: true, headSha: "0123456789abcdef" } };
  assert.equal(headline(pending).title, "Attention Needed");
  assert.match(headline(pending).detail, /Deploy: pending \(0123456\)/);
  assert.match(panel(pending), /Deploy recommended/);

  const navigation = { ok: false, invalidInternalHrefs: ["Old: /old"] };
  const badLink = { ...healthy, preflight: { ...healthy.preflight, navigation } };
  assert.match(headline(badLink).detail, /nav links/);
  assert.match(panel(badLink), /Old: \/old/);

  const noSecret = { ...healthy, env: { ...healthy.env, hasNextAuthSecret: false } };
  assert.match(headline(noSecret).detail, /Missing NEXTAUTH_SECRET/);
});

test("site-admin-status-panel: a menu link is fine when the build has its page", async () => {
  const routes = builtRoutePaths();
  const check = (...hrefs) => buildPreflight({
    manifest: [],
    site: { nav: { top: hrefs.map((href) => ({ label: "Link", href })), more: [] } },
    routes,
  }).navigation;

  // The import's list did not know the calendar, so a link to it was reported.
  assert.ok(routes.includes("/calendar"));
  assert.deepEqual(check(...routes, "/cv", "https://example.com/", "#top"), { ok: true, invalidInternalHrefs: [] });
  assert.deepEqual(check("/calendar", "/no-such-page"), { ok: false, invalidInternalHrefs: ["Link: /no-such-page"] });

  const { content } = await buildSiteAdminStatusPayload();
  assert.equal(content.routesDiscovered, routes.length);
});

test("site-admin-status-panel: older clients can still read the answer", async () => {
  const answer = JSON.parse(JSON.stringify(await buildSiteAdminStatusPayload()));
  const parsed = parseSiteAdminStatusResult({ ok: true, ...answer });
  assert.equal(parsed?.ok, true);
  assert.equal(parsed.preflight.generatedFiles.ok, true);
  assert.deepEqual(parsed.notion, { adminPage: null, rootPage: null });
});
