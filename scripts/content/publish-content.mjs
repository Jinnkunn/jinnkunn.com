#!/usr/bin/env node

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

import { ACCESS_RULES_PATH, assertGitCopyCanPublish, assertNoAccessRulesInTree } from "../_lib/content-git-export.mjs";
import { readConfirmation } from "../_lib/content-overwrite-guard.mjs";
import { loadProjectEnv } from "../_lib/load-project-env.mjs";
import { readActiveDeployment } from "../_lib/cloudflare-api.mjs";
import { linkReleasePackages, packageCacheRoot } from "../_lib/release-packages.mjs";
import { prepareImmutableReleaseSnapshot, removeImmutableReleaseSnapshot } from "../_lib/release-workspace.mjs";
import { effectiveCodeSha } from "../_lib/deploy-metadata.mjs";
import { createNextAuthSessionCookie } from "../_lib/site-admin-auth-cookie.mjs";
import { d1DatabaseIdForEnv } from "../_lib/wrangler-d1.mjs";
import { verifyOverlayContent, verifyStaticAssetResponses } from "../_lib/overlay-serving-verification.mjs";
import { activeOverlayTable, PRIVATE_PASSWORD_SHELL_PREFIX, STATIC_POLICY_PATH, versionedOverlay } from "../../lib/shared/static-release.ts";
import { listPasswordShellFiles } from "../build/export-static-shell-assets.mjs";
import { activateVerifiedOverlay, prepareOverlayGeneration, readOverlayPointer, switchOverlayPointer, validateOverlayCandidate } from "../_lib/versioned-overlay.mjs";
import { datePublishedFiles, materializePublicationSnapshot, readPublicationSnapshot, validatePublishedSnapshot } from "../_lib/publication-snapshot-files.mjs";
import { differingPaths, evaluatePublishedCopy, planPublishedCopy, publishedCopyLines } from "../_lib/published-content-guard.mjs";
import { assertPublicationReady } from "../../lib/shared/publication-validation.ts";
import { ALL_PUBLICATION_SCOPE, publicationCandidate } from "../../lib/shared/publication-scope.ts";
import { assertPublicationSnapshot, PUBLICATION_BASELINE_PATH, publicationSearchSnapshot, publicationSnapshot } from "../../lib/shared/publication-snapshot.mjs";
import { publicationPageDates } from "../../lib/shared/publication-sitemap.ts";
import {
  acquireReleaseLock,
  formatHeldLock,
  recordRemoteReleaseHistory,
} from "../_lib/release-control-plane.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../..");
const WRANGLER_TOML = path.join(ROOT, "wrangler.toml");
const ENVIRONMENTS = new Set(["staging", "production"]);
const OVERLAY_STATUS_PATH = "/__static/content-overlay-status.json";
const RUNTIME_CONTENT_INPUT_REL_PATHS = new Set(["content/generated/publication-baseline.json"]);
const RELEASE_HISTORY_PATH = path.join(
  ROOT,
  ".cache",
  "release",
  "release-history.jsonl",
);

function parseArgs(argv = process.argv.slice(2)) {
  const rawEnv =
    argv.find((arg) => arg.startsWith("--env="))?.slice("--env=".length) ||
    "staging";
  const env = ENVIRONMENTS.has(rawEnv) ? rawEnv : "staging";
  return {
    env,
    dryRun: argv.includes("--dry-run"),
    skipBuild: argv.includes("--skip-build"),
    skipVerify: argv.includes("--skip-verify"),
    // Normal content publish treats the target D1 as the content source and
    // never turns database edits into git commits. Use these flags only for
    // explicit backup / recovery workflows.
    syncContentToGit: argv.includes("--sync-content-to-git"),
    autoCommitContent: argv.includes("--auto-commit-content"),
    rollback: argv.includes("--rollback"),
    clear: argv.includes("--clear"),
    fromStaging: argv.includes("--from-staging"),
    listSnapshots: argv.includes("--list-snapshots"),
    snapshotId:
      argv.find((arg) => arg.startsWith("--snapshot="))?.slice("--snapshot=".length) ||
      "",
  };
}

function run(command, args, options = {}) {
  const capture = Boolean(options.capture);
  const result = spawnSync(command, args, {
    cwd: options.cwd || ROOT,
    encoding: "utf8",
    env: { ...process.env, ...(options.env || {}) },
    stdio: capture ? ["ignore", "pipe", "pipe"] : "inherit",
  });
  const output = `${result.stdout || ""}${result.stderr || ""}`;
  if (result.status !== 0) {
    const label = options.label || [command, ...args].join(" ");
    throw new Error(`${label} failed${output ? `\n${output}` : ""}`);
  }
  return output;
}

function staticRootFor(root = ROOT) {
  return path.join(root, ".open-next", "assets", "__static");
}

function logPhase(message) {
  console.log(`[publish-content] ${message}`);
}

function gitValue(args) {
  return run("git", args, { capture: true, label: `git ${args.join(" ")}` }).trim();
}

function parsePorcelainPath(line) {
  const raw = String(line || "").slice(3).trim();
  const arrow = " -> ";
  return raw.includes(arrow) ? raw.split(arrow).at(-1).trim() : raw;
}

function readGitState() {
  const sha = gitValue(["rev-parse", "HEAD"]);
  const branchRaw = gitValue(["rev-parse", "--abbrev-ref", "HEAD"]);
  const status = run("git", ["status", "--porcelain"], {
    capture: true,
    label: "git status --porcelain",
  });
  const dirtyFiles = status
    .split(/\r?\n/)
    .filter(Boolean)
    .map(parsePorcelainPath);
  return {
    sha,
    branch: branchRaw === "HEAD" ? "detached" : branchRaw,
    dirty: dirtyFiles.length > 0,
    dirtyFiles,
  };
}

function sha1(value) {
  return crypto.createHash("sha1").update(value).digest("hex");
}

function readEnv(name) {
  return String(process.env[name] || "").trim();
}

function accountId() {
  return readEnv("CLOUDFLARE_ACCOUNT_ID") || readEnv("CF_ACCOUNT_ID");
}

function apiToken() {
  return readEnv("CLOUDFLARE_API_TOKEN") || readEnv("CF_API_TOKEN");
}

function databaseIdForEnv(env) {
  // Resolve by binding name, not block position: env.staging also declares
  // SITE_ADMIN_DB_LIVE (the production database), so trusting the first
  // block would let a wrangler.toml reorder point staging publishes —
  // including DELETEs — at production.
  return d1DatabaseIdForEnv({ root: ROOT, env });
}

function workerNameForEnv(env) {
  const explicit = env === "staging"
    ? readEnv("CLOUDFLARE_WORKER_NAME_STAGING")
    : readEnv("CLOUDFLARE_WORKER_NAME_PRODUCTION");
  if (explicit) return explicit;
  const raw = fs.readFileSync(WRANGLER_TOML, "utf8");
  const marker = `[env.${env}]`;
  const start = raw.indexOf(marker);
  if (start < 0) return env === "staging" ? "jinnkunn-site-staging" : "jinnkunn-site";
  const rest = raw.slice(start + marker.length);
  const nextBlock = rest.search(/\n\[/);
  const block = nextBlock >= 0 ? rest.slice(0, nextBlock) : rest;
  const match = /^\s*name\s*=\s*"([^"]+)"/m.exec(block);
  return match?.[1] || (env === "staging" ? "jinnkunn-site-staging" : "jinnkunn-site");
}

