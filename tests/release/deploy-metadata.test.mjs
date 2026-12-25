import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";

import {
  buildDeployMetadataMessage,
  describeDeployMetadataMismatch,
  parseDeployMetadataMessage,
} from "../../lib/server/deploy-metadata.ts";

test("deploy metadata: parses new code/content upload messages", () => {
  const parsed = parseDeployMetadataMessage(
    "Release upload (staging) source=bbbbbbbb branch=site-admin-staging content=bbbbbbbb contentBranch=site-admin-staging code=aaaaaaaa codeBranch=main",
  );
  assert.equal(parsed.sourceSha, "bbbbbbbb");
  assert.equal(parsed.sourceBranch, "site-admin-staging");
  assert.equal(parsed.contentSha, "bbbbbbbb");
  assert.equal(parsed.contentBranch, "site-admin-staging");
  assert.equal(parsed.codeSha, "aaaaaaaa");
  assert.equal(parsed.codeBranch, "main");
});

test("deploy metadata: treats legacy source as content sha", () => {
  const parsed = parseDeployMetadataMessage(
    "Manual deploy (staging) source=cccccccc branch=site-admin-staging",
  );
  assert.equal(parsed.sourceSha, "cccccccc");
  assert.equal(parsed.contentSha, "cccccccc");
  assert.equal(parsed.contentBranch, "site-admin-staging");
  assert.equal(parsed.codeSha, null);
});

test("deploy metadata: builds compatible deploy messages", () => {
  assert.equal(
    buildDeployMetadataMessage({
      label: "Deploy from site-admin",
      codeSha: "aaaaaaaa",
      codeBranch: "main",
      contentSha: "bbbbbbbb",
      contentBranch: "site-admin-staging",
    }),
    "Deploy from site-admin source=bbbbbbbb content=bbbbbbbb branch=site-admin-staging contentBranch=site-admin-staging code=aaaaaaaa codeBranch=main",
  );
});

test("deploy metadata: reports stale deployable versions", () => {
  const mismatch = describeDeployMetadataMismatch({
    actual: parseDeployMetadataMessage(
      "Release upload (staging) source=cccccccc branch=site-admin-staging content=cccccccc contentBranch=site-admin-staging code=aaaaaaaa",
    ),
    expected: {
      codeSha: "aaaaaaaa",
      contentSha: "bbbbbbbb",
      contentBranch: "site-admin-staging",
    },
  });
  assert.match(mismatch || "", /content=cccccccc expected bbbbbbbb/);
});

test("release script uses an immutable snapshot for every full release", async () => {
  const script = await fs.readFile(
    path.join(process.cwd(), "scripts/release/release-cloudflare.mjs"),
    "utf8",
  );
  assert.match(script, /createReleaseWorkspacePlan/);
  assert.match(script, /prepareImmutableReleaseSnapshot/);
  assert.match(script, /removeImmutableReleaseSnapshot/);
  assert.match(script, /immutable snapshot/);
  assert.match(script, /Code releases require a fresh build, upload, and verification/);
  assert.match(script, /dumpD1Content/);
  assert.match(script, /--sync-content-to-git/);
  assert.doesNotMatch(script, /autoCommitContent: !argv\.includes/);
  assert.match(script, /evaluateStagingDirtyGuard\(git\)/);
  assert.match(script, /gitRefContainsCommit\("origin\/main", sha\)/);
  assert.match(script, /current HEAD is not available on origin\/main/);
  assert.doesNotMatch(script, /RELEASE_REUSE_STAGING_BUILD|restoreBuildArtifacts|uploadBuildArtifact/);
  assert.match(script, /contentSnapshotSha/);
  assert.match(script, /hashReleaseContent/);
  assert.match(script, /content\/local\/site-config\.json/);
});

