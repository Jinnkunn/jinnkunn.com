// The release machine used to build with whatever packages somebody had installed
// there last. After a dependency upgrade every content publish put old frontend
// code back on the site, and reported success.

import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { linkReleasePackages, packageCacheRoot } from "../../scripts/_lib/release-packages.mjs";
import { prepareJobPackages } from "../../scripts/release/release-agent.mjs";

const AGENT = fileURLToPath(new URL("../../scripts/release/release-agent.mjs", import.meta.url));

// Stands in for npm. `npm ci` creates what the lockfile lists, or does what
// outcome.json says. `npm run` is the job and prints what it was given.
const FAKE_NPM = `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const args = process.argv.slice(2);
const call = { args, cwd: process.cwd(), env: Object.keys(process.env) };
fs.appendFileSync(path.join(__dirname, "calls.jsonl"), JSON.stringify(call) + "\\n");
const nextIn = (folder) => JSON.parse(fs.readFileSync(folder + "/next/package.json", "utf8")).version;
if (args[0] === "run") {
  console.log("job builds with Next " + nextIn("node_modules") + ", cache " + process.env.RELEASE_PACKAGE_CACHE);
  process.exit();
}
const outcome = path.join(__dirname, "outcome.json");
if (fs.existsSync(outcome)) {
  const { exit = 1, output = "", signal } = JSON.parse(fs.readFileSync(outcome, "utf8"));
  fs.writeSync(2, output);
  fs.mkdirSync("node_modules/half-installed", { recursive: true });
  if (signal) process.kill(process.pid, signal);
  else process.exit(exit);
}
for (const [folder, entry] of Object.entries(JSON.parse(fs.readFileSync("package-lock.json", "utf8")).packages)) {
  if (!folder.startsWith("node_modules/")) continue;
  if (entry.link) {
    fs.accessSync(path.join(entry.resolved, "package.json"));
    fs.mkdirSync(path.dirname(folder), { recursive: true });
    fs.symlinkSync(path.relative(path.dirname(folder), entry.resolved), folder);
  } else {
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, "package.json"), JSON.stringify({ version: entry.version }));
  }
}
fs.writeFileSync("node_modules/.package-lock.json", "{}");
`;

const request = (attempt, code) =>
  `npm http fetch GET https://registry.npmjs.org/next/-/next-16.5.3.tgz attempt ${attempt} failed with ${code}\n`;
// What npm 11 and npm 10 print without a network.
const OFFLINE = `${request(1, "ENOTFOUND")}${request(2, "ENOTFOUND")}${request(3, "ENOTFOUND")}npm error code ENOTFOUND
npm error syscall getaddrinfo
npm error network This is a problem related to network connectivity.
`;
const OFFLINE_UNCLEAR = `${request(1, "ENOTFOUND")}${request(2, "ENOTFOUND")}${request(3, "ENOTFOUND")}npm error Exit handler never called!
npm error This is an error with npm itself. Please report this error at:
npm error   <https://github.com/npm/cli/issues>
`;

const writeJson = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};

/** Writes the manifests of the site at a commit. */
function writeSource(root, { next, vite = "7.0.0" }) {
  const local = { name: "@jinnkunn/content-core", version: "1.0.0" };
  writeJson(path.join(root, "package.json"), { dependencies: { next } });
  writeJson(path.join(root, "package-lock.json"), {
    lockfileVersion: 3,
    packages: {
      "node_modules/@jinnkunn/content-core": { link: true, resolved: "packages/content-core" },
      "node_modules/next": { version: next },
      "packages/content-core": local,
    },
  });
  writeJson(path.join(root, "apps/workspace/package.json"), { dependencies: { vite } });
  writeJson(path.join(root, "apps/workspace/package-lock.json"), {
    lockfileVersion: 3,
    packages: {
      "../../packages/content-core": local,
      "node_modules/@jinnkunn/content-core": { link: true, resolved: "../../packages/content-core" },
      "node_modules/vite": { version: vite },
    },
  });
  writeJson(path.join(root, "packages/content-core/package.json"), local);
  return root;
}