async function cfD1Query({ env, sql, params = [] }) {
  const cfAccount = accountId();
  const token = apiToken();
  const databaseId = databaseIdForEnv(env);
  if (!cfAccount) throw new Error("Missing CLOUDFLARE_ACCOUNT_ID");
  if (!token) throw new Error("Missing CLOUDFLARE_API_TOKEN");
  const url = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cfAccount)}/d1/database/${encodeURIComponent(databaseId)}/query`;
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ sql, params }),
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`Cloudflare D1 returned non-JSON: ${text.slice(0, 240)}`);
  }
  if (!response.ok || payload?.success === false) {
    const errors = Array.isArray(payload?.errors)
      ? payload.errors.map((item) => item.message).join("; ")
      : text;
    throw new Error(`Cloudflare D1 query failed (${response.status}): ${errors}`);
  }
  return payload?.result;
}

async function ensureOverlayTable(env) {
  await cfD1Query({
    env,
    sql: `CREATE TABLE IF NOT EXISTS static_shell_overlays (
      asset_path TEXT PRIMARY KEY,
      body TEXT NOT NULL,
      content_type TEXT NOT NULL DEFAULT 'text/html; charset=utf-8',
      content_sha TEXT NOT NULL,
      source_sha TEXT,
      source_branch TEXT,
      updated_at INTEGER NOT NULL
    )`,
  });
  await cfD1Query({
    env,
    sql: "CREATE INDEX IF NOT EXISTS idx_static_shell_overlays_updated_at ON static_shell_overlays (updated_at DESC)",
  });
  await cfD1Query({
    env,
    sql: `CREATE TABLE IF NOT EXISTS static_shell_overlay_snapshots (
      id TEXT PRIMARY KEY,
      env TEXT NOT NULL,
      snapshot_sha TEXT NOT NULL,
      source_sha TEXT,
      source_branch TEXT,
      file_count INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      note TEXT
    )`,
  });
  await cfD1Query({
    env,
    sql: "CREATE INDEX IF NOT EXISTS idx_static_shell_overlay_snapshots_created_at ON static_shell_overlay_snapshots (created_at DESC)",
  });
  await cfD1Query({
    env,
    sql: `CREATE TABLE IF NOT EXISTS static_shell_overlay_versions (
      snapshot_id TEXT NOT NULL,
      asset_path TEXT NOT NULL,
      body TEXT NOT NULL,
      content_type TEXT NOT NULL,
      content_sha TEXT NOT NULL,
      source_sha TEXT,
      source_branch TEXT,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (snapshot_id, asset_path)
    )`,
  });
  await cfD1Query({
    env,
    sql: "CREATE INDEX IF NOT EXISTS idx_static_shell_overlay_versions_snapshot_id ON static_shell_overlay_versions (snapshot_id)",
  });
  await cfD1Query({ env, sql: fs.readFileSync(path.join(ROOT, "migrations/010_static_shell_overlay_active.sql"), "utf8") });
}

function autoCommitContent(git) {
  const contentDirty = git.dirtyFiles.filter((file) => file.startsWith("content/"));
  if (contentDirty.length === 0) return null;
  assertNoAccessRulesInTree(ROOT);
  run("git", ["add", "--", "content"], { label: "git add content/" });
  run(
    "git",
    [
      "commit",
      "-m",
      `chore(content): publish content overlay source ${git.sha.slice(0, 12)}`,
    ],
    { label: "git commit content/" },
  );
  let pushed = false;
  let pushError = "";
  try {
    run("git", ["push"], { label: "git push" });
    pushed = true;
  } catch (error) {
    pushError = error?.message || String(error);
  }
  return {
    files: contentDirty,
    newSha: gitValue(["rev-parse", "HEAD"]),
    pushed,
    pushError,
  };
}

function appendReleaseHistory(entry) {
  try {
    fs.mkdirSync(path.dirname(RELEASE_HISTORY_PATH), { recursive: true });
    fs.appendFileSync(
      RELEASE_HISTORY_PATH,
      `${JSON.stringify({ ...entry, recordedAt: new Date().toISOString() })}\n`,
      "utf8",
    );
  } catch (error) {
    console.error(
      `[publish-content] failed to append release history: ${error?.message || error}`,
    );
  }
  // Machine-independent copy in the shared control-plane D1. Best-effort and
  // self-timeboxed; never rejects, so it is safe to leave un-awaited.
  void recordRemoteReleaseHistory({
    root: ROOT,
    entry: { source: "publish-content", ...entry },
  });
}

function assertContentPublishBranch(git) {
  if (git.branch !== "main" && readEnv("ALLOW_NON_MAIN_CONTENT_PUBLISH") !== "1") {
    throw new Error(
      `Content publish must run from main, not ${git.branch}. Set ALLOW_NON_MAIN_CONTENT_PUBLISH=1 only for an intentional emergency.`,
    );
  }
}

function assertContentOnlyClean(git) {
  assertContentPublishBranch(git);
  const nonContent = git.dirtyFiles.filter((file) => !file.startsWith("content/"));
  if (nonContent.length === 0) return;
  throw new Error(
    [
      "Content publish refuses to build with non-content working-tree changes.",
      "Commit/stash these files or use the full Code Release path:",
      ...nonContent.slice(0, 12).map((file) => `  - ${file}`),
      nonContent.length > 12 ? `  (+${nonContent.length - 12} more)` : "",
    ]
      .filter(Boolean)
      .join("\n"),
  );
}

let contentPublishRoot = null;

// The snapshot is the commit the live site runs, not necessarily the one this
// checkout is on, so it gets the packages of its own lockfile.
async function prepareContentPublishSnapshot({ env, sha }) {
  contentPublishRoot = prepareImmutableReleaseSnapshot({
    repoRoot: ROOT, sha, environment: `${env}-publication`, dependencyRoots: [],
  });
  try {
    await linkReleasePackages({
      cacheRoot: packageCacheRoot(ROOT),
      label: `code ${sha.slice(0, 12)}`,
      log: logPhase,
      sourceRoot: contentPublishRoot,
    });
  } catch (error) {
    // releaseRefusal() finds this line and shows it as the reason of the job.
    console.error(`[publish-content] refused, nothing was changed: ${error.message}`);
    throw error;
  }
  return contentPublishRoot;
}

export function hashContentInput(root = ROOT) {
  const contentRoot = path.join(root, "content");
  if (!fs.existsSync(contentRoot)) return "";
  const files = [];
  function walk(absDir, relDir = "") {
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (entry.name === ".DS_Store") continue;
      const rel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (rel === "local" || rel.startsWith("local/")) continue;
      if (RUNTIME_CONTENT_INPUT_REL_PATHS.has(`content/${rel}`)) continue;
      const abs = path.join(absDir, entry.name);
      if (entry.isDirectory()) {
        walk(abs, rel);
      } else if (entry.isFile()) {
        files.push({ abs, rel: `content/${rel}` });
      }
    }
  }
  walk(contentRoot);
  files.sort((a, b) => a.rel.localeCompare(b.rel));
  const hash = crypto.createHash("sha1");
  for (const file of files) {
    hash.update(file.rel);
    hash.update("\0");
    hash.update(fs.readFileSync(file.abs));
    hash.update("\0");
  }
  return hash.digest("hex");
}

function contentOnlyDiffFrom(baseSha, headSha) {
  if (!baseSha || !headSha || baseSha === headSha) return { ok: true, files: [] };
  let output = "";
  try {
    output = run("git", ["diff", "--name-only", `${baseSha}..${headSha}`], {
      capture: true,
      label: `git diff --name-only ${baseSha}..${headSha}`,
    });
  } catch (error) {
    return {
      ok: false,
      files: [],
      error: error?.message || String(error),
    };
  }
  const files = output.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return {
    ok: files.every((file) => file.startsWith("content/")),
    files,
  };
}

export async function readTargetWorkerDeployment(env, { allowMissing = false } = {}) {
  const cfAccount = accountId();
  const token = apiToken();
  const workerName = workerNameForEnv(env);
  const active = await readActiveDeployment({
    accountId: cfAccount,
    apiToken: token,
    workerName,
  });
  if (!active && allowMissing) return null;
  const workerCodeSha = effectiveCodeSha(active?.meta);
  if (!active || !workerCodeSha) {
    throw new Error(
      `Could not read active ${env} Worker code metadata for ${workerName}. Use the full Deploy Staging / Promote Production path first.`,
    );
  }
  return {
    workerName,
    versionId: String(active.versionId || ""),
    deploymentId: String(active.deploymentId || ""),
    workerCodeSha,
    overlayKey: versionedOverlay(active.versionMessage) ? String(active.versionId) : "",
    meta: active.meta,
  };
}

export async function waitForWorkerVersion(env, versionId) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const active = await readTargetWorkerDeployment(env, { allowMissing: true });
    if (active?.versionId === versionId) return active;
    await new Promise((resolve) => setTimeout(resolve, 1_000));
  }
  throw new Error(`Could not verify active ${env} Worker version ${versionId}.`);
}

function targetWorkerBuildSource({ deployment, git }) {
  const workerCodeSha = deployment.workerCodeSha;
  if (workerCodeSha === git.sha) return git;
  try {
    run("git", ["cat-file", "-e", `${workerCodeSha}^{commit}`], {
      capture: true,
      label: `git cat-file ${workerCodeSha}`,
    });
  } catch {
    throw new Error(
      [
        `${deployment.workerName} is running code ${workerCodeSha}, but that commit is not available locally.`,
        "Fetch the repository history or use the full code release path before publishing content.",
      ].join("\n"),
    );
  }
  const branch = String(
    deployment.meta?.codeBranch ||
      deployment.meta?.sourceBranch ||
      git.branch,
  ).trim() || git.branch;
  logPhase(
    `building content against active ${deployment.workerName} code ${workerCodeSha.slice(0, 12)} instead of local HEAD ${git.sha.slice(0, 12)}`,
  );
  return {
    sha: workerCodeSha,
    branch,
    dirty: false,
    dirtyFiles: [],
  };
}

function assertWorkingTreeBuildCompatible({ deployment, env, git }) {
  if (deployment.workerCodeSha === git.sha) return deployment;
  const diff = contentOnlyDiffFrom(deployment.workerCodeSha, git.sha);
  if (diff.ok) {
    logPhase(
      `${env} Worker code ${deployment.workerCodeSha.slice(0, 12)} is compatible; local HEAD differs only in content/`,
    );
    return deployment;
  }
  const sample = diff.files.length > 0
    ? diff.files.slice(0, 12).map((file) => `  - ${file}`).join("\n")
    : diff.error || "Could not compare Worker code with local HEAD.";
  throw new Error(
    [
      `${env} Worker code is ${deployment.workerCodeSha}, but local HEAD is ${git.sha}.`,
      "Content publish is blocked because code/static files changed since the active Worker.",
      env === "staging"
        ? "Run `npm run release:staging` first, then retry content publish."
        : "Run `npm run release:prod:from-staging` first, then retry production content publish.",
      sample,
    ]
      .filter(Boolean)
      .join("\n"),
  );
}

function syncD1ToContent({ env, targetRoot = ROOT }) {
  const target = path.join(targetRoot, "content");
  logPhase(`dumping ${env} D1 content to ${path.relative(ROOT, target) || "content/"}`);
  run(
    "node",
    [
      "scripts/content/dump-content-from-db.mjs",
      "--remote",
      `--env=${env}`,
      "--quiet",
      // D1 is the source of truth for what exists, not just for what changed:
      // without --prune a post deleted in Site Admin is republished from the
      // .mdx the snapshot still carries. Not gated on --dry-run: the target
      // is the throwaway .cache/ snapshot, and a dry run has to hash the same
      // tree a real publish would build or its plan is a fiction.
      "--prune",
      // What ships must include protected pages and their access rules.
      "--include-protected",
      `--target=${target}`,
    ],
    { label: `dump ${env} D1 to content/`, cwd: ROOT },
  );
}

async function readSavedPublication(env) {
  const result = await cfD1Query({ env, sql: "SELECT rel_path, hex(body) AS body_hex FROM content_files" });
  return publicationSnapshot(Object.fromEntries(d1Rows(result).map((row) => [row.rel_path, Buffer.from(row.body_hex, "hex").toString("utf8")])));
}

function buildStaticShells({ nextBuildId, root = ROOT }) {
  logPhase(`running Next build with live build id ${nextBuildId}`);
  run("npm", ["run", "build"], {
    label: "build",
    cwd: root,
    env: { NEXT_BUILD_ID: nextBuildId, CONTENT_SYNC_MODE: "stubs", SKIP_SYNC: "0" },
  });
  logPhase("exporting classic CSS assets");
  run("node", ["scripts/build/export-classic-css-assets.mjs"], {
    label: "export classic CSS assets",
    cwd: root,
  });
  logPhase("exporting static shell assets");
  run("node", ["scripts/build/export-static-shell-assets.mjs"], {
    label: "export static shell assets",
    cwd: root,
  });
}

function walkStaticOverlayFiles(root = staticRootFor(ROOT)) {
  const out = [];
  const stack = [root];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!/\.(html|json)$/.test(entry.name)) continue;
      const rel = path.relative(root, abs).replace(/\\/g, "/");
      out.push({
        abs,
        assetPath: `/__static/${rel}`,
        contentType: entry.name.endsWith(".json")
          ? "application/json; charset=utf-8"
          : "text/html; charset=utf-8",
      });
    }
  }
  out.sort((a, b) => a.assetPath.localeCompare(b.assetPath));
  return out;
}

function nextStaticContentType(assetPath) {
  if (assetPath.endsWith(".js")) return "text/javascript; charset=utf-8";
  if (assetPath.endsWith(".css")) return "text/css; charset=utf-8";
  if (assetPath.endsWith(".json")) return "application/json; charset=utf-8";
  if (assetPath.endsWith(".svg")) return "image/svg+xml; charset=utf-8";
  return "text/plain; charset=utf-8";
}

// Next lists what each import() loads, by the ID of the imported module.
function onDemandStaticRefs(assetPath, source, imports) {
  const refs = new Set(
    imports
      .filter(({ id }) => new RegExp(`\\.bind\\([\\w$]+,${id}\\b`).test(source))
      .flatMap(({ files }) => files.map((file) => `/_next/${file}`)),
  );
  const chunks = new Set([...source.matchAll(/\.e\((\d+)\)/g)].map((match) => match[1]));
  if (refs.size < chunks.size) {
    throw new Error(`Could not find every script that ${assetPath} loads on demand.`);
  }
  return refs;
}

/**
 * Every file that the pages in `files` need from this build. The HTML does not
 * name the scripts that are loaded on demand, and the deployed Worker may only
 * have them under other names.
 */
export function collectReferencedNextStaticFiles({ files, root = ROOT }) {
  const staticRoot = path.resolve(root, ".next");
  const imports = Object.values(
    JSON.parse(fs.readFileSync(path.join(staticRoot, "react-loadable-manifest.json"), "utf8")),
  );
  const refs = new Set();
  for (const file of files) {
    if (!file.assetPath.endsWith(".html")) continue;
    const source = fs.readFileSync(file.abs, "utf8");
    for (const ref of extractNextStaticRefs(source)) refs.add(ref);
  }
  const out = [];
  // This also visits the refs that are added on the way.
  for (const assetPath of refs) {
    if (!/\.(?:css|js|json|svg)$/i.test(assetPath)) continue;
    const rel = decodeNextStaticAssetPath(assetPath);
    const abs = path.resolve(staticRoot, rel);
    if (!abs.startsWith(`${staticRoot}${path.sep}`)) {
      throw new Error(`Built HTML references an invalid local asset: ${assetPath}`);
    }
    if (!fs.existsSync(abs)) {
      throw new Error(`Built HTML references a missing local asset: ${assetPath}`);
    }
    out.push({
      abs,
      assetPath,
      contentType: nextStaticContentType(assetPath),
    });
    if (!assetPath.endsWith(".js")) continue;
    for (const ref of onDemandStaticRefs(assetPath, fs.readFileSync(abs, "utf8"), imports)) refs.add(ref);
  }
  return out.sort((a, b) => a.assetPath.localeCompare(b.assetPath));
}

export function decodeNextStaticAssetPath(assetPath) {
  const rel = String(assetPath || "").replace(/^\/_next\//, "");
  try {
    return decodeURIComponent(rel);
  } catch {
    throw new Error(`Built HTML references an invalid encoded asset: ${assetPath}`);
  }
}

export function extractNextStaticRefs(source) {
  return [
    ...new Set(
      [...String(source || "").matchAll(/\/_next\/static\/[^"'\s<>\\]+/g)]
        .map((match) => match[0])
        .map((ref) => ref.replace(/[?#].*$/, ""))
        .filter((ref) => /\.[a-z0-9]+$/i.test(ref))
        .filter(Boolean),
    ),
  ].sort();
}

function extractBuildIdFromStaticRefs(refs) {
  for (const ref of refs) {
    const match = /^\/_next\/static\/([^/]+)\/(?:_buildManifest|_ssgManifest)\.js$/i.exec(
      ref,
    );
    if (match?.[1]) return match[1];
  }
  return "";
}

export function extractNextBuildIdFromHtml(source) {
  const html = String(source || "");
  const refsBuildId = extractBuildIdFromStaticRefs(extractNextStaticRefs(html));
  if (refsBuildId) return refsBuildId;

  // App Router pages no longer reference `_buildManifest.js`. Next embeds the
  // active build id as the `b` field in the escaped RSC bootstrap payload.
  const escapedRscBuildId = /\\\"b\\\":\\\"([^"\\]+)\\\"/.exec(html)?.[1];
  if (escapedRscBuildId) return escapedRscBuildId;

  // Keep the parser useful for unescaped bootstrap payloads used by some
  // Next output modes and fixtures.
  return /["']b["']\s*:\s*["']([^"']+)["']/.exec(html)?.[1] || "";
}

function normalizeOrigin(env) {
  if (env === "staging") {
    return (
      readEnv("STAGING_CONTENT_PUBLISH_ORIGIN") ||
      readEnv("VERIFY_CF_STAGING_ORIGIN") ||
      "https://staging.jinkunchen.com"
    ).replace(/\/+$/, "");
  }
  return (
    readEnv("PRODUCTION_CONTENT_PUBLISH_ORIGIN") ||
    readEnv("SITE_ORIGIN") ||
    "https://jinkunchen.com"
  ).replace(/\/+$/, "");
}

async function stagingCookieIfNeeded(env) {
  if (env !== "staging") return "";
  const auth = await createNextAuthSessionCookie({
    secret: readEnv("NEXTAUTH_SECRET") || readEnv("AUTH_SECRET"),
    maxAge: 5 * 60,
    subjectPrefix: "content-publish",
  });
  if (!auth.ok) {
    throw new Error(`STAGING_AUTH_UNAVAILABLE: ${auth.reason} Configure the runner's staging session secret and allowed administrator identity; staging protection remains enabled.`);
  }
  return auth.cookie;
}

