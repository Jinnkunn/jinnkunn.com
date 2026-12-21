// Stands in for Cloudflare and the production site when a test runs a publish
// command as its own process: `node --import tests/helpers/fake-cloudflare.mjs`.
//
// FAKE_CLOUDFLARE is JSON:
//   databases  D1 database id -> SQLite file, so the test can prepare both
//              databases and read back what the command left in them
//   workers    Worker name -> { message, versionId } of its deployment
//   site       { database, origin, overlayKey } of the production site
//   writeLog   file that gets one line per statement that is not a SELECT

import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";

import { PUBLICATION_BASELINE_PATH } from "../../lib/shared/publication-snapshot.mjs";
import { activeOverlayTable } from "../../lib/shared/static-release.ts";

const { databases, site, workers, writeLog } = JSON.parse(process.env.FAKE_CLOUDFLARE);
const connections = new Map();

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

globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input);
  if (url.origin === site.origin) return readSite(url.pathname);
  const database = /\/d1\/database\/([^/]+)\/query$/.exec(url.pathname)?.[1];
  if (database) return queryD1(database, JSON.parse(init.body));
  const [, name, detail] =
    /\/workers\/scripts\/([^/]+)\/(deployments|versions\/[^/]+)$/.exec(url.pathname) ?? [];
  if (name) return readWorker(name, detail);
  throw new Error(`Unexpected request in a test: ${url}`);
};
