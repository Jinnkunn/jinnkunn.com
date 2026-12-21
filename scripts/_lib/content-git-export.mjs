// What may leave D1 for a git-tracked tree.
//
// This repository is public, so exporting a file into `content/` publishes it.
// Access rules hold password verifiers and protected pages hold the text those
// passwords gate, so neither may be exported. Releases are unaffected: they
// build in a throwaway snapshot and explicitly ask for the full content.
//
// Dependency-free ESM without .ts imports: the snapshot workflow runs the
// export on whatever Node 22 the runner ships.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { canonicalizeRoutePath, pageAccessPath } from "../../lib/shared/route-utils.mjs";

export const ACCESS_RULES_PATH = "filesystem/protected-routes.json";

// middleware.ts and lib/protected-routes.ts import this file statically, so git
// keeps an empty list instead of no file at all.
export const EMPTY_ACCESS_RULES = "[]\n";

const JSON_SOURCE_ROUTES = {
  "home.json": "/",
  "now.json": "/now",
  "calendar-public.json": "/calendar",
};

const accessKey = (route) => pageAccessPath(canonicalizeRoutePath(route)).toLowerCase();

function routeForSource(relPath) {
  if (Object.hasOwn(JSON_SOURCE_ROUTES, relPath)) return JSON_SOURCE_ROUTES[relPath];
  // components/<name>.mdx is the body of the /<name> page.
  const [, dir, slug] = /^(pages|posts|components)\/(.+)\.[^./]+$/.exec(relPath) || [];
  if (!slug) return "";
  return dir === "posts" ? `/blog/${slug}` : `/${slug}`;
}

function protectedPathsFrom(rulesBody) {
  let rules = null;
  try {
    rules = JSON.parse(rulesBody);
  } catch {
    // handled below: unreadable rules must stop the caller, not count as none
  }
  if (!Array.isArray(rules)) {
    throw new Error(`${ACCESS_RULES_PATH} is not a readable list, so protected pages cannot be identified`);
  }
  return rules.map((rule) => {
    const rulePath = accessKey(String(rule?.path ?? ""));
    if (!rulePath) {
      throw new Error(`a rule in ${ACCESS_RULES_PATH} has no path, so its page cannot be identified`);
    }
    return rulePath;
  });
}

/**
 * Split D1 rows into what git may hold and what must stay out of it.
 * Every rule covers its children whatever its mode, matching
 * `findProtectedMatch` (lib/routes/strategy.ts).
 * @param {{ relPath: string, bytes: Buffer }[]} rows
 * @returns {{ rows: { relPath: string, bytes: Buffer }[], withheld: string[] }}
 */
export function splitRowsForGit(rows) {
  if (rows.length === 0) return { rows: [], withheld: [] };
  const rules = rows.find((row) => row.relPath === ACCESS_RULES_PATH);
  if (!rules) {
    throw new Error(`D1 has no ${ACCESS_RULES_PATH}, so protected pages cannot be identified`);
  }
  const protectedPaths = protectedPathsFrom(rules.bytes.toString("utf8"));
  const kept = [];
  const withheld = [];
  for (const row of rows) {
    if (row.relPath === ACCESS_RULES_PATH) {
      kept.push({ relPath: row.relPath, bytes: Buffer.from(EMPTY_ACCESS_RULES) });
      continue;
    }
    const route = accessKey(routeForSource(row.relPath));
    const covered = route && protectedPaths.some((rule) => route === rule || route.startsWith(`${rule}/`));
    if (covered) withheld.push(row.relPath);
    else kept.push(row);
  }
  return { rows: kept, withheld };
}

function enclosingGitRoot(target) {
  for (let dir = path.resolve(target); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, ".git"))) return dir;
    if (dir === path.dirname(dir)) return "";
  }
}

/**
 * A full dump may only land where git cannot pick it up: outside any checkout,
 * or in an ignored folder such as `.cache/`.
 */
export function assertUntrackedTarget(target) {
  const gitRoot = enclosingGitRoot(target);
  if (!gitRoot) return;
  const ignored = spawnSync("git", ["-C", gitRoot, "check-ignore", "-q", "--", path.resolve(target)]);
  if (ignored.status === 0) return;
  throw new Error(`refusing to write protected content into ${target}: it is not in an ignored folder and this repository is public`);
}

/** Stricter, for data that has to outlive a checkout: `git clean` empties ignored folders too. */
export function assertOutsideGit(target) {
  const gitRoot = enclosingGitRoot(target);
  if (gitRoot) throw new Error(`refusing to keep private data in ${target}: it is inside the git checkout ${gitRoot}`);
}

/**
 * Access rules go live together with the content they were published with, so
 * publishing git's copy would take protected pages and their rules off the site.
 * @param {string} rulesBody the environment's own rules, as stored in D1
 */
export function assertGitCopyCanPublish(rulesBody, env) {
  if (protectedPathsFrom(rulesBody).length === 0) return;
  throw new Error(`refusing to publish content/ from git: it leaves out ${env}'s protected pages and access rules. Publish without --sync-content-to-git`);
}

/** Last check before a script commits `content/` on its own. */
export function assertNoAccessRulesInTree(root) {
  const file = path.join(root, "content", ACCESS_RULES_PATH);
  let rules = null;
  try {
    rules = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    // handled below
  }
  if (Array.isArray(rules) && rules.length === 0) return;
  throw new Error(`refusing to commit content/: ${ACCESS_RULES_PATH} must be an empty list because this repository is public`);
}