function cachedBuildIdForWorker(workerCodeSha) {
  const candidates = [
    path.join(ROOT, ".cache", "release", "build", workerCodeSha, ".next", "BUILD_ID"),
    path.join(
      ROOT,
      ".cache",
      "release",
      "snapshots",
      workerCodeSha.slice(0, 12),
      ".next",
      "BUILD_ID",
    ),
  ];
  for (const candidate of candidates) {
    try {
      const value = fs.readFileSync(candidate, "utf8").trim();
      if (value) return value;
    } catch {
      // Try the next local release artifact.
    }
  }
  return "";
}

async function fetchLiveBuildId(env, workerCodeSha) {
  const origin = normalizeOrigin(env);
  const cookie = await stagingCookieIfNeeded(env);
  const response = await fetch(`${origin}/`, {
    redirect: "manual",
    cache: "no-store",
    headers: cookie ? { cookie } : {},
  });
  const text = await response.text().catch(() => "");
  if (response.status !== 200) {
    throw new Error(
      `Could not read live ${env} build id from ${origin}/ (status ${response.status}).${env === "staging" && [302, 401, 403].includes(response.status) ? " Check the runner's NEXTAUTH_SECRET and allowed administrator identity against staging; do not disable authentication." : ""}`,
    );
  }
  const refs = extractNextStaticRefs(text);
  const liveBuildId = extractNextBuildIdFromHtml(text);
  if (liveBuildId) return liveBuildId;
  const fallback =
    readEnv("NEXT_BUILD_ID") || cachedBuildIdForWorker(workerCodeSha);
  if (!fallback) {
    throw new Error(
      `Could not resolve the active ${env} Next build id for Worker ${workerCodeSha}. Run the full code release path once to refresh local release artifacts.`,
    );
  }
  if (refs.length > 0) {
    logPhase(`live ${env} HTML has no build-id manifest refs; using ${fallback}`);
    return fallback;
  }
  logPhase(`live ${env} HTML has no _next/static refs; using ${fallback}`);
  return fallback;
}

async function assertReferencedAssetsExist({ env, rows }) {
  const refs = new Set();
  for (const row of rows) {
    if (row.asset_path.startsWith("/_next/static/")) refs.add(row.asset_path);
    if (!row.asset_path.endsWith(".html")) continue;
    for (const ref of extractNextStaticRefs(row.body)) refs.add(ref);
  }
  logPhase(`checking ${refs.size} referenced _next/static asset${refs.size === 1 ? "" : "s"}`);
  return verifyStaticAssetResponses({
    origin: normalizeOrigin(env), refs, cookie: await stagingCookieIfNeeded(env),
    expectedHashes: new Map(rows.map((row) => [row.asset_path, row.content_sha])),
  });
}

async function verifyOverlayServing(env, rows) {
  logPhase(`verifying ${env} public page content fingerprints`);
  const result = await verifyOverlayContent({
    origin: normalizeOrigin(env), rows, cookie: await stagingCookieIfNeeded(env),
  });
  const baseline = rows.find((row) => row.asset_path === PUBLICATION_BASELINE_PATH);
  if (baseline) {
    const snapshot = JSON.parse(baseline.body);
    if (snapshot.search) {
      const response = await fetch(`${normalizeOrigin(env)}/api/search?q=publication-version-check`, {
        headers: { cookie: await stagingCookieIfNeeded(env), "cache-control": "no-cache" },
        signal: AbortSignal.timeout(30_000),
      });
      const actual = response.headers.get("x-publication-snapshot");
      await response.arrayBuffer();
      if (!response.ok || actual !== snapshot.sha) throw new Error(`Published search version mismatch (${response.status}, ${actual || "missing version"}).`);
      result.searchSnapshotSha = actual;
    }
  }
  return result;
}

function overlaySnapshot(files) {
  const hash = crypto.createHash("sha1");
  for (const file of files) {
    const body = fs.readFileSync(file.abs);
    hash.update(file.assetPath);
    hash.update("\0");
    hash.update(body);
    hash.update("\0");
  }
  return hash.digest("hex");
}

function isMissingOverlayTableError(error) {
  return /no such table:\s*static_shell_overlay/i.test(String(error?.message || error));
}

function d1Rows(result) {
  const rows = result?.[0]?.results;
  return Array.isArray(rows) ? rows : [];
}

function chunks(values, size) {
  const out = [];
  for (let index = 0; index < values.length; index += size) {
    out.push(values.slice(index, index + size));
  }
  return out;
}

async function readOverlayMeta(env, overlayKey = "") {
  try {
    const result = await cfD1Query({
      env,
      sql: `SELECT asset_path, content_type, content_sha FROM ${activeOverlayTable(overlayKey)}`,
    });
    return new Map(
      d1Rows(result).map((row) => [
        String(row.asset_path || ""),
        {
          contentSha: String(row.content_sha || ""),
          contentType: String(row.content_type || ""),
        },
      ]),
    );
  } catch (error) {
    if (isMissingOverlayTableError(error)) return new Map();
    throw error;
  }
}

