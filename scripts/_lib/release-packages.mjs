// The npm packages that release jobs build with: one set per package-lock.json.
//
// A content publish rebuilds the commit the live site runs, which can be older
// than main, and each commit has to be built with the packages its own lockfile
// asks for. A set is installed once, in a new folder, and gets its final name
// only when it is complete, so it never changes under a running build.
//
// The release agent uses this file before any package is installed, so it may
// only import Node built-ins.

import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { prepareSnapshotDependencies } from "./release-workspace.mjs";

// main, staging and production can each need a different set.
const SETS_TO_KEEP = 3;
const SET_NAME = /^(root|workspace)-[0-9a-f]{16}-node\d+$/;
const UNFINISHED_PREFIX = "installing-";
const UNFINISHED_MAX_AGE_MS = 60 * 60 * 1000;
const INSTALL_LIMIT_SECONDS = 10 * 60;

// npm's own defaults take more than a minute to give up without a network. The
// http log level also lists the requests that failed, see installProblem().
const INSTALL_ARGS = [
  "ci",
  "--prefer-offline",
  "--no-audit",
  "--no-fund",
  "--loglevel=http",
  "--fetch-retries=2",
  "--fetch-retry-mintimeout=1000",
  "--fetch-retry-maxtimeout=5000",
];

// Packages may run scripts while they are installed. They get what npm needs,
// not the release credentials.
const INSTALL_ENV =
  /^(PATH|HOME|USER|LOGNAME|SHELL|TMPDIR|LANG|LC_ALL|(HTTPS?|ALL|NO)_PROXY|NODE_EXTRA_CA_CERTS)$/i;

/**
 * Jobs run in a clone that is deleted afterwards, so the agent tells them where
 * the lasting cache is.
 */
export function packageCacheRoot(repoRoot) {
  return path.resolve(
    process.env.RELEASE_PACKAGE_CACHE || path.join(repoRoot, ".cache", "release", "packages"),
  );
}

/**
 * Links the packages that `<sourceRoot>/<directory>/package-lock.json` asks for
 * into that directory, and installs them in the cache first if they are missing.
 * Throws when that is not possible; other packages are never used instead.
 *
 * @param {object} options
 * @param {string} options.cacheRoot see packageCacheRoot()
 * @param {string} [options.directory] "" for the site, "apps/workspace" for Site Admin
 * @param {string} options.label the source the packages are for, as the log should name it
 * @param {(line: string) => void} options.log
 * @param {string} options.sourceRoot a tree without node_modules
 */
export async function linkReleasePackages({ cacheRoot, directory = "", label, log, sourceRoot }) {
  // prepareSnapshotDependencies() would keep them without a word.
  if (fs.existsSync(path.join(sourceRoot, directory, "node_modules"))) {
    throw new Error(`${path.join(sourceRoot, directory)} already has other npm packages`);
  }
  const set = await ensureSet({ cacheRoot, directory, label, log, sourceRoot });
  prepareSnapshotDependencies(set, sourceRoot, directory);
}

/** Returns the folder of the set, which has the same layout as the repository. */
async function ensureSet({ cacheRoot, directory, label, log, sourceRoot }) {
  const lockfile = fs.readFileSync(path.join(sourceRoot, directory, "package-lock.json"), "utf8");
  const locked = JSON.parse(lockfile).packages;
  const nextVersion = locked["node_modules/next"]?.version;
  const what = nextVersion ? `Next ${nextVersion}` : directory;
  const say = (message) => log(`npm packages for ${label}: ${message}`);

  // A package that is compiled during installation only works with that Node.
  const set = [
    directory ? "workspace" : "root",
    createHash("sha256").update(lockfile).digest("hex").slice(0, 16),
    `node${process.versions.node.split(".")[0]}`,
  ].join("-");
  const root = path.join(cacheRoot, set);

  if (isComplete(root, directory, nextVersion)) {
    say(`${what} from the package cache, set ${set}`);
  } else {
    if (fs.existsSync(root)) {
      say(`set ${set} in the package cache is damaged and will be replaced`);
      await remove(root);
    }
    say(`${what} is not in the package cache yet, installing it`);
    const started = Date.now();
    try {
      await installSet({ cacheRoot, directory, locked, nextVersion, root, say, sourceRoot });
    } catch (error) {
      throw new Error(`could not install the npm packages for ${label} (${what}): ${error.message}`);
    }
    say(`${what} installed in ${secondsSince(started)} s, set ${set}`);
  }

  try {
    const now = new Date();
    fs.utimesSync(root, now, now);
    await removeOldSets(cacheRoot, say);
  } catch (error) {
    say(`could not tidy up the package cache (${error.message})`);
  }
  return root;
}

function isComplete(root, directory, nextVersion) {
  const installed = path.join(root, directory, "node_modules");
  // npm writes this file at the end of an installation.
  if (!fs.existsSync(path.join(installed, ".package-lock.json"))) return false;
  if (!nextVersion) return true;
  try {
    const manifest = fs.readFileSync(path.join(installed, "next", "package.json"), "utf8");
    return JSON.parse(manifest).version === nextVersion;
  } catch {
    return false;
  }
}

