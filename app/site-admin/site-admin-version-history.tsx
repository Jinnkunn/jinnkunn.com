"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { StatusNotice } from "@/components/ui/status-notice";
import { SiteAdminActionDialog } from "./site-admin-action-dialog";
import { SiteAdminPublicationChanges } from "./site-admin-publication-changes";
import { describeVersionRestore, formatVersionRange, formatVersionTime } from "./site-admin-version-model";
import styles from "./site-admin-dashboard.module.css";

type VersionEntry = {
  commitSha: string;
  commitShort: string;
  committedAt: string | null;
  authorName: string;
  message: string;
};

type VersionPayload = {
  path: string;
  sourceVersion: { fileSha: string };
  /** The saves of each edit. Both the edits and their saves are newest first. */
  sessions?: VersionEntry[][];
  hasOlder?: boolean;
  version?: { content: string; sha: string; commitSha: string } | null;
};

function unwrap<T>(raw: unknown): T {
  if (
    raw &&
    typeof raw === "object" &&
    (raw as { ok?: unknown }).ok === true &&
    Object.prototype.hasOwnProperty.call(raw, "data")
  ) {
    return (raw as { data: T }).data;
  }
  return raw as T;
}

async function versionRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    cache: "no-store",
    credentials: "same-origin",
    headers: {
      accept: "application/json",
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...(init?.headers || {}),
    },
  });
  const raw = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error((raw as { error?: string } | null)?.error || `Version request failed (${response.status})`);
  }
  return unwrap<T>(raw);
}

const FIRST_SESSIONS = 12;
const OLDER_SESSIONS = 50;

function versionKey(entry: VersionEntry): string {
  return `${entry.commitSha}-${entry.committedAt || "unknown"}`;
}

/** "Show older versions" can go away when it is used, and the focus with it. */
function focusFirstButton(row: HTMLElement | null) {
  row?.querySelector("button")?.focus();
}

