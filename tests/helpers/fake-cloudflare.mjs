// Stands in for Cloudflare and the production site when a test runs a publish
// or backup command as its own process:
// `node --import tests/helpers/fake-cloudflare.mjs`.
//
// FAKE_CLOUDFLARE is JSON:
//   databases  D1 database id -> SQLite file, so the test can prepare both
//              databases and read back what the command left in them
//   workers    Worker name -> { message, versionId } of its deployment
//   site       { database, origin, overlayKey } of the production site
//   writeLog   file that gets one line per statement that is not a SELECT
// and optionally:
//   bucket     { files: [{ body, etag, key, type }], listedBy, losesCursor,
//              pageSize } of the media bucket; `body` is base64, and `listedBy`
//              names who can list it: "site-admin", "cloudflare" or nobody
//   events     [{ at, match, sql, status, stop }] for the `at`th request, or for
//              each one, whose address or SQL contains `match`: run `sql` on the
//              first database, then answer with `status`, or stop the way a crash
//              ("kill") or a request that never ends ("hang") would
//   now        the time the command sees
//   requestLog file that gets one line per request
//   undeletable  path the command is not allowed to delete. Folder permissions
//              would not do: they do not stop root, who runs the tests in CI

import { createHash } from "node:crypto";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { DatabaseSync } from "node:sqlite";
import { mock } from "node:test";

import { verifySiteAdminAppToken } from "../../lib/server/site-admin-app-token.ts";
import { PUBLICATION_BASELINE_PATH } from "../../lib/shared/publication-snapshot.mjs";
import { activeOverlayTable } from "../../lib/shared/static-release.ts";

const {
  bucket = { files: [] },
  databases,
  events = [],
  now,
  requestLog,
  site,
  undeletable,
  workers,
  writeLog,
} = JSON.parse(process.env.FAKE_CLOUDFLARE);
const connections = new Map();
if (now) mock.timers.enable({ apis: ["Date"], now });
if (undeletable) {
  const { rm } = fs.promises;
  mock.method(fs.promises, "rm", async (target, options) => {
    if (target !== undeletable) return rm(target, options);
    throw Object.assign(new Error(`EACCES: permission denied, rm '${target}'`), { code: "EACCES" });
  });
  syncBuiltinESMExports();
}

function connection(id) {
  if (!databases[id]) throw new Error(`Unknown D1 database in a test: ${id}`);
  if (!connections.has(id)) connections.set(id, new DatabaseSync(databases[id]));
  return connections.get(id);
}

const respond = (result) => Response.json({ success: true, result });

function queryD1(id, { params = [], sql }) {
  try {
    if (params.length > 100) throw new Error("too many SQL variables");
    const isRead = /^\s*SELECT\b/i.test(sql);
    if (!isRead) fs.appendFileSync(writeLog, `${id} ${sql.trim().replace(/\s+/g, " ")}\n`);
    if (!isRead && params.length === 0) {
      connection(id).exec(sql);
      return respond([{ results: [] }]);
    }
    const statement = connection(id).prepare(sql);
    return respond([
      isRead ? { results: statement.all(...params) } : { results: [], meta: statement.run(...params) },
    ]);
  } catch (error) {
    return Response.json({ success: false, errors: [{ message: error.message }] }, { status: 400 });
  }
}

function readWorker(name, detail) {
  const { message, versionId } = workers[name];
  return respond(
    detail === "deployments"
      ? { deployments: [{ id: "deployment", versions: [{ version_id: versionId, percentage: 100 }] }] }
      : { annotations: { "workers/message": message } },
  );
}

// Answers like the Worker: whatever the active publication holds.
function readSite(pathname) {
  const body = (assetPath) =>
    connection(site.database)
      .prepare(`SELECT body FROM ${activeOverlayTable(site.overlayKey)} WHERE asset_path = ?`)
      .get(assetPath)?.body;
  if (pathname === "/api/search") {
    const { sha } = JSON.parse(body(PUBLICATION_BASELINE_PATH));
    return Response.json([], { headers: { "x-publication-snapshot": sha } });
  }
  const assetPath = `/__static${pathname === "/" ? "/index" : pathname}.html`;
  const html = body(assetPath);
  if (html === undefined) return new Response("Not found", { status: 404 });
  return new Response(html, {
    headers: { "x-static-shell": "1", "x-static-overlay": "1", "x-static-shell-path": assetPath },
  });
}