const versionOf = (name, folder) =>
  JSON.parse(fs.readFileSync(path.join(folder, "node_modules", name, "package.json"), "utf8")).version;

function setup(t) {
  // Resolved, because npm sees its working directory without links.
  const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "release-packages-")));
  const bin = path.join(folder, "bin");
  const cacheRoot = path.join(folder, "cache");
  const lines = [];
  let sources = 0;
  const before = { ...process.env };
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "npm"), FAKE_NPM, { mode: 0o755 });
  process.env.PATH = `${bin}${path.delimiter}${before.PATH}`;
  t.after(() => {
    for (const name of Object.keys(process.env)) if (!(name in before)) delete process.env[name];
    Object.assign(process.env, before);
    fs.rmSync(folder, { force: true, recursive: true });
  });
  return {
    cacheRoot,
    calls: () =>
      fs.readFileSync(path.join(bin, "calls.jsonl"), "utf8").trim().split("\n").map((line) => JSON.parse(line)),
    folder,
    lines,
    /** Links the packages into a new source tree, as every job does, and returns both folders. */
    async link(versions, directory = "") {
      const sourceRoot = writeSource(path.join(folder, `source-${(sources += 1)}`), versions);
      await linkReleasePackages({ cacheRoot, directory, label: "main 0123456789ab", log: (line) => lines.push(line), sourceRoot });
      const linked = path.join(directory, "node_modules", directory ? "vite" : "next");
      const set = path.relative(cacheRoot, fs.realpathSync(path.join(sourceRoot, linked))).split(path.sep)[0];
      return { set, sourceRoot };
    },
    npmWill: (outcome) => writeJson(path.join(bin, "outcome.json"), outcome),
  };
}

test("release packages: every lockfile gets its own set, installed once", async (t) => {
  const { cacheRoot, calls, lines, link } = setup(t);
  const live = await link({ next: "16.1.6" });
  const main = await link({ next: "16.5.3" });
  const again = await link({ next: "16.1.6" });

  assert.equal(versionOf("next", live.sourceRoot), "16.1.6");
  assert.equal(versionOf("next", main.sourceRoot), "16.5.3");
  assert.equal(again.set, live.set);
  assert.deepEqual(lines.map((line) => line.replace(/\d+ s/, "N s")), [
    "npm packages for main 0123456789ab: Next 16.1.6 is not in the package cache yet, installing it",
    `npm packages for main 0123456789ab: Next 16.1.6 installed in N s, set ${live.set}`,
    "npm packages for main 0123456789ab: Next 16.5.3 is not in the package cache yet, installing it",
    `npm packages for main 0123456789ab: Next 16.5.3 installed in N s, set ${main.set}`,
    `npm packages for main 0123456789ab: Next 16.1.6 from the package cache, set ${live.set}`,
  ]);

  // What `shasum -a 256 package-lock.json` prints.
  const lockfile = fs.readFileSync(path.join(main.sourceRoot, "package-lock.json"));
  const hash = createHash("sha256").update(lockfile).digest("hex");
  assert.ok(main.set.startsWith(`root-${hash.slice(0, 16)}-node`), main.set);

  // Installed in a folder of its own, which only then got the final name.
  assert.equal(calls().length, 2);
  for (const { args, cwd } of calls()) {
    assert.equal(args[0], "ci");
    assert.match(path.relative(cacheRoot, cwd), /^installing-\w+$/);
  }
  assert.deepEqual(fs.readdirSync(cacheRoot).sort(), [live.set, main.set].sort());
});

test("release packages: Site Admin has a set of its own", async (t) => {
  const { calls, lines, link } = setup(t);
  const before = await link({ next: "16.5.3" }, "apps/workspace");
  const after = await link({ next: "16.6.0" }, "apps/workspace");

  assert.equal(after.set, before.set, "only its own lockfile counts");
  assert.equal(calls().length, 1);
  assert.equal(versionOf("vite", path.join(after.sourceRoot, "apps/workspace")), "7.0.0");
  assert.match(lines.at(-1), /: apps\/workspace from the package cache, set workspace-[0-9a-f]{16}-node\d+$/);
});

