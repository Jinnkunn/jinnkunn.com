"use client";

import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { StatusNotice } from "@/components/ui/status-notice";
import type { DeletedItem } from "@/lib/site-admin/deleted-items";
import { SiteAdminActionDialog } from "./site-admin-action-dialog";
import { readJson, writeJson } from "./site-admin-http";
import { SiteAdminPublicationChanges } from "./site-admin-publication-changes";
import { describeVersionRestore, formatVersionTime } from "./site-admin-version-model";
import styles from "./site-admin-dashboard.module.css";

type Preview = { path: string; content: string };

function deletionText(item: DeletedItem): string {
  if (!item.deletedAt) return "deletion time not recorded";
  return `deleted ${formatVersionTime(item.deletedAt)}${item.authorName ? ` by ${item.authorName}` : ""}`;
}

export function SiteAdminDeletedItems({ kind, onClose, onRestored }: {
  kind: "posts" | "pages";
  onClose: () => void;
  onRestored: (item: DeletedItem) => Promise<void> | void;
}) {
  const [items, setItems] = useState<DeletedItem[] | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    readJson<{ items: DeletedItem[] }>(`/api/site-admin/versions/deleted?kind=${kind}`, {
      signal: controller.signal,
    }).then(
      (payload) => setItems(payload.items),
      (failure: unknown) => {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure));
      },
    );
    return () => controller.abort();
  }, [kind]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  const view = (item: DeletedItem) => run(async () => {
    const query = new URLSearchParams({ path: item.path, commitSha: item.commitSha });
    const { version } = await readJson<{ version: { content: string } | null }>(`/api/site-admin/versions?${query}`);
    if (!version) throw new Error("The deleted text is unavailable.");
    setPreview({ path: item.path, content: version.content });
  });

  const restore = (item: DeletedItem) => run(async () => {
    // An empty version means: only if nothing has taken this address since.
    await writeJson("/api/site-admin/versions", "POST", {
      path: item.path, commitSha: item.commitSha, expectedFileSha: "",
    });
    await onRestored(item);
  });

  return (
    <SiteAdminActionDialog title={`Deleted ${kind}`} onClose={onClose} busy={busy} wide>
      <p className={styles.editorHint}>
        Restoring brings the last text back as a draft at the same address. The public site changes
        when you publish.{kind === "pages" ? " Who can open the page depends on the access rules set now." : ""}
      </p>
      {error ? <StatusNotice tone="danger">{error}</StatusNotice> : null}
      {!items && !error ? <p className={styles.editorHint} role="status">Loading…</p> : null}
      {items?.length === 0 ? <p className={styles.editorHint}>No deleted {kind}.</p> : null}
      <div className={styles.versionList}>
        {items?.map((item) => (
          <div key={item.path}>
            <div className={styles.versionRow}>
              <div>
                <strong>{item.title}</strong>
                <small>{item.slug} · {deletionText(item)}</small>
              </div>
              <div className={styles.versionActions}>
                <Button
                  onClick={() => preview?.path === item.path ? setPreview(null) : void view(item)}
                  variant="subtle"
                  size="sm"
                  disabled={busy}
                  aria-expanded={preview?.path === item.path}
                  aria-label={`${preview?.path === item.path ? "Hide" : "View"} ${item.title}`}
                >
                  {preview?.path === item.path ? "Hide" : "View"}
                </Button>
                <Button
                  onClick={() => void restore(item)}
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  aria-label={`Restore ${item.title}`}
                >
                  Restore
                </Button>
              </div>
            </div>
            {preview?.path === item.path ? (
              <SiteAdminPublicationChanges
                changes={describeVersionRestore(preview.path, "", preview.content)}
                beforeLabel="Now"
                afterLabel="Restored draft"
              />
            ) : null}
          </div>
        ))}
      </div>
    </SiteAdminActionDialog>
  );
}