const etagOf = ({ body, etag }) => etag ?? createHash("md5").update(body, "base64").digest("hex");
const sizeOf = ({ body }) => Buffer.from(body, "base64").length;

function listBucket(searchParams) {
  if (bucket.listedBy !== "cloudflare") {
    return Response.json({ success: false, errors: [{ message: "Authentication error" }] }, { status: 403 });
  }
  const { pageSize = 1000 } = bucket;
  const start = Number(searchParams.get("cursor") ?? 0);
  const end = start + pageSize;
  const more = end < bucket.files.length;
  return Response.json({
    success: true,
    result: bucket.files.slice(start, end).map((file) => ({
      custom_metadata: {},
      etag: etagOf(file),
      http_metadata: { contentType: file.type },
      key: file.key,
      size: sizeOf(file),
    })),
    result_info: { is_truncated: more, ...(more && !bucket.losesCursor && { cursor: String(end) }) },
  });
}

// Until its next release, the deployed Site Admin ignores `scope` and lists uploads.
function readSiteAdmin(headers) {
  const token = headers.get("authorization")?.replace("Bearer ", "");
  if (!verifySiteAdminAppToken(token, { environment: "production" }).ok) {
    return Response.json({ ok: false, code: "UNAUTHORIZED" }, { status: 401 });
  }
  if (bucket.listedBy !== "site-admin") return Response.json({ ok: true, data: { assets: [] } });
  const files = bucket.files.map((file) => ({
    etag: etagOf(file),
    httpMetadata: { contentType: file.type },
    key: file.key,
    metadata: {},
    size: sizeOf(file),
  }));
  return Response.json({ ok: true, data: { files } });
}

// Like the CDN, it adds a script to an HTML file unless a range was asked for.
function readMedia(pathname, headers) {
  const file = bucket.files.find(({ key }) => key === decodeURIComponent(pathname.slice(1)));
  if (!file) return new Response("Not found", { status: 404 });
  const bytes = Buffer.from(file.body, "base64");
  if (headers.has("range")) return new Response(bytes, { status: 206 });
  return new Response(file.type === "text/html" ? `<script></script>${bytes}` : bytes);
}

/** Applies the events meant for this request; returns the answer one of them asks for. */
async function applyEvents(address) {
  for (const event of events) {
    if (!address.includes(event.match)) continue;
    event.seen = (event.seen ?? 0) + 1;
    if (event.at !== undefined && event.at !== event.seen) continue;
    if (event.sql) connection(Object.keys(databases)[0]).exec(event.sql);
    if (event.stop === "kill") process.kill(process.pid, "SIGKILL");
    if (event.stop) await new Promise(() => setInterval(() => {}, 1000));
    if (event.status) return Response.json({ errors: [{ message: "a test failure" }] }, { status: event.status });
  }
  return null;
}

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input);
  const headers = new Headers(init.headers);
  const { sql = "" } = init.body ? JSON.parse(init.body) : {};
  if (requestLog) fs.appendFileSync(requestLog, `${init.method ?? "GET"} ${url} ${sql.replace(/\s+/g, " ")}\n`);
  const answer = await applyEvents(`${url} ${sql}`);
  if (answer) return answer;
  if (url.origin === site?.origin) return readSite(url.pathname);
  if (url.host === "cdn.jinkunchen.com") return readMedia(url.pathname, headers);
  if (url.host === "jinkunchen.com") return readSiteAdmin(headers);
  if (url.pathname.endsWith("/r2/buckets/jinnkunn/objects")) return listBucket(url.searchParams);
  const database = /\/d1\/database\/([^/]+)\/query$/.exec(url.pathname)?.[1];
  if (database) return queryD1(database, JSON.parse(init.body));
  const [, name, detail] =
    /\/workers\/scripts\/([^/]+)\/(deployments|versions\/[^/]+)$/.exec(url.pathname) ?? [];
  if (name) return readWorker(name, detail);
  throw new Error(`Unexpected request in a test: ${url}`);
};