export function SiteAdminVersionHistory({
  path,
  currentSource,
  currentVersion,
  onRestored,
  beforeRestore,
  onRestoringChange,
}: {
  path: string;
  currentSource: string;
  currentVersion: string;
  onRestored: () => Promise<void> | void;
  beforeRestore?: () => Promise<boolean>;
  onRestoringChange?: (saving: boolean) => void;
}) {
  const [loaded, setLoaded] = useState({ path: "", sessions: [] as VersionEntry[][], hasOlder: false, firstNew: -1 });
  const [expanded, setExpanded] = useState<string[]>([]);
  const [compared, setCompared] = useState<{ row: string; content: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [restoreTarget, setRestoreTarget] = useState<{ entry: VersionEntry; time: string; content: string; version: string } | null>(null);
  const latest = useRef({ path, currentVersion, onRestored });
  useLayoutEffect(() => { latest.current = { path, currentVersion, onRestored }; });
  const listing = useRef<AbortController | null>(null);
  const reading = useRef<AbortController | null>(null);

  const ready = loaded.path === path;
  const sessions = ready ? loaded.sessions : [];
  const blocked = busy || loading;

  const loadHistory = useCallback(async (count = FIRST_SESSIONS, firstNew = -1) => {
    if (!path) return;
    setLoading(true);
    setBusy(false);
    setError("");
    const controller = new AbortController();
    reading.current?.abort();
    listing.current?.abort(); listing.current = controller;
    try {
      const payload = await versionRequest<VersionPayload>(
        `/api/site-admin/versions?path=${encodeURIComponent(path)}&sessions=${count}`,
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      setLoaded({ path, sessions: payload.sessions || [], hasOlder: payload.hasOlder === true, firstNew });
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [path]);

  useEffect(() => {
    setCompared([]);
    setRestoreTarget(null);
    void loadHistory();
    return () => { listing.current?.abort(); reading.current?.abort(); };
  }, [loadHistory, currentVersion]);

  async function readVersion(entry: VersionEntry, onRead: (content: string) => void) {
    setBusy(true);
    setError("");
    const controller = new AbortController();
    // The list may still be loading: saving a draft before a restore reloads it.
    reading.current?.abort(); reading.current = controller;
    try {
      const payload = await versionRequest<VersionPayload>(
        `/api/site-admin/versions?path=${encodeURIComponent(path)}&commitSha=${encodeURIComponent(entry.commitSha)}`,
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      if (!payload.version) throw new Error("Version content is unavailable.");
      onRead(payload.version.content);
    } catch (err) {
      if (controller.signal.aborted) return;
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function askToRestore(entry: VersionEntry, time: string) {
    if (beforeRestore && !await beforeRestore()) return;
    if (latest.current.path !== path) return;
    await readVersion(entry, (content) => setRestoreTarget({ entry, time, content, version: latest.current.currentVersion }));
  }

  async function restoreVersion() {
    if (!restoreTarget || busy) return;
    if (restoreTarget.version !== latest.current.currentVersion) {
      setRestoreTarget(null);
      setError("The draft changed. Compare the version again before restoring.");
      return;
    }
    setBusy(true);
    onRestoringChange?.(true);
    setError("");
    try {
      await versionRequest<VersionPayload>("/api/site-admin/versions", {
        method: "POST",
        body: JSON.stringify({
          path,
          commitSha: restoreTarget.entry.commitSha,
          expectedFileSha: restoreTarget.version,
        }),
      });
      setCompared([]);
      setRestoreTarget(null);
      await latest.current.onRestored();
      await loadHistory();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
      onRestoringChange?.(false);
    }
  }

  function renderVersion(row: string, entry: VersionEntry, time: string, heading: ReactNode) {
    const comparison = compared.find((item) => item.row === row);
    // Not `disabled`: a button that is disabled while it loads loses the focus.
    return (
      <>
        <div className={styles.versionRow}>
          {heading}
          <div className={styles.versionActions}>
            <Button
              onClick={blocked ? undefined : () => comparison
                ? setCompared(compared.filter((item) => item !== comparison))
                : void readVersion(entry, (content) => setCompared((shown) => [...shown, { row, content }]))}
              variant="subtle"
              size="sm"
              aria-disabled={blocked}
              aria-expanded={Boolean(comparison)}
              aria-label={`${comparison ? "Hide" : "Compare"} ${time}`}
            >
              {comparison ? "Hide" : "Compare"}
            </Button>
            <Button
              onClick={blocked ? undefined : () => void askToRestore(entry, time)}
              variant="ghost"
              size="sm"
              aria-disabled={blocked}
              aria-label={`Restore ${time}`}
            >
              Restore
            </Button>
          </div>
        </div>
        {comparison ? (
          <div className={styles.versionCompare}>
            <SiteAdminPublicationChanges changes={describeVersionRestore(path, currentSource, comparison.content)} beforeLabel="Current editor" afterLabel={`Earlier · ${time}`} />
            {currentSource === comparison.content ? <p>No content changes.</p> : null}
          </div>
        ) : null}
      </>
    );
  }

  function renderSession(saves: VersionEntry[], index: number) {
    const last = saves[0];
    const first = saves[saves.length - 1];
    // New saves join at the other end, so an open edit stays open as it grows.
    const key = versionKey(first);
    const open = expanded.includes(key);
    const listId = `site-admin-saves-${key}`;
    const time = <strong>{formatVersionRange(first.committedAt, last.committedAt)}</strong>;
    const summary = `${saves.length} ${saves.length === 1 ? "save" : "saves"} · ${last.authorName || "Site Admin"}`;
    return (
      <li key={key} ref={index === loaded.firstNew ? focusFirstButton : undefined} className={styles.versionSession}>
        {renderVersion(`edit-${key}`, last, formatVersionTime(last.committedAt), saves.length === 1 ? (
          <div>{time}<small>{summary}</small></div>
        ) : (
          <button
            type="button"
            className={styles.versionToggle}
            aria-expanded={open}
            aria-controls={listId}
            onClick={() => setExpanded(open ? expanded.filter((item) => item !== key) : [...expanded, key])}
          >
            {time}
            <small><span aria-hidden="true">›</span>{summary}</small>
          </button>
        ))}
        {open ? (
          <ul id={listId} className={styles.versionSaves}>
            {saves.map((entry) => {
              const savedAt = formatVersionTime(entry.committedAt, true);
              return (
                <li key={versionKey(entry)}>
                  {renderVersion(versionKey(entry), entry, savedAt, (
                    <div><strong>{savedAt}</strong><small>{entry.commitShort}</small></div>
                  ))}
                </li>
              );
            })}
          </ul>
        ) : null}
      </li>
    );
  }

  return (
    <div className={styles.versionHistory}>
      {error ? <StatusNotice tone="danger">{error}</StatusNotice> : null}
      {sessions.length ? <ul className={styles.versionList}>{sessions.map(renderSession)}</ul> : null}
      {!sessions.length && !error ? (
        <p className={styles.editorHint}>{ready ? "No earlier versions yet." : "Loading history…"}</p>
      ) : null}
      {ready && loaded.hasOlder ? (
        <Button
          onClick={blocked ? undefined : () => void loadHistory(sessions.length + OLDER_SESSIONS, sessions.length)}
          variant="ghost"
          size="sm"
          aria-disabled={blocked}
        >
          Show older versions
        </Button>
      ) : null}
      {restoreTarget ? <SiteAdminActionDialog title="Restore earlier draft?" onClose={() => setRestoreTarget(null)} busy={busy}>
        <p>This replaces the saved draft with the version from {restoreTarget.time}. The public site will not change until you publish.</p>
        <SiteAdminPublicationChanges changes={describeVersionRestore(path, currentSource, restoreTarget.content)} beforeLabel="Current editor" afterLabel="Restored draft" />
        {error ? <StatusNotice tone="danger">{error}</StatusNotice> : null}
        <div className={styles.conflictActions}>
          <Button variant="subtle" onClick={() => setRestoreTarget(null)} disabled={busy}>Cancel</Button>
          <Button tone="accent" onClick={() => void restoreVersion()} disabled={busy || currentSource === restoreTarget.content}>Restore draft</Button>
        </div>
      </SiteAdminActionDialog> : null}
    </div>
  );
}