test("release packages: a failed installation has a reason and leaves nothing behind", async (t) => {
  const failures = {
    "the npm registry could not be reached (ENOTFOUND)": [
      { output: OFFLINE },
      { output: OFFLINE_UNCLEAR },
    ],
    "npm ci failed with status 1 (code EUSAGE; `npm ci` can only install packages when your package.json and package-lock.json are in sync.; Missing: next@16.5.3 from lock file)": [
      {
        output: "npm error code EUSAGE\nnpm error\nnpm error `npm ci` can only install packages when your package.json and package-lock.json are in sync.\nnpm error\nnpm error Missing: next@16.5.3 from lock file\n",
      },
    ],
    // The connection recovered, so it is not the reason.
    "npm ci failed with status 1 (code EINTEGRITY; sha512-abc integrity checksum failed)": [
      { output: `${request(1, "ECONNRESET")}npm error code EINTEGRITY\nnpm error sha512-abc integrity checksum failed\n` },
    ],
    "npm ci was stopped by SIGKILL after 0 s, the limit is 600 s": [{ signal: "SIGKILL" }],
    "npm ci reported success, but packages are missing": [{ exit: 0 }],
  };
  const { cacheRoot, lines, link, npmWill } = setup(t);
  const older = await link({ next: "16.1.6" });

  for (const [reason, outcomes] of Object.entries(failures)) {
    for (const outcome of outcomes) {
      npmWill(outcome);
      lines.length = 0;
      await assert.rejects(link({ next: "16.5.3" }), {
        message: `could not install the npm packages for main 0123456789ab (Next 16.5.3): ${reason}`,
      });
      // npm's own words are in the log, without the list of its requests.
      const quoted = (outcome.output ?? "").split("\n").filter((line) => /^npm error \S/.test(line));
      assert.deepEqual(lines.slice(1), quoted.map((line) => `npm packages for main 0123456789ab: ${line}`));
      assert.deepEqual(fs.readdirSync(cacheRoot), [older.set]);
    }
  }
});

test("release packages: says so when npm cannot be started", async (t) => {
  const { folder, link } = setup(t);
  process.env.PATH = folder;
  await assert.rejects(link({ next: "16.5.3" }), /: npm could not be started \(spawn npm ENOENT\)$/);
});

test("release packages: a source that already has packages is refused", async (t) => {
  const { cacheRoot, lines, link } = setup(t);
  const { sourceRoot } = await link({ next: "16.5.3" });
  await assert.rejects(
    linkReleasePackages({ cacheRoot, label: "main 0123456789ab", log: (line) => lines.push(line), sourceRoot }),
    /source-1 already has other npm packages$/,
  );
});

test("release packages: installation scripts do not see the release credentials", async (t) => {
  const { calls, link } = setup(t);
  process.env.EXAMPLE_API_TOKEN = "example";
  // npm would leave out the packages that only the build needs.
  process.env.NODE_ENV = "production";
  process.env.https_proxy = "http://proxy.example:8080";
  await link({ next: "16.5.3" });

  const { env } = calls()[0];
  for (const name of ["PATH", "HOME", "https_proxy", "SHARP_IGNORE_GLOBAL_LIBVIPS"]) assert.ok(env.includes(name), name);
  for (const name of ["EXAMPLE_API_TOKEN", "NODE_ENV"]) assert.ok(!env.includes(name), name);
});

test("release packages: a damaged set is installed again", async (t) => {
  const { cacheRoot, calls, lines, link } = setup(t);
  const { set } = await link({ next: "16.5.3" });
  const installed = path.join(cacheRoot, set, "node_modules");
  const damages = [
    () => fs.rmSync(path.join(installed, ".package-lock.json")),
    () => fs.rmSync(path.join(installed, "next"), { recursive: true }),
    () => writeJson(path.join(installed, "next/package.json"), { version: "16.1.6" }),
  ];
  for (const damage of damages) {
    damage();
    lines.length = 0;
    const { sourceRoot } = await link({ next: "16.5.3" });
    assert.equal(lines[0], `npm packages for main 0123456789ab: set ${set} in the package cache is damaged and will be replaced`);
    assert.equal(versionOf("next", sourceRoot), "16.5.3");
  }
  assert.equal(calls().length, 1 + damages.length);
});