async function installSet({ cacheRoot, directory, locked, nextVersion, root, say, sourceRoot }) {
  fs.mkdirSync(cacheRoot, { recursive: true });
  const unfinished = fs.mkdtempSync(path.join(cacheRoot, UNFINISHED_PREFIX));
  try {
    copyManifests({ directory, from: sourceRoot, locked, to: unfinished });
    await runInstall(path.join(unfinished, directory), say);
    if (!isComplete(unfinished, directory, nextVersion)) {
      throw new Error("npm ci reported success, but packages are missing");
    }
    try {
      fs.renameSync(unfinished, root);
    } catch (error) {
      // Another process may have installed the same set in the meantime.
      if (!isComplete(root, directory, nextVersion)) throw error;
    }
  } finally {
    // removeOldSets() tries again later.
    await remove(unfinished).catch(() => undefined);
  }
}

/** npm ci only needs the manifests, including those of the local packages it links. */
function copyManifests({ directory, from, locked, to }) {
  const folders = Object.values(locked).filter((entry) => entry.link).map((entry) => entry.resolved);
  const files = [
    "package.json",
    "package-lock.json",
    ".npmrc",
    ...folders.map((folder) => path.join(folder, "package.json")),
  ].map((file) => path.join(directory, file));
  for (const file of files) {
    if (!fs.existsSync(path.join(from, file))) continue;
    fs.mkdirSync(path.dirname(path.join(to, file)), { recursive: true });
    fs.copyFileSync(path.join(from, file), path.join(to, file));
  }
}

function runInstall(cwd, say) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const npm = spawn("npm", INSTALL_ARGS, {
      cwd,
      env: {
        ...Object.fromEntries(Object.entries(process.env).filter(([name]) => INSTALL_ENV.test(name))),
        // Before 0.35, sharp tried to compile itself on a machine that has libvips.
        SHARP_IGNORE_GLOBAL_LIBVIPS: "1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    // The timeout option of spawn() would keep this process waiting when npm
    // cannot be started at all.
    setTimeout(() => npm.kill("SIGKILL"), INSTALL_LIMIT_SECONDS * 1000).unref();
    let output = "";
    for (const stream of [npm.stdout, npm.stderr]) {
      stream.setEncoding("utf8").on("data", (chunk) => {
        output += chunk;
      });
    }
    npm.on("error", (error) => reject(new Error(`npm could not be started (${error.message})`)));
    npm.on("close", (code, signal) => {
      if (code === 0) {
        resolve();
        return;
      }
      const errors = output.split(/\r?\n/).filter((line) => /^npm error \S/.test(line));
      for (const line of errors.slice(0, 20)) say(line);
      reject(new Error(
        signal
          ? `npm ci was stopped by ${signal} after ${secondsSince(started)} s, the limit is ${INSTALL_LIMIT_SECONDS} s`
          : installProblem(output, errors, code),
      ));
    });
  });
}

function installProblem(output, errors, code) {
  // Without a network some npm versions only say "This is an error with npm
  // itself", so look at the requests as well.
  const lost = [...output.matchAll(/ attempt \d+ failed with (\S+)/g)].map((match) => match[1]);
  const npmCode = /^npm error code (\S+)/m.exec(output)?.[1];
  if (lost.length > 0 && (!npmCode || lost.includes(npmCode))) {
    return `the npm registry could not be reached (${npmCode || lost.at(-1)})`;
  }
  const words = errors.slice(0, 3).map((line) => line.replace(/^npm error /, "")).join("; ");
  return `npm ci failed with status ${code}${words ? ` (${words.slice(0, 400)})` : ""}`;
}

/** Keeps the sets used last and only ever touches folders this file created. */
async function removeOldSets(cacheRoot, say) {
  const folders = fs.readdirSync(cacheRoot, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => ({ name, usedAt: fs.statSync(path.join(cacheRoot, name)).mtimeMs }))
    .sort((a, b) => b.usedAt - a.usedAt);
  const kept = { root: 0, workspace: 0 };
  for (const { name, usedAt } of folders) {
    const kind = SET_NAME.exec(name)?.[1];
    const old = kind
      ? ++kept[kind] > SETS_TO_KEEP
      : name.startsWith(UNFINISHED_PREFIX) && Date.now() - usedAt > UNFINISHED_MAX_AGE_MS;
    if (!old) continue;
    await remove(path.join(cacheRoot, name));
    say(`removed ${name} from the package cache, it was not used recently`);
  }
}

/** Asynchronous, because a set has tens of thousands of files and the agent has to stay reachable. */
function remove(folder) {
  return fs.promises.rm(folder, { force: true, recursive: true });
}

function secondsSince(started) {
  return Math.round((Date.now() - started) / 1000);
}
