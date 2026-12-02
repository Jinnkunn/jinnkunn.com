import "server-only";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import compiledBaseline from "@/content/generated/publication-baseline.json";
import { createD1Executor, type D1DatabaseLike } from "./d1-executor";
import { PUBLICATION_BASELINE_PATH, isPublicationSource, publicationSnapshot } from "../shared/publication-snapshot";
import { activeOverlayTable, workerOverlayKey } from "../shared/static-release.ts";

export function publicationStoreContext({ allowMissingRuntime = false } = {}) {
  if (process.env.SITE_ADMIN_STORAGE !== "db") return null;
  let env: { SITE_ADMIN_DB?: D1DatabaseLike };
  try {
    env = getCloudflareContext().env as unknown as typeof env;
  } catch (error) {
    if (allowMissingRuntime) return null;
    throw error;
  }
  if (!env.SITE_ADMIN_DB) throw new Error("Content database is unavailable.");
  return { db: env.SITE_ADMIN_DB, overlayKey: workerOverlayKey(env) };
}

export async function loadPublishedSnapshot() {
  const context = publicationStoreContext();
  if (context) {
    const { db, overlayKey } = context;
    let row: { body: string } | null;
    try {
      const result = await createD1Executor(db).execute({ sql: `SELECT body FROM ${activeOverlayTable(overlayKey)} WHERE asset_path = ?`, args: [PUBLICATION_BASELINE_PATH] });
      row = result.rows[0] as { body: string } || null;
    } catch (error) {
      if (!String(error).includes("no such table")) throw error;
      row = null;
    }
    if (row) {
      const value = JSON.parse(row.body);
      if (value.version !== 1 || !value.sources || typeof value.sources !== "object") throw new Error("Published baseline is invalid.");
      const verified = publicationSnapshot(value.sources);
      if (verified.sha !== value.sha) throw new Error("Published baseline is invalid.");
      return verified;
    }
    if (overlayKey) throw new Error("Active published baseline is unavailable.");
  }
  return publicationSnapshot(compiledBaseline.sources);
}

export async function loadPublishedSources<Path extends string>(paths: readonly Path[], context = publicationStoreContext()) {
  if (paths.some((path) => !isPublicationSource(path))) throw new Error("Invalid publication path.");
  if (context) {
    const { db, overlayKey } = context;
    try {
      // Read related settings from one snapshot without transferring unrelated documents.
      const fields = paths.map((_, index) => `json_extract(body, ?) AS source_${index}`);
      fields.push("json_extract(body, '$.sha') AS snapshot_sha");
      const result = await createD1Executor(db).execute({
        sql: `SELECT ${fields.join(", ")} FROM ${activeOverlayTable(overlayKey)} WHERE asset_path = ?`,
        args: [...paths.map((path) => `$.sources.${JSON.stringify(path)}`), PUBLICATION_BASELINE_PATH],
      });
      const row = result.rows[0];
      if (row) {
        const snapshotSha = String(row.snapshot_sha);
        const sources = Object.fromEntries(paths.map((path, index) => [path, row[`source_${index}`]]));
        if (!/^[a-f0-9]{64}$/.test(snapshotSha) || Object.values(sources).some((source) => source !== null && typeof source !== "string")) {
          throw new Error("Published baseline is invalid.");
        }
        return { sources: sources as Record<Path, string | null>, snapshotSha };
      }
    } catch (error) {
      if (!String(error).includes("no such table")) throw error;
    }
    if (overlayKey) throw new Error("Active published baseline is unavailable.");
  }
  const sources = Object.fromEntries(paths.map((path) => [path, compiledBaseline.sources[path as keyof typeof compiledBaseline.sources] ?? null]));
  return { sources: sources as Record<Path, string | null>, snapshotSha: compiledBaseline.sha };
}

export async function loadPublishedSource(relPath: string) {
  const { sources, snapshotSha } = await loadPublishedSources([relPath]);
  return { source: sources[relPath], snapshotSha };
}