test("release packages: two processes can install the same set", async (t) => {
  const { cacheRoot, calls, link } = setup(t);
  const [one, other] = await Promise.all([link({ next: "16.5.3" }), link({ next: "16.5.3" })]);
  assert.equal(calls().length, 2);
  assert.equal(one.set, other.set);
  assert.deepEqual(fs.readdirSync(cacheRoot), [one.set]);
});

test("release packages: keeps the three sets used last and nothing else is touched", async (t) => {
  const { cacheRoot, folder, lines, link } = setup(t);
  const { set } = await link({ next: "16.1.6" });

  const usedAt = (name, hours) => {
    const at = new Date(Date.now() - hours * 60 * 60 * 1000);
    fs.mkdirSync(path.join(cacheRoot, name), { recursive: true });
    fs.utimesSync(path.join(cacheRoot, name), at, at);
  };
  const other = (digit) => `root-${String(digit).repeat(16)}-node22`;
  for (const digit of [1, 2, 3]) usedAt(other(digit), digit);
  usedAt(set, 100);
  usedAt("workspace-1111111111111111-node22", 200);
  usedAt("installing-now", 0.1);
  usedAt("installing-interrupted", 2);
  // Not created by this code, however old.
  usedAt("notes", 5_000);
  usedAt("root-by-hand", 5_000);
  fs.writeFileSync(path.join(cacheRoot, other(4)), "a file");
  fs.mkdirSync(path.join(folder, "elsewhere"));
  fs.writeFileSync(path.join(folder, "elsewhere", "kept.txt"), "kept");
  fs.symlinkSync(path.join(folder, "elsewhere"), path.join(cacheRoot, other(5)));

  lines.length = 0;
  const { sourceRoot } = await link({ next: "16.1.6" });

  assert.deepEqual(fs.readdirSync(cacheRoot).sort(), [
    "installing-now",
    "notes",
    "root-by-hand",
    other(1),
    other(2),
    other(4),
    other(5),
    set,
    "workspace-1111111111111111-node22",
  ].sort());
  assert.equal(fs.readFileSync(path.join(folder, "elsewhere", "kept.txt"), "utf8"), "kept");
  assert.equal(versionOf("next", sourceRoot), "16.1.6");
  assert.deepEqual(lines.slice(1).sort(), [
    "npm packages for main 0123456789ab: removed installing-interrupted from the package cache, it was not used recently",
    `npm packages for main 0123456789ab: removed ${other(3)} from the package cache, it was not used recently`,
  ]);
});

test("release packages: a clone uses the cache the agent names", (t) => {
  setup(t);
  delete process.env.RELEASE_PACKAGE_CACHE;
  assert.equal(packageCacheRoot("/work/site"), "/work/site/.cache/release/packages");
  process.env.RELEASE_PACKAGE_CACHE = "/runner/packages";
  assert.equal(packageCacheRoot("/work/site"), "/runner/packages");
});

