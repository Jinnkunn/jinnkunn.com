import "server-only";

import { getCloudflareContext } from "@opennextjs/cloudflare";
import type { SiteAdminStatusPayload } from "@jinnkunn/contracts/api";
import { PUBLICATION_BASELINE_PATH } from "../shared/publication-snapshot";
import { activeOverlayTable, workerOverlayKey } from "../shared/static-release";
import { createD1Executor, type D1DatabaseLike } from "./d1-executor";

const PUBLICATION_STATUS_PATH = "/__static/content-overlay-status.json";

export async function readSiteAdminLivePublication(): Promise<SiteAdminStatusPayload["livePublication"]> {
  try {
    const { env } = getCloudflareContext();
    const workerVersionId = workerOverlayKey(env);
    const bindings = env as { SITE_ADMIN_DB?: D1DatabaseLike; SITE_ADMIN_RELEASE_DB?: D1DatabaseLike; STAGING_GATE?: string };
    if (!workerVersionId || !bindings.SITE_ADMIN_DB) return undefined;
    const receipt: NonNullable<SiteAdminStatusPayload["livePublication"]> = { workerVersionId, snapshotSha: null, verifiedAt: null };
    const published = await createD1Executor(bindings.SITE_ADMIN_DB).execute({
      sql: `SELECT asset_path, json_extract(body, '$.sha') AS sha,
              json_extract(body, '$.workerCodeSha') AS code, json_extract(body, '$.sourceBranch') AS branch
            FROM ${activeOverlayTable(workerVersionId)} WHERE asset_path IN (?, ?)`,
      args: [PUBLICATION_BASELINE_PATH, PUBLICATION_STATUS_PATH],
    }).catch(() => null);
    const row = (assetPath: string) => published?.rows.find((found) => found.asset_path === assetPath);
    // The Worker does not know which commit it was built from. Its release wrote that down.
    const { code, branch } = row(PUBLICATION_STATUS_PATH) ?? {};
    if (typeof code === "string" && /^[a-f0-9]{7,40}$/.test(code)) receipt.codeSha = code;
    if (typeof branch === "string" && branch.trim()) receipt.branch = branch.trim();
    const sha = row(PUBLICATION_BASELINE_PATH)?.sha;
    if (typeof sha !== "string" || !/^[a-f0-9]{64}$/.test(sha)) return receipt;
    receipt.snapshotSha = sha;

    const target = bindings.SITE_ADMIN_RELEASE_DB ? "production" : bindings.STAGING_GATE === "1" ? "staging" : null;
    if (!target) return receipt;
    // A prior pass only proves the exact pair now serving. Activation times
    // and rollback records are not publication verification receipts.
    const history = await createD1Executor(bindings.SITE_ADMIN_RELEASE_DB ?? bindings.SITE_ADMIN_DB).execute({
      sql: `SELECT recorded_at FROM release_history
            WHERE env = ? AND ok = 1 AND deployed_version_id = ?
              AND (json_extract(detail_json, '$.publicVerification.snapshotSha') = ?
                OR json_extract(detail_json, '$.codeOverlay.serving.searchSnapshotSha') = ?)
            ORDER BY recorded_at DESC LIMIT 1`,
      args: [target, workerVersionId, sha, sha],
    }).catch(() => null);
    const verifiedAt = new Date(Number(history?.rows[0]?.recorded_at ?? NaN));
    if (Number.isFinite(verifiedAt.getTime()) && verifiedAt.getTime() > 0) receipt.verifiedAt = verifiedAt.toISOString();
    return receipt;
  } catch {
    return undefined;
  }
}