test("content publish path uses D1 static-shell overlays with asset guards", async () => {
  const [script, worker, wrangler] = await Promise.all([
    fs.readFile(path.join(process.cwd(), "scripts/content/publish-content.mjs"), "utf8"),
    fs.readFile(path.join(process.cwd(), "cloudflare/worker-entry.mjs"), "utf8"),
    fs.readFile(path.join(process.cwd(), "wrangler.toml"), "utf8"),
  ]);
  assert.match(script, /fetchLiveBuildId/);
  assert.match(script, /prepareContentPublishSnapshot/);
  assert.match(script, /targetWorkerBuildSource/);
  assert.match(script, /active .* code/);
  assert.match(script, /sha: buildSource\.sha/);
  assert.match(script, /executionSource: git/);
  assert.match(script, /\$\{args\.env\}-d1-snapshot/);
  assert.match(script, /--sync-content-to-git/);
  assert.doesNotMatch(script, /autoCommitContent: !argv\.includes/);
  assert.match(script, /hashContentInput/);
  assert.match(script, /contentInputSha/);
  assert.match(script, /RUNTIME_CONTENT_INPUT_REL_PATHS/);
  assert.match(script, /content\/generated\/publication-baseline\.json/);
  assert.match(script, /assertPublicationSnapshot/);
  assert.match(script, /workerCodeSha/);
  assert.match(script, /skipping build and upload/);
  assert.match(script, /copyStagingOverlayToProduction/);
  assert.match(script, /NEXT_BUILD_ID/);
  assert.match(script, /cachedBuildIdForWorker/);
  assert.match(script, /collectReferencedNextStaticFiles/);
  assert.match(script, /text\/javascript/);
  assert.match(script, /assertReferencedAssetsExist/);
  assert.match(script, /rollbackFailedOverlayWrite/);
  assert.match(script, /static_shell_overlays/);
  assert.match(script, /static_shell_overlay_snapshots/);
  assert.match(script, /prepareOverlayDiff/);
  assert.match(script, /restoreOverlaySnapshot/);
  assert.match(script, /verifyOverlayServing/);
  assert.match(script, /--from-staging/);
  assert.match(worker, /x-static-overlay/);
  assert.match(worker, /fetchStaticOverlay/);
  assert.match(worker, /tryServeNextStaticAsset/);
  assert.match(worker, /\/_next\/static\//);
  assert.match(worker, /max-age=31536000, immutable/);
  assert.match(worker, /STATIC_SHELL_OVERLAY/);
  assert.match(worker, /cloneStaticRequest\(request, currentUrl, "GET"\)/);
  assert.match(worker, /request\.method === "HEAD" \? null : res\.body/);
  assert.match(wrangler, /STATIC_SHELL_OVERLAY = "1"/);
});

test("smart release CLI and package scripts expose content production copy", async () => {
  const [releaseSite, releaseStatus, liveStatus, packageJson] = await Promise.all([
    fs.readFile(path.join(process.cwd(), "scripts/release/release-site.mjs"), "utf8"),
    fs.readFile(path.join(process.cwd(), "scripts/release/release-status.mjs"), "utf8"),
    fs.readFile(path.join(process.cwd(), "scripts/_lib/release-live-status.mjs"), "utf8"),
    fs.readFile(path.join(process.cwd(), "package.json"), "utf8"),
  ]);
  assert.match(releaseSite, /buildLiveReleaseStatus/);
  assert.match(releaseStatus, /Route Parity|routeParity|DEFAULT_RELEASE_ROUTES/);
  assert.match(liveStatus, /deriveLiveReleasePlan/);
  assert.match(liveStatus, /RUNTIME_CONTENT_INPUT_REL_PATHS/);
  assert.match(liveStatus, /publish-content-production/);
  assert.match(liveStatus, /publish:content:prod/);
  assert.match(liveStatus, /publish-content-production-from-staging/);
  assert.match(liveStatus, /publish:content:prod:from-staging/);
  assert.match(liveStatus, /publish-now-production-from-staging/);
  assert.match(packageJson, /"publish:now:prod:from-staging"/);
  assert.match(packageJson, /"release:site"/);
  assert.match(packageJson, /"release:status"/);
  assert.match(packageJson, /"publish:content:prod"/);
  assert.match(packageJson, /"publish:content:prod:from-staging"/);
  assert.match(packageJson, /"release:staging:sync-git"/);
  assert.match(packageJson, /"publish:content:staging:sync-git"/);
});

test("a full release prepares a matching overlay before activation and never republishes drafts", async () => {
  const script = await fs.readFile(
    path.join(process.cwd(), "scripts/release/release-cloudflare.mjs"),
    "utf8",
  );
  assert.doesNotMatch(script, /clearContentOverlayAfterCodeDeploy/);
  assert.match(script, /await readPublishedBaseline\(args\.env, previousWorker\)/);
  assert.match(script, /materializePublicationSnapshot\(releaseRoot, previousBaseline\)/);
  // The build dates pages by these files, so they get their save times first.
  const written = script.indexOf("materializePublicationSnapshot(releaseRoot, previousBaseline)");
  const dated = script.indexOf("await datePublishedContent(args.env, releaseRoot, previousBaseline");
  assert.ok(written < dated && dated < script.indexOf('run("npm", ["run", "prebuild"], { cwd: releaseRoot'));
  // Only then are the dates that the build finds stored with the publication.
  assert.match(script, /contentDated = await datePublishedContent\(args\.env, releaseRoot, previousBaseline, "release-cloudflare"\)/);
  assert.match(script, /await prepareCodeOverlay\(\{[^}]*\bcontentDated,/);
  assert.match(script, /publicationSha: pinnedPublication\.sha/);
  assert.ok(script.indexOf("await prepareCodeOverlay") < script.indexOf("DEPLOY_EXPECT_VERSION_ID"));
  const promotion = await fs.readFile(path.join(process.cwd(), "scripts/release/release-from-staging.mjs"), "utf8");
  assert.doesNotMatch(promotion, /publish:content:prod|validate-publication\.mjs/);
});