async function readOverlayRows(env, overlayKey = "") {
  try {
    const result = await cfD1Query({
      env,
      sql: `SELECT asset_path, body, content_type, content_sha, source_sha, source_branch, updated_at
        FROM ${activeOverlayTable(overlayKey)}
        ORDER BY asset_path`,
    });
    return d1Rows(result).map((row) => ({
      asset_path: String(row.asset_path || ""),
      body: String(row.body || ""),
      content_type: String(row.content_type || "text/html; charset=utf-8"),
      content_sha: String(row.content_sha || ""),
      source_sha: String(row.source_sha || ""),
      source_branch: String(row.source_branch || ""),
      updated_at: Number(row.updated_at || 0),
    })).filter((row) => row.asset_path);
  } catch (error) {
    if (isMissingOverlayTableError(error)) return [];
    throw error;
  }
}

async function readOverlayStatus(env, overlayKey = "") {
  try {
    const result = await cfD1Query({
      env,
      sql: `SELECT body FROM ${activeOverlayTable(overlayKey)} WHERE asset_path = ? LIMIT 1`,
      params: [OVERLAY_STATUS_PATH],
    });
    const body = String(d1Rows(result)[0]?.body || "");
    if (!body) return null;
    return JSON.parse(body);
  } catch (error) {
    if (isMissingOverlayTableError(error)) return null;
    throw error;
  }
}

export async function readPublishedBaseline(env, deployment) {
  if (!deployment) return null;
  const table = activeOverlayTable(deployment.overlayKey);
  try {
    const result = await cfD1Query({
      env,
      sql: `SELECT baseline.body, status.body AS status FROM ${table} baseline
        JOIN ${table} status ON status.asset_path = ? WHERE baseline.asset_path = ?`,
      params: [OVERLAY_STATUS_PATH, PUBLICATION_BASELINE_PATH],
    });
    const row = d1Rows(result)[0];
    if (!row) return null;
    const snapshot = validatePublishedSnapshot(JSON.parse(row.body));
    const status = JSON.parse(row.status);
    if (status?.ok !== true || status.env !== env || status.workerCodeSha !== deployment.workerCodeSha || status.publicationSnapshotSha !== snapshot.sha) {
      throw new Error(`${env} published baseline does not match the active Worker.`);
    }
    return snapshot;
  } catch (error) {
    if (isMissingOverlayTableError(error)) return null;
    throw error;
  }
}

export async function readStagingOverlayIdentity(overlayKey = "") {
  const table = activeOverlayTable(overlayKey);
  const result = await cfD1Query({
    env: "staging",
    sql: `SELECT status.content_sha AS status_sha, status.body AS status_body,
      baseline.content_sha AS baseline_row_sha, json_extract(baseline.body, '$.sha') AS publication_sha
      FROM ${table} status JOIN ${table} baseline ON baseline.asset_path = ?
      WHERE status.asset_path = ?`,
    params: [PUBLICATION_BASELINE_PATH, OVERLAY_STATUS_PATH],
  });
  const row = d1Rows(result)[0];
  return row ? { ...row, status: JSON.parse(row.status_body) } : null;
}

async function insertRows({ env, table, columns, rows, chunkSize = 8 }) {
  if (rows.length === 0) return 0;
  let inserted = 0;
  for (const group of chunks(rows, chunkSize)) {
    const rowSql = `(${columns.map(() => "?").join(", ")})`;
    await cfD1Query({
      env,
      sql: `INSERT OR REPLACE INTO ${table} (${columns.join(", ")}) VALUES ${group.map(() => rowSql).join(", ")}`,
      params: group.flatMap((row) => columns.map((column) => row[column] ?? null)),
    });
    inserted += group.length;
  }
  return inserted;
}

async function deleteOverlayPaths(env, assetPaths) {
  let deleted = 0;
  for (const group of chunks(assetPaths, 50)) {
    await cfD1Query({
      env,
      sql: `DELETE FROM static_shell_overlays WHERE asset_path IN (${group.map(() => "?").join(", ")})`,
      params: group,
    });
    deleted += group.length;
  }
  return deleted;
}

function buildShellOverlayRows({ files, git, updatedAt }) {
  return files.map((file) => {
    const body = fs.readFileSync(file.abs, "utf8");
    return {
      asset_path: file.assetPath,
      body,
      content_type: file.contentType,
      content_sha: sha1(body),
      source_sha: git.sha,
      source_branch: git.branch,
      updated_at: updatedAt,
    };
  });
}

function buildStatusOverlayRow({
  contentInputSha,
  publicationSnapshotSha,
  deletedShellCount,
  env,
  git,
  publishedAt,
  shellChangedCount,
  shellFileCount,
  snapshotSha,
  targetBuildId,
  updatedAt,
  workerCodeSha,
}) {
  const body = `${JSON.stringify(
    {
      ok: true,
      env,
      sourceSha: git.sha,
      sourceBranch: git.branch,
      workerCodeSha,
      targetBuildId,
      contentInputSha,
      publicationSnapshotSha,
      searchVersion: 1,
      snapshotSha,
      fileCount: shellFileCount,
      changedFiles: shellChangedCount,
      deletedFiles: deletedShellCount,
      publishedAt,
    },
    null,
    2,
  )}\n`;
  return {
    asset_path: OVERLAY_STATUS_PATH,
    body,
    content_type: "application/json; charset=utf-8",
    content_sha: sha1(body),
    source_sha: git.sha,
    source_branch: git.branch,
    updated_at: updatedAt,
  };
}

async function prepareOverlayDiff({
  contentInputSha,
  publicationBaseline,
  env,
  files,
  git,
  snapshotSha,
  targetBuildId,
  workerCodeSha,
  overlayKey,
}) {
  const updatedAt = Date.now();
  const existing = await readOverlayMeta(env, overlayKey);
  const shellRows = buildShellOverlayRows({ files, git, updatedAt });
  const shellPaths = new Set(shellRows.map((row) => row.asset_path));
  const shellChanged = shellRows.filter((row) => {
    const current = existing.get(row.asset_path);
    return !current ||
      current.contentSha !== row.content_sha ||
      current.contentType !== row.content_type;
  });
  const deleted = [...existing.keys()]
    .filter((assetPath) => assetPath !== OVERLAY_STATUS_PATH && assetPath !== PUBLICATION_BASELINE_PATH)
    .filter((assetPath) => !shellPaths.has(assetPath));
  const statusRow = buildStatusOverlayRow({
    contentInputSha,
    publicationSnapshotSha: publicationBaseline.sha,
    deletedShellCount: deleted.length,
    env,
    git,
    publishedAt: new Date(updatedAt).toISOString(),
    shellChangedCount: shellChanged.length,
    shellFileCount: shellRows.length,
    snapshotSha,
    targetBuildId,
    updatedAt,
    workerCodeSha,
  });
  const statusCurrent = existing.get(statusRow.asset_path);
  const statusChanged = !statusCurrent ||
    statusCurrent.contentSha !== statusRow.content_sha ||
    statusCurrent.contentType !== statusRow.content_type;
  const baselineBody = JSON.stringify(publicationBaseline);
  const baselineRow = { ...statusRow, asset_path: PUBLICATION_BASELINE_PATH, body: baselineBody, content_sha: sha1(baselineBody) };
  const changedRows = statusChanged ? [...shellChanged, statusRow] : [...shellChanged];
  if (existing.get(PUBLICATION_BASELINE_PATH)?.contentSha !== baselineRow.content_sha) changedRows.push(baselineRow);
  return {
    expectedRows: shellRows,
    candidateRows: [...shellRows, statusRow, baselineRow],
    verificationRows: [...shellRows, baselineRow],
    changedAssetPaths: new Set(changedRows.map((row) => row.asset_path)),
    changedRows,
    deleted,
    shellChangedCount: shellChanged.length,
    statusChanged,
    totalFiles: shellRows.length,
    updatedAt,
  };
}