test("release agent: a content publish does without the packages of Site Admin", async (t) => {
  const { cacheRoot, folder } = setup(t);
  for (const [action, withWorkspace] of [["publish-content-production", false], ["deploy-staging-code", true]]) {
    const executionRepo = writeSource(path.join(folder, action), { next: "16.5.3" });
    await prepareJobPackages({ action, cacheRoot, executionRepo, label: "main 0123456789ab", onLine: () => undefined });

    const linked = (rel) => path.relative(folder, fs.realpathSync(path.join(executionRepo, rel)));
    assert.match(linked("node_modules/next"), /^cache\/root-[0-9a-f]{16}-node\d+\/node_modules\/next$/);
    // Local packages belong to the source, not to the cache.
    assert.equal(linked("node_modules/@jinnkunn/content-core"), `${action}/packages/content-core`);
    assert.equal(fs.existsSync(path.join(executionRepo, "apps/workspace/node_modules")), withWorkspace, action);
    if (withWorkspace) {
      assert.match(linked("apps/workspace/node_modules/vite"), /^cache\/workspace-[0-9a-f]{16}-node\d+\/apps\/workspace\/node_modules\/vite$/);
      assert.equal(linked("apps/workspace/node_modules/@jinnkunn/content-core"), `${action}/packages/content-core`);
    }
  }
});

test("release agent: a job never runs with other packages than main asks for", async (t) => {
  const { calls, folder, npmWill } = setup(t);
  const origin = writeSource(path.join(folder, "origin"), { next: "16.5.3" });
  const repo = path.join(folder, "repo");
  const git = (cwd, ...args) =>
    execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();
  const commit = () => {
    git(origin, "add", "--all");
    git(origin, "commit", "--quiet", "--message=code");
    return git(origin, "rev-parse", "HEAD").slice(0, 12);
  };
  git(origin, "init", "--quiet", "--initial-branch=main");
  const sha = commit();
  git(folder, "clone", "--quiet", origin, repo);
  // Installed on the release machine long ago.
  writeJson(path.join(repo, "node_modules/next/package.json"), { version: "16.1.6" });
  writeJson(path.join(repo, "node_modules/.package-lock.json"), {});

  let events = [];
  let result;
  const server = createServer(async (incoming, response) => {
    let raw = "";
    for await (const chunk of incoming) raw += chunk;
    const route = incoming.url.split("/").at(-1);
    if (route === "events") events.push(JSON.parse(raw));
    if (route === "complete") result = JSON.parse(raw);
    const job = route === "claim" ? { id: "job-1", action: "publish-content-production" } : { status: "running" };
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ data: { job } }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const runJob = async () => {
    events = [];
    const agent = spawn(process.execPath, [AGENT, "--once", `--repo=${repo}`], {
      cwd: folder,
      env: {
        HOME: folder,
        PATH: process.env.PATH,
        RELEASE_AGENT_BASE_URL: `http://127.0.0.1:${server.address().port}`,
        SITE_ADMIN_RELEASE_AGENT_TOKEN: "example-agent-token",
      },
      stdio: "ignore",
    });
    await once(agent, "exit");
    return { ...result, log: (phase) => events.filter((event) => event.phase === phase).map((event) => event.message).join("\n") };
  };
  const cache = path.join(repo, ".cache/release/packages");

  const published = await runJob();
  assert.equal(published.status, "succeeded", published.error);
  assert.match(published.log("sync"), new RegExp(`^npm packages for main ${sha}: Next 16\\.5\\.3 installed in \\d+ s, set root-`, "m"));
  assert.equal(published.log("running"), `job builds with Next 16.5.3, cache ${cache}`);
  const again = await runJob();
  assert.match(again.log("sync"), new RegExp(`^npm packages for main ${sha}: Next 16\\.5\\.3 from the package cache, set root-`, "m"));

  // main moves on while the machine cannot reach the registry.
  writeSource(origin, { next: "16.6.0" });
  const newer = commit();
  npmWill({ output: OFFLINE });
  const before = calls().length;
  const refused = await runJob();
  assert.equal(refused.status, "failed");
  assert.equal(
    refused.error,
    `Refused, nothing was changed: could not install the npm packages for main ${newer} (Next 16.6.0): the npm registry could not be reached (ENOTFOUND).`,
  );
  assert.equal(refused.result.failurePhase, "sync");
  assert.deepEqual(calls().slice(before).map((call) => call.args[0]), ["ci"], "the job itself did not start");
  assert.deepEqual(fs.readdirSync(path.join(repo, ".cache/release/agent-execution")), []);
  assert.equal(versionOf("next", repo), "16.1.6", "not touched");
});