async function snapshotCurrentOverlay({ env, git, note }) {
  await ensureOverlayTable(env);
  const rows = await readOverlayRows(env);
  if (rows.length === 0) return null;
  const createdAt = Date.now();
  const snapshotSha = sha1(JSON.stringify(rows.map((row) => [
    row.asset_path,
    row.content_sha,
    row.source_sha,
    row.updated_at,
  ])));
  const id = `${createdAt}-${snapshotSha.slice(0, 12)}`;
  await cfD1Query({
    env,
    sql: `INSERT OR REPLACE INTO static_shell_overlay_snapshots
      (id, env, snapshot_sha, source_sha, source_branch, file_count, created_at, note)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    params: [id, env, snapshotSha, git.sha, git.branch, rows.length, createdAt, note],
  });
  await insertRows({
    env,
    table: "static_shell_overlay_versions",
    columns: [
      "snapshot_id",
      "asset_path",
      "body",
      "content_type",
      "content_sha",
      "source_sha",
      "source_branch",
      "updated_at",
    ],
    rows: rows.map((row) => ({
      snapshot_id: id,
      ...row,
    })),
    chunkSize: 5,
  });
  await pruneOverlaySnapshots(env);
  return { id, fileCount: rows.length, snapshotSha };
}

// Every publish copies the whole shell overlay (~3.5MB) into
// static_shell_overlay_versions, and the admin console queues a publish on
// each save — without a ceiling the rollback table is what fills D1. Ten
// snapshots is far past the point where anyone rolls back by hand.
export const OVERLAY_SNAPSHOT_RETENTION = 10;

export async function pruneOverlaySnapshots(
  env,
  keep = OVERLAY_SNAPSHOT_RETENTION,
  query = cfD1Query,
  activeWorkerVersionId = "",
) {
  if (activeWorkerVersionId) {
    // Keep the current pair and the five most recent Worker rollback targets.
    await query({ env, sql: `DELETE FROM static_shell_overlay_active WHERE worker_version_id IN (
      SELECT worker_version_id FROM static_shell_overlay_active WHERE worker_version_id <> ?
      ORDER BY updated_at DESC LIMIT -1 OFFSET 5)`, params: [activeWorkerVersionId] });
  }
  const result = await query({
    env,
    sql: `SELECT id FROM static_shell_overlay_snapshots WHERE id IN (
      SELECT id FROM static_shell_overlay_snapshots ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ?)
      AND NOT EXISTS (SELECT 1 FROM static_shell_overlay_active WHERE id = snapshot_id OR id = previous_snapshot_id)`,
    params: [keep],
  });
  const expired = d1Rows(result).map((row) => String(row.id || "")).filter(Boolean);
  if (expired.length === 0) return 0;
  for (const group of chunks(expired, 20)) {
    const placeholders = group.map(() => "?").join(", ");
    // Bodies first: a snapshot row without its versions is a rollback target
    // that fails at restore time, which is worse than no row at all.
    await query({
      env,
      sql: `DELETE FROM static_shell_overlay_versions WHERE snapshot_id IN (${placeholders})`,
      params: group,
    });
    await query({
      env,
      sql: `DELETE FROM static_shell_overlay_snapshots WHERE id IN (${placeholders})`,
      params: group,
    });
  }
  logPhase(`pruned ${expired.length} overlay snapshot${expired.length === 1 ? "" : "s"} beyond the newest ${keep}`);
  return expired.length;
}

async function applyOverlayDiff({ env, diff, git, dryRun }) {
  if (dryRun) {
    return {
      backupSnapshot: null,
      deleted: diff.deleted.length,
      uploaded: diff.changedRows.length,
      unchanged: diff.totalFiles - diff.shellChangedCount,
    };
  }
  if (diff.changedRows.length === 0 && diff.deleted.length === 0) {
    return {
      backupSnapshot: null,
      deleted: 0,
      uploaded: 0,
      unchanged: diff.totalFiles,
    };
  }
  logPhase(`creating D1 overlay table for ${env}`);
  await ensureOverlayTable(env);
  const backupSnapshot = await snapshotCurrentOverlay({
    env,
    git,
    note: "before content overlay publish",
  });
  try {
    if (diff.deleted.length > 0) {
      logPhase(`deleting ${diff.deleted.length} stale overlay file${diff.deleted.length === 1 ? "" : "s"}`);
      await deleteOverlayPaths(env, diff.deleted);
    }
    if (diff.changedRows.length > 0) {
      logPhase(`uploading ${diff.changedRows.length} changed overlay file${diff.changedRows.length === 1 ? "" : "s"}`);
      await insertRows({
        env,
        table: "static_shell_overlays",
        columns: [
          "asset_path",
          "body",
          "content_type",
          "content_sha",
          "source_sha",
          "source_branch",
          "updated_at",
        ],
        rows: diff.changedRows,
        chunkSize: 5,
      });
    }
  } catch (error) {
    await rollbackFailedOverlayWrite({ env, backupSnapshot });
    throw new Error(
      `Content overlay write failed and the previous ${env} overlay was restored: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  return {
    backupSnapshot,
    deleted: diff.deleted.length,
    uploaded: diff.changedRows.length,
    unchanged: diff.totalFiles - diff.shellChangedCount,
  };
}

async function latestOverlaySnapshotId(env) {
  const result = await cfD1Query({
    env,
    sql: "SELECT id FROM static_shell_overlay_snapshots ORDER BY created_at DESC LIMIT 1",
  });
  return String(d1Rows(result)[0]?.id || "");
}

async function readSnapshotRows(env, snapshotId) {
  const result = await cfD1Query({
    env,
    sql: `SELECT asset_path, body, content_type, content_sha, source_sha, source_branch, updated_at
      FROM static_shell_overlay_versions
      WHERE snapshot_id = ?
      ORDER BY asset_path`,
    params: [snapshotId],
  });
  return d1Rows(result).map((row) => ({
    asset_path: String(row.asset_path || ""),
    body: String(row.body || ""),
    content_type: String(row.content_type || "text/html; charset=utf-8"),
    content_sha: String(row.content_sha || ""),
    source_sha: String(row.source_sha || ""),
    source_branch: String(row.source_branch || ""),
    updated_at: Number(row.updated_at || 0),
  })).filter((row) => row.asset_path);
}

async function rollbackFailedOverlayWrite({ env, backupSnapshot }) {
  const rows = backupSnapshot?.id
    ? await readSnapshotRows(env, backupSnapshot.id)
    : [];
  await cfD1Query({ env, sql: "DELETE FROM static_shell_overlays" });
  if (rows.length === 0) return;
  await insertRows({
    env,
    table: "static_shell_overlays",
    columns: [
      "asset_path",
      "body",
      "content_type",
      "content_sha",
      "source_sha",
      "source_branch",
      "updated_at",
    ],
    rows,
    chunkSize: 5,
  });
}

async function restoreOverlaySnapshot({ env, git, requestedSnapshotId, dryRun }) {
  if (!dryRun) await ensureOverlayTable(env);
  const worker = await readTargetWorkerDeployment(env);
  const current = worker.overlayKey ? await readOverlayPointer(cfD1Query, env, worker.overlayKey) : null;
  const snapshotId = requestedSnapshotId || (current ? current.previousId : await latestOverlaySnapshotId(env));
  if (!snapshotId) throw new Error(`No overlay snapshot found for ${env}.`);
  const rows = await readSnapshotRows(env, snapshotId);
  if (rows.length === 0) {
    throw new Error(`Overlay snapshot ${snapshotId} has no rows.`);
  }
  if (current) {
    const candidate = JSON.parse(rows.find((row) => row.asset_path === OVERLAY_STATUS_PATH)?.body || "null");
    const active = await readOverlayStatus(env, worker.overlayKey);
    validateOverlayCandidate(rows, { env, workerCodeSha: worker.workerCodeSha, publicationSha: candidate?.publicationSnapshotSha });
    if (!active || candidate.targetBuildId !== active.targetBuildId || snapshotId === current.id) {
      throw new Error("Snapshot does not match this Worker build. Roll back the matching Worker version instead.");
    }
    const serving = dryRun ? null : await activateVerifiedOverlay({ query: cfD1Query, env, workerVersionId: worker.overlayKey, candidateId: snapshotId, current, verify: async () => {
      const result = await verifyOverlayServing(env, rows);
      await assertReferencedAssetsExist({ env, rows });
      return result;
    } });
    return { backupSnapshot: { id: current.id }, restored: rows.length, snapshotId, serving };
  }
  if (dryRun) {
    return { backupSnapshot: null, restored: rows.length, snapshotId };
  }
  const backupSnapshot = await snapshotCurrentOverlay({
    env,
    git,
    note: `before content overlay rollback to ${snapshotId}`,
  });
  await cfD1Query({ env, sql: "DELETE FROM static_shell_overlays" });
  await insertRows({
    env,
    table: "static_shell_overlays",
    columns: [
      "asset_path",
      "body",
      "content_type",
      "content_sha",
      "source_sha",
      "source_branch",
      "updated_at",
    ],
    rows,
    chunkSize: 5,
  });
  return { backupSnapshot, restored: rows.length, snapshotId };
}

async function clearOverlay({ env, git, dryRun }) {
  const worker = await readTargetWorkerDeployment(env);
  if (worker.overlayKey) throw new Error("Cannot clear a versioned overlay. Roll back to the matching verified generation instead.");
  await ensureOverlayTable(env);
  const rows = await readOverlayRows(env);
  if (dryRun) return { backupSnapshot: null, cleared: rows.length };
  const backupSnapshot = await snapshotCurrentOverlay({
    env,
    git,
    note: "before content overlay clear",
  });
  await cfD1Query({ env, sql: "DELETE FROM static_shell_overlays" });
  return { backupSnapshot, cleared: rows.length };
}

async function listOverlaySnapshots(env) {
  await ensureOverlayTable(env);
  const result = await cfD1Query({
    env,
    sql: `SELECT id, snapshot_sha, source_sha, source_branch, file_count, created_at, note
      FROM static_shell_overlay_snapshots
      ORDER BY created_at DESC
      LIMIT 12`,
  });
  return d1Rows(result);
}

function rewriteStatusRowForProduction({ row, git, productionWorker }) {
  const updatedAt = Date.now();
  let status = {};
  try {
    status = JSON.parse(row.body || "{}");
  } catch {
    status = {};
  }
  const body = `${JSON.stringify(
    {
      ...status,
      ok: true,
      env: "production",
      copiedFromEnv: "staging",
      copiedFromSnapshotSha: status.snapshotSha || "",
      copiedFromPublishedAt: status.publishedAt || "",
      sourceSha: status.sourceSha || git.sha,
      sourceBranch: status.sourceBranch || git.branch,
      workerCodeSha: productionWorker.workerCodeSha,
      productionWorkerVersionId: productionWorker.versionId,
      publishedAt: new Date(updatedAt).toISOString(),
    },
    null,
    2,
  )}\n`;
  return {
    ...row,
    body,
    content_type: "application/json; charset=utf-8",
    content_sha: sha1(body),
    source_sha: status.sourceSha || git.sha,
    source_branch: status.sourceBranch || git.branch,
    updated_at: updatedAt,
  };
}

// What an environment publishes right now, whichever code release put it there.
// The pointer is read first: if someone publishes in between, activation finds
// a different one and stops.
async function readServedPublication(env, overlayKey) {
  const pointer = overlayKey ? await readOverlayPointer(cfD1Query, env, overlayKey) : null;
  let rows = [];
  try {
    rows = d1Rows(await cfD1Query({
      env,
      sql: `SELECT asset_path, body FROM ${activeOverlayTable(overlayKey)} WHERE asset_path IN (?, ?)`,
      params: [PUBLICATION_BASELINE_PATH, OVERLAY_STATUS_PATH],
    }));
  } catch (error) {
    if (!isMissingOverlayTableError(error)) throw error;
  }
  const document = (assetPath) =>
    JSON.parse(rows.find((row) => row.asset_path === assetPath)?.body || "null");
  const baseline = document(PUBLICATION_BASELINE_PATH);
  return {
    pointer,
    snapshot: baseline ? validatePublishedSnapshot(baseline) : null,
    overlaySha: String(document(OVERLAY_STATUS_PATH)?.snapshotSha || ""),
  };
}

// Every save on record for these pages. Each path is bound twice, and D1 takes
// at most 100 parameters per query.
/** Every save on record for these files: the current text and its earlier versions. */
export async function readSaves(env, paths) {
  const rows = [];
  for (const group of chunks(paths, 50)) {
    const list = group.map(() => "?").join(", ");
    rows.push(...d1Rows(await cfD1Query({
      env,
      sql: `SELECT rel_path, sha, updated_at, 1 AS is_current
          FROM content_files WHERE rel_path IN (${list})
        UNION ALL
        SELECT rel_path, sha, updated_at, 0 AS is_current
          FROM content_files_history WHERE rel_path IN (${list})`,
      params: [...group, ...group],
    })));
  }
  return rows;
}

/**
 * Gives the content files of a release workspace the times their texts were
 * saved in `env`. The build that follows dates each page by its files, and they
 * were all written a moment ago.
 *
 * True when every file now has its save time, or the mark for having none. Only
 * then may the dates that the build finds be stored with the publication
 * (`buildOverlayCandidate`). Wrong dates are not worth a failed publication, so
 * a database that cannot be read only costs the dates: the pages then have none.
 * Only for a release workspace, never the operator's checkout.
 */
export async function datePublishedContent(env, releaseRoot, baseline, label = "publish-content") {
  const files = Object.keys(baseline.sources);
  let saves = null;
  try {
    saves = await readSaves(env, files);
  } catch (error) {
    console.warn(`[${label}] could not read when the published files were saved; the sitemap gives their pages no date: ${error?.message || error}`);
  }
  try {
    const undated = datePublishedFiles(releaseRoot, baseline, saves ?? []);
    if (saves) {
      console.log(`[${label}] dated ${files.length - undated.length} of ${files.length} published files by when they were saved`);
      if (undated.length > 0) {
        console.warn(`[${label}] no save on record for ${undated.join(", ")}; the sitemap gives their pages no date`);
      }
    }
    return true;
  } catch (error) {
    console.warn(`[${label}] could not date the published files; no page dates are stored with this publication: ${error?.message || error}`);
    return false;
  }
}

// Production is usually the newer side, so list what the copy would change
// there and refuse unless staging is newer or the operator confirmed this list.
async function reviewStagingCopy({ confirmation, dryRun, productionWorker, staging }) {
  const served = await readServedPublication("production", productionWorker.overlayKey);
  const paths = differingPaths(staging, served.snapshot);
  const plan = planPublishedCopy({
    production: served.snapshot,
    productionOverlaySha: served.overlaySha,
    saves: {
      production: await readSaves("production", paths),
      staging: await readSaves("staging", paths),
    },
    staging,
  });
  const guard = evaluatePublishedCopy({ confirmation, plan });
  const refused = !dryRun && !guard.ok;
  (refused ? console.error : console.log)(publishedCopyLines({ dryRun, guard, plan }).join("\n"));
  return { guard, plan, refused, reviewedPointer: served.pointer };
}

// Production already serves versioned content: rebuild staging's snapshot for
// the code production runs, and publish that as a new version.
async function publishStagingSnapshot({ git, productionWorker, publicationBaseline, reviewedPointer, skipVerify }) {
  const buildSource = targetWorkerBuildSource({ deployment: productionWorker, git });
  const releaseRoot = await prepareContentPublishSnapshot({ env: "production", sha: buildSource.sha });
  materializePublicationSnapshot(releaseRoot, publicationBaseline);
  const liveBuildId = (await readOverlayStatus("production", productionWorker.overlayKey))?.targetBuildId;
  if (!liveBuildId) throw new Error("The active production overlay has no verified build ID.");
  const contentInputSha = hashContentInput(releaseRoot);
  // These texts were written on staging, so that is where their saves are.
  const contentDated = await datePublishedContent("staging", releaseRoot, publicationBaseline);
  buildStaticShells({ nextBuildId: liveBuildId, root: releaseRoot });
  return publishBuiltOverlay({ env: "production", releaseRoot, git: buildSource, publicationBaseline,
    targetWorker: productionWorker, contentInputSha, liveBuildId, contentDated, reviewedPointer, skipVerify });
}

async function copyStagingOverlayToProduction({ git, confirmation, dryRun, skipVerify }) {
  const stagingWorker = await readTargetWorkerDeployment("staging");
  const stagingRows = await readOverlayRows("staging", stagingWorker.overlayKey);
  if (stagingRows.length === 0) {
    throw new Error("No staging content overlay exists. Publish content to staging first.");
  }
  const baseline = stagingRows.find((row) => row.asset_path === PUBLICATION_BASELINE_PATH);
  if (!baseline) throw new Error("Staging publication baseline is missing. Republish staging content first.");
  const publicationBaseline = validatePublishedSnapshot(JSON.parse(baseline.body));
  assertPublicationReady(publicationBaseline);
  const stagingStatus = JSON.parse(stagingRows.find((row) => row.asset_path === OVERLAY_STATUS_PATH)?.body || "null");
  if (!stagingStatus?.ok) {
    throw new Error("Staging content overlay status is missing or unhealthy.");
  }
  const requiredCodeSha = String(stagingStatus.workerCodeSha || "").trim();
  if (!requiredCodeSha) {
    throw new Error(
      "Staging overlay was published by an older script without workerCodeSha. Republish staging content first.",
    );
  }
  const productionWorker = await readTargetWorkerDeployment("production");
  const { guard, plan, refused, reviewedPointer } = await reviewStagingCopy({
    confirmation, dryRun, productionWorker, staging: publicationBaseline,
  });
  if (refused) return { guard, plan, refused };
  if (productionWorker.workerCodeSha !== requiredCodeSha) {
    throw new Error(
      [
        "Production Worker code does not match the verified staging content overlay.",
        `  production: ${productionWorker.workerCodeSha}`,
        `  staging overlay expects: ${requiredCodeSha}`,
        "",
        "Run `npm run release:prod:from-staging` first, then publish the same content overlay to production.",
      ].join("\n"),
    );
  }

  if (productionWorker.overlayKey) {
    if (dryRun) return { copied: stagingRows.length, assets: { checked: 0 }, guard, plan, productionWorker, stagingStatus, backupSnapshot: null };
    const result = await publishStagingSnapshot({ git, productionWorker, publicationBaseline, reviewedPointer, skipVerify });
    return { copied: result.fileCount, assets: result.assets, guard, plan, productionWorker, stagingStatus, serving: result.serving, backupSnapshot: result.upload.backupSnapshot };
  }

  const copiedRows = stagingRows.map((row) =>
    row.asset_path === "/__static/content-overlay-status.json"
      ? rewriteStatusRowForProduction({ row, git, productionWorker })
      : {
          ...row,
          source_sha: stagingStatus.sourceSha || row.source_sha || git.sha,
          source_branch: stagingStatus.sourceBranch || row.source_branch || git.branch,
          updated_at: Date.now(),
        },
  );
  const assets = skipVerify
    ? { checked: 0 }
    : await assertReferencedAssetsExist({
        env: "production",
        rows: copiedRows,
      });
  if (dryRun) {
    return {
      assets,
      backupSnapshot: null,
      copied: copiedRows.length,
      guard,
      plan,
      productionWorker,
      stagingStatus,
    };
  }
  await ensureOverlayTable("production");
  const backupSnapshot = await snapshotCurrentOverlay({
    env: "production",
    git,
    note: "before content overlay copy from staging",
  });
  // Same restore-on-failure contract as applyOverlayDiff: a network failure
  // between the DELETE and the chunked inserts must not leave production
  // serving a partial overlay until someone runs the rollback by hand.
  try {
    await cfD1Query({ env: "production", sql: "DELETE FROM static_shell_overlays" });
    await insertRows({
      env: "production",
      table: "static_shell_overlays",
      columns: [
        "asset_path",
        "body",
        "content_type",
        "content_sha",
        "source_sha",
        "source_branch",
        "updated_at",
      ],
      rows: copiedRows,
      chunkSize: 5,
    });
  } catch (error) {
    await rollbackFailedOverlayWrite({ env: "production", backupSnapshot });
    throw new Error(
      `Content overlay copy to production failed and the previous production overlay was restored: ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  let serving = null;
  if (!skipVerify) {
    try {
      serving = await verifyOverlayServing("production", copiedRows);
    } catch (error) {
      await rollbackFailedOverlayWrite({ env: "production", backupSnapshot });
      throw new Error(
        `Production overlay verification failed after the copy from staging and the previous production overlay was restored: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }
  return {
    assets,
    backupSnapshot,
    copied: copiedRows.length,
    guard,
    plan,
    productionWorker,
    serving,
    stagingStatus,
  };
}

let heldReleaseLock = null;

/**
 * The dates of a publication's pages, as its build found them, or nothing when
 * that build could not know them. `contentDated` says that the content files had
 * their save times when the build ran (`datePublishedContent`).
 */
export function readPageDates({ releaseRoot, publicationBaseline, contentDated }) {
  if (!contentDated) return null;
  try {
    return publicationPageDates(
      publicationBaseline,
      JSON.parse(fs.readFileSync(path.join(releaseRoot, "content/generated/content-routes.json"), "utf8")),
    );
  } catch (error) {
    console.warn(`[publish-content] no page dates are stored with this publication: ${error?.message || error}`);
    return null;
  }
}

async function buildOverlayCandidate({ env, releaseRoot, git, publicationBaseline, targetWorker, contentInputSha, liveBuildId, contentDated = false }) {
  const shellFiles = walkStaticOverlayFiles(staticRootFor(releaseRoot));
  if (shellFiles.length === 0) throw new Error("No static shell files found to publish.");
  if (targetWorker.overlayKey) {
    const policyFile = shellFiles.find((file) => file.assetPath === STATIC_POLICY_PATH);
    if (!policyFile) throw new Error("Missing exported protection policy.");
    const policy = JSON.parse(fs.readFileSync(policyFile.abs, "utf8"));
    shellFiles.push(...listPasswordShellFiles(releaseRoot, policy));
  }
  const nextStaticFiles = collectReferencedNextStaticFiles({ files: shellFiles, root: releaseRoot });
  const files = [...shellFiles, ...nextStaticFiles].sort((a, b) => a.assetPath.localeCompare(b.assetPath));
  const snapshotSha = overlaySnapshot(files);
  const pageDates = readPageDates({ releaseRoot, publicationBaseline, contentDated });
  const diff = await prepareOverlayDiff({
    contentInputSha,
    publicationBaseline: {
      ...publicationBaseline,
      search: publicationSearchSnapshot(
        publicationBaseline,
        JSON.parse(fs.readFileSync(path.join(releaseRoot, "content/generated/search-index.json"), "utf8")),
        JSON.parse(fs.readFileSync(path.join(releaseRoot, "content/generated/routes-manifest.json"), "utf8")),
      ),
      // Read by the sitemaps, which take their pages from the search index above.
      ...(pageDates && { sitemap: pageDates }),
    },
    env,
    files,
    git,
    snapshotSha,
    targetBuildId: liveBuildId,
    workerCodeSha: targetWorker.workerCodeSha,
    overlayKey: targetWorker.overlayKey,
  });
  const status = validateOverlayCandidate(diff.candidateRows, {
    env, workerCodeSha: targetWorker.workerCodeSha, publicationSha: publicationBaseline.sha,
  });
  return { shellFiles, files, nextStaticFiles, snapshotSha, diff, status };
}

async function assertCompatibleResources({ env, diff }) {
  const stagedPaths = new Set(diff.expectedRows.map((row) => row.asset_path));
  const refs = new Set(diff.expectedRows.filter((row) => row.asset_path.endsWith(".html")).flatMap((row) => extractNextStaticRefs(row.body)));
  const headers = { cookie: await stagingCookieIfNeeded(env) };
  for (const ref of refs) {
    if (stagedPaths.has(ref)) continue;
    const response = await fetch(`${normalizeOrigin(env)}${ref}`, { method: "HEAD", redirect: "manual", headers, signal: AbortSignal.timeout(15_000) });
    if (!response.ok) throw new Error(`Release candidate references missing static asset: ${ref}`);
  }
}

// `reviewedPointer` is the publication an operator agreed to replace. Without
// it, whatever is active once the build is done gets replaced.
async function publishBuiltOverlay({ env, releaseRoot, git, publicationBaseline, targetWorker,
  contentInputSha, liveBuildId, contentDated = false, reviewedPointer = null, dryRun = false, skipVerify = false }) {
  const { files, nextStaticFiles, snapshotSha, diff, status } = await buildOverlayCandidate({ env, releaseRoot, git, publicationBaseline, targetWorker, contentInputSha, liveBuildId, contentDated });
  if (targetWorker.overlayKey && !dryRun) {
    if (skipVerify) throw new Error("Versioned publications require verification.");
    await ensureOverlayTable(env);
    const current = reviewedPointer ?? await readOverlayPointer(cfD1Query, env, targetWorker.overlayKey);
    await assertCompatibleResources({ env, diff });
    logPhase(`uploading ${diff.candidateRows.length} files into an inactive overlay generation`);
    const candidate = await prepareOverlayGeneration({ query: cfD1Query, env, rows: diff.candidateRows, status, git, note: "verified content candidate" });
    const active = await readTargetWorkerDeployment(env);
    if (active.versionId !== targetWorker.versionId || active.deploymentId !== targetWorker.deploymentId) {
      throw new Error("Worker changed during content preparation. Review and publish again.");
    }
    logPhase("activating verified content generation");
    const serving = await activateVerifiedOverlay({ query: cfD1Query, env, workerVersionId: targetWorker.overlayKey, candidateId: candidate.id, current, verify: async () => {
      const result = await verifyOverlayServing(env, diff.verificationRows);
      await assertReferencedAssetsExist({ env, rows: diff.expectedRows });
      return result;
    } });
    await pruneOverlaySnapshots(env, OVERLAY_SNAPSHOT_RETENTION, cfD1Query, targetWorker.overlayKey).catch((error) => console.warn(`[publish-content] snapshot cleanup warning: ${error.message}`));
    return { snapshotSha, fileCount: files.length, serving, assets: { checked: nextStaticFiles.length }, upload: {
      uploaded: diff.changedRows.length, deleted: diff.deleted.length, unchanged: diff.totalFiles - diff.shellChangedCount, backupSnapshot: current.id ? { id: current.id } : null,
    } };
  }
  const upload = await applyOverlayDiff({ env, diff, git, dryRun });
  let serving = null;
  let assets = { checked: nextStaticFiles.length };
  try {
    if (!dryRun && !skipVerify) {
      serving = await verifyOverlayServing(env, diff.verificationRows);
      assets = await assertReferencedAssetsExist({ env, rows: diff.expectedRows });
    }
  } catch (error) {
    if (upload.uploaded > 0 || upload.deleted > 0) {
      await rollbackFailedOverlayWrite({ env, backupSnapshot: upload.backupSnapshot });
      throw new Error(`Content overlay verification failed and the previous ${env} overlay was restored: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
    }
    throw error;
  }
  return { snapshotSha, fileCount: files.length, upload, assets, serving };
}

export function assertPackagedReleaseAssets({ releaseRoot = ROOT, shellFiles = walkStaticOverlayFiles(staticRootFor(releaseRoot)), files = [...shellFiles, ...collectReferencedNextStaticFiles({ files: shellFiles, root: releaseRoot })] } = {}) {
  const assetsRoot = path.resolve(releaseRoot, ".open-next/assets");
  if (!shellFiles.some((file) => file.assetPath === "/__static/index.html")) throw new Error("Worker artifact is missing its home shell.");
  for (const file of files) {
    const bundled = file.assetPath.startsWith("/_next/static/")
      ? path.join(assetsRoot, "_next", decodeNextStaticAssetPath(file.assetPath))
      : path.join(assetsRoot, file.assetPath);
    if (file.assetPath.startsWith(`${PRIVATE_PASSWORD_SHELL_PREFIX}/`)) {
      if (fs.existsSync(bundled)) throw new Error(`Private password page was bundled as a public asset: ${file.assetPath}`);
      continue;
    }
    if (!fs.existsSync(bundled) || !fs.readFileSync(bundled).equals(fs.readFileSync(file.abs))) {
      throw new Error(`Worker artifact does not contain the verified release asset: ${file.assetPath}`);
    }
  }
  for (const ref of new Set(shellFiles.filter((file) => file.assetPath.endsWith(".html")).flatMap((file) => extractNextStaticRefs(fs.readFileSync(file.abs, "utf8"))))) {
    const bundled = path.resolve(assetsRoot, `_next/${decodeNextStaticAssetPath(ref)}`);
    if (!bundled.startsWith(`${assetsRoot}${path.sep}`) || !fs.existsSync(bundled)) {
      throw new Error(`Worker artifact is missing referenced static asset: ${ref}`);
    }
  }
}

// The inactive Worker ID is unique. Its pointer cannot affect the old Worker.
export async function prepareCodeOverlay({ env, releaseRoot, git, versionId, publicationSha, contentInputSha, contentDated = false }) {
  if (!versionId) throw new Error("Missing uploaded Worker version ID.");
  const targetWorker = { overlayKey: versionId, workerCodeSha: git.sha };
  const publicationBaseline = readPublicationSnapshot(releaseRoot);
  assertPublicationSnapshot(publicationBaseline, publicationSha);
  const liveBuildId = fs.readFileSync(path.join(releaseRoot, ".next/BUILD_ID"), "utf8").trim();
  if (!liveBuildId) throw new Error("Release artifact is missing its Next build ID.");
  const { diff, files, shellFiles, status } = await buildOverlayCandidate({ env, releaseRoot, git, publicationBaseline, targetWorker, contentInputSha, liveBuildId, contentDated });
  assertPackagedReleaseAssets({ releaseRoot, shellFiles, files });
  await ensureOverlayTable(env);
  const prepared = await prepareOverlayGeneration({ query: cfD1Query, env, rows: diff.candidateRows, status, git, note: `prepared Worker ${versionId}` });
  await switchOverlayPointer({ query: cfD1Query, env, workerVersionId: versionId, expectedId: "", nextId: prepared.id });
  return {
    publicationSnapshotSha: publicationBaseline.sha,
    snapshotSha: prepared.snapshotSha,
    generationId: prepared.id,
    files: files.length,
    async verify() {
      const active = await waitForWorkerVersion(env, versionId);
      if (active.overlayKey !== versionId) throw new Error("Unexpected deployed Worker version metadata.");
      const serving = await verifyOverlayServing(env, diff.verificationRows);
      await assertReferencedAssetsExist({ env, rows: diff.expectedRows });
      return serving;
    },
    async cleanup() {
      await pruneOverlaySnapshots(env, OVERLAY_SNAPSHOT_RETENTION, cfD1Query, versionId).catch((error) => console.warn(`[publish-content] snapshot cleanup warning: ${error.message}`));
    },
  };
}

async function main() {
  const args = parseArgs();
  loadProjectEnv({ cwd: ROOT, override: true, files: [".env"] });

  // Cross-process mutual exclusion with any other release/publish targeting
  // the same environment (runner job, laptop CLI, fallback workflow). A child
  // spawned by a script that already holds the lock inherits it instead.
  if (!args.dryRun && !args.listSnapshots) {
    const mode = args.fromStaging
      ? " --from-staging"
      : args.rollback
        ? " --rollback"
        : args.clear
          ? " --clear"
          : "";
    const lock = await acquireReleaseLock({
      root: ROOT,
      environment: args.env,
      operation: `publish-content ${args.env}${mode}`,
    });
    if (!lock.ok) {
      console.error(`[publish-content] ${formatHeldLock(lock.held)}`);
      process.exitCode = 1;
      return;
    }
    heldReleaseLock = lock;
  }

  if (args.listSnapshots) {
    const snapshots = await listOverlaySnapshots(args.env);
    console.log(JSON.stringify({ ok: true, env: args.env, snapshots }, null, 2));
    return;
  }

  if (args.rollback) {
    const git = readGitState();
    const rollback = await restoreOverlaySnapshot({
      env: args.env,
      git,
      requestedSnapshotId: args.snapshotId,
      dryRun: args.dryRun,
    });
    const serving = rollback.serving ?? (
      args.dryRun || args.skipVerify
        ? null
        : await verifyOverlayServing(args.env, await readSnapshotRows(args.env, rollback.snapshotId)));
    if (!args.dryRun) {
      appendReleaseHistory({
        env: args.env,
        sha: git.sha,
        branch: git.branch,
        overlayBackupSnapshotId: rollback.backupSnapshot?.id || "",
        overlayRollbackSnapshotId: rollback.snapshotId,
        note: `content overlay rolled back (${rollback.restored} files)`,
      });
    }
    console.log(
      JSON.stringify(
        {
          ok: true,
          env: args.env,
          dryRun: args.dryRun,
          operation: "rollback",
          source: git,
          rollback,
          serving,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (args.clear) {
    const git = readGitState();
    const cleared = await clearOverlay({
      env: args.env,
      git,
      dryRun: args.dryRun,
    });
    if (!args.dryRun) {
      appendReleaseHistory({
        env: args.env,
        sha: git.sha,
        branch: git.branch,
        overlayBackupSnapshotId: cleared.backupSnapshot?.id || "",
        note: `content overlay cleared (${cleared.cleared} files)`,
      });
    }
    console.log(
      JSON.stringify(
        {
          ok: true,
          env: args.env,
          dryRun: args.dryRun,
          operation: "clear",
          source: git,
          cleared,
        },
        null,
        2,
      ),
    );
    return;
  }

  if (args.fromStaging) {
    if (args.env !== "production") {
      throw new Error("--from-staging only supports --env=production.");
    }
    const git = readGitState();
    assertContentOnlyClean(git);
    const copied = await copyStagingOverlayToProduction({
      git,
      confirmation: readConfirmation(),
      dryRun: args.dryRun,
      skipVerify: args.skipVerify,
    });
    if (copied.refused) {
      process.exitCode = 1;
      return;
    }
    if (!args.dryRun) {
      appendReleaseHistory({
        env: "production",
        sha: copied.stagingStatus?.sourceSha || git.sha,
        branch: copied.stagingStatus?.sourceBranch || git.branch,
        overlaySnapshotSha: copied.stagingStatus?.snapshotSha || "",
        overlayBackupSnapshotId: copied.backupSnapshot?.id || "",
        note: `content overlay copied from staging (${copied.copied} files)`,
      });
    }
    console.log(
      JSON.stringify(
        {
          ok: true,
          env: "production",
          dryRun: args.dryRun,
          operation: "copy-from-staging",
          source: git,
          stagingOverlay: {
            sourceSha: copied.stagingStatus?.sourceSha || "",
            workerCodeSha: copied.stagingStatus?.workerCodeSha || "",
            contentInputSha: copied.stagingStatus?.contentInputSha || "",
            targetBuildId: copied.stagingStatus?.targetBuildId || "",
            snapshotSha: copied.stagingStatus?.snapshotSha || "",
          },
          productionWorker: {
            codeSha: copied.productionWorker.workerCodeSha,
            versionId: copied.productionWorker.versionId,
          },
          plan: copied.plan,
          guard: copied.guard,
          copied: copied.copied,
          referencedAssetsChecked: copied.assets.checked,
          backupSnapshotId: copied.backupSnapshot?.id || "",
          serving: copied.serving || null,
        },
        null,
        2,
      ),
    );
    return;
  }

  let git = readGitState();
  const useD1Snapshot = !args.syncContentToGit;
  if (useD1Snapshot) assertContentPublishBranch(git);
  else {
    assertContentOnlyClean(git);
    assertGitCopyCanPublish((await readSavedPublication(args.env)).sources[ACCESS_RULES_PATH], args.env);
  }
  if (args.env === "staging" && args.syncContentToGit) {
    git = readGitState();
  }
  let contentAutoCommit = null;
  if (git.dirty && args.autoCommitContent && !args.dryRun) {
    contentAutoCommit = autoCommitContent(git);
    git = readGitState();
  }
  if (useD1Snapshot) assertContentPublishBranch(git);
  else assertContentOnlyClean(git);

  const targetWorker = await readTargetWorkerDeployment(args.env);
  const buildSource = useD1Snapshot
    ? targetWorkerBuildSource({ deployment: targetWorker, git })
    : git;
  if (!useD1Snapshot) {
    assertWorkingTreeBuildCompatible({
      deployment: targetWorker,
      env: args.env,
      git,
    });
  }
  const releaseRoot = useD1Snapshot
    ? await prepareContentPublishSnapshot({ env: args.env, sha: buildSource.sha })
    : ROOT;
  const scope = readEnv("CONTENT_PUBLICATION_SCOPE") || ALL_PUBLICATION_SCOPE;
  const expectedBaseline = readEnv("CONTENT_PUBLICATION_EXPECT_BASELINE");
  if (expectedBaseline || scope !== ALL_PUBLICATION_SCOPE) {
    if (!useD1Snapshot || !/^[a-f0-9]{64}$/.test(expectedBaseline) || !/^[a-f0-9]{64}$/.test(readEnv("CONTENT_PUBLICATION_EXPECT_SNAPSHOT"))) {
      throw new Error("Reviewed publication requires both the live and candidate identities.");
    }
    if (args.skipVerify || args.skipBuild) throw new Error("Reviewed publication requires a fresh build and verification.");
    const live = await readPublishedBaseline(args.env, targetWorker);
    if (live?.sha !== expectedBaseline) throw new Error("PUBLICATION_BASELINE_CHANGED: Live content changed after review. Review the publication again.");
    materializePublicationSnapshot(releaseRoot, publicationCandidate(await readSavedPublication(args.env), live, scope));
  } else if (useD1Snapshot) {
    syncD1ToContent({ env: args.env, targetRoot: releaseRoot });
  }
  if (useD1Snapshot) {
    logPhase(
      `using ${args.env} D1 snapshot at ${path.relative(ROOT, releaseRoot)}; git content files are left untouched`,
    );
  }

  const publicationBaseline = readPublicationSnapshot(releaseRoot);
  assertPublicationSnapshot(publicationBaseline, process.env.CONTENT_PUBLICATION_EXPECT_SNAPSHOT);
  assertPublicationReady(publicationBaseline);
  const contentInputSha = hashContentInput(releaseRoot);
  const currentStatus = await readOverlayStatus(args.env, targetWorker.overlayKey);
  const liveBuildId = args.skipBuild ? "" : targetWorker.overlayKey
    ? currentStatus?.targetBuildId
    : await fetchLiveBuildId(args.env, targetWorker.workerCodeSha);
  if (!args.skipBuild && !liveBuildId) throw new Error("The active publication has no verified build ID.");
  if (
    currentStatus?.ok === true &&
    currentStatus.contentInputSha === contentInputSha &&
    currentStatus.publicationSnapshotSha === publicationBaseline.sha &&
    currentStatus.searchVersion === 1 &&
    currentStatus.workerCodeSha === targetWorker.workerCodeSha &&
    currentStatus.targetBuildId === liveBuildId
  ) {
    logPhase("content overlay is already current; skipping build and upload");
    const serving = args.dryRun || args.skipVerify
      ? null : await verifyOverlayServing(args.env, await readOverlayRows(args.env, targetWorker.overlayKey));
    if (serving?.searchSnapshotSha === publicationBaseline.sha) logPhase(`frontend verified ${publicationBaseline.sha}`);
    console.log(
      JSON.stringify(
        {
          ok: true,
          env: args.env,
          dryRun: args.dryRun,
          operation: "noop",
          skippedBuild: true,
          source: buildSource,
          executionSource: git,
          contentAutoCommit,
          contentInputSha,
          liveBuildId,
          workerCodeSha: targetWorker.workerCodeSha,
          snapshotSha: currentStatus.snapshotSha || "",
          files: Number(currentStatus.fileCount || 0),
          referencedAssetsChecked: 0,
          uploaded: 0,
          deleted: 0,
          unchanged: Number(currentStatus.fileCount || 0),
          backupSnapshotId: "",
          serving,
        },
        null,
        2,
      ),
    );
    return;
  }
  let contentDated = false;
  if (!args.skipBuild) {
    // The snapshot is this run's own; a checkout keeps the times of its files.
    if (useD1Snapshot) contentDated = await datePublishedContent(args.env, releaseRoot, publicationBaseline);
    buildStaticShells({ nextBuildId: liveBuildId, root: releaseRoot });
  }
  const { snapshotSha, fileCount, upload, assets, serving } = await publishBuiltOverlay({
    env: args.env, releaseRoot, git: buildSource, publicationBaseline, targetWorker, contentInputSha,
    liveBuildId, contentDated, dryRun: args.dryRun, skipVerify: args.skipVerify,
  });
  if (serving?.searchSnapshotSha === publicationBaseline.sha) logPhase(`frontend verified ${publicationBaseline.sha}`);

  if (!args.dryRun) {
    appendReleaseHistory({
      env: args.env,
      sha: buildSource.sha,
      branch: buildSource.branch,
      dirty: false,
      overlaySnapshotSha: snapshotSha,
      overlayBackupSnapshotId: upload.backupSnapshot?.id || "",
      ...(serving?.searchSnapshotSha === publicationBaseline.sha && targetWorker.versionId ? {
        deployedVersionId: targetWorker.versionId,
        publicVerification: { snapshotSha: publicationBaseline.sha },
      } : {}),
      note: upload.uploaded === 0 && upload.deleted === 0
        ? `content overlay unchanged (${fileCount} files)`
        : `content overlay published (${upload.uploaded} changed, ${upload.deleted} deleted)`,
    });
  }

  console.log(
    JSON.stringify(
      {
        ok: true,
        env: args.env,
        dryRun: args.dryRun,
        source: buildSource,
        executionSource: git,
        contentAutoCommit,
        contentSourceMode: useD1Snapshot
          ? `${args.env}-d1-snapshot`
          : args.syncContentToGit
            ? `${args.env}-d1-git-sync`
            : "git",
        contentInputSha,
        workerCodeSha: targetWorker.workerCodeSha,
        liveBuildId,
        snapshotSha,
        files: fileCount,
        referencedAssetsChecked: assets.checked,
        uploaded: upload.uploaded,
        deleted: upload.deleted,
        unchanged: upload.unchanged,
        backupSnapshotId: upload.backupSnapshot?.id || "",
        serving,
      },
      null,
      2,
    ),
  );
}

// Only self-run when invoked as a script so tests can import the helpers.
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main()
    .catch((error) => {
      try {
        const { dryRun, env } = parseArgs();
        // The shared history is a live database, so a dry run stays out of it.
        if (!dryRun) {
          appendReleaseHistory({
            env,
            sha: gitValue(["rev-parse", "HEAD"]) || "unknown",
            failure: String(error?.message || error).split("\n")[0]?.slice(0, 240) ?? "unknown",
            note: "content overlay publish failed",
          });
        }
      } catch {
        // Keep the real error visible.
      }
      console.error(error?.stack || String(error));
      // exitCode instead of exit(): the lock release and the in-flight remote
      // history write below still need the event loop.
      process.exitCode = 1;
    })
    .finally(async () => {
      if (contentPublishRoot) {
        try { removeImmutableReleaseSnapshot({ repoRoot: ROOT, snapshotRoot: contentPublishRoot }); }
        catch (error) { console.warn(`[publish-content] release workspace cleanup warning: ${error.message}`); }
      }
      await heldReleaseLock?.release();
    });
}
