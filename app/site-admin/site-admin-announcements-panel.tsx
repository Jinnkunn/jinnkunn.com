"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { MutableRefObject } from "react";
import type { SiteAdminNavigationActions } from "./use-site-admin-navigation-guard";

import { SaveButton } from "@/components/site-admin/save-button";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { LoadingState } from "@/components/ui/loading-state";
import { StatusNotice } from "@/components/ui/status-notice";
import {
  normalizeAnnouncement,
  announcementProblems,
  announcementColumnPair,
  setAnnouncementColumn,
  type AnnouncementsDocument,
  type SiteAnnouncement,
} from "@/lib/shared/announcements";
import { SiteAdminMarkdownEditor } from "./site-admin-markdown-editor";
import { useSiteAdminSingletonDraft } from "./use-site-admin-singleton-draft";
import { SiteAdminDraftStatus } from "./site-admin-draft-status";
import { SiteAdminConflictDialog } from "./site-admin-conflict-dialog";
import { SiteAdminPagePreview } from "./site-admin-page-preview";
import { SiteAdminVersionHistory } from "./site-admin-version-history";
import dashboardStyles from "./site-admin-dashboard.module.css";
import styles from "./site-admin-announcements-panel.module.css";

type AnnouncementsPayload = {
  data: AnnouncementsDocument;
  sourceVersion: { fileSha: string };
};

function freshAnnouncement(): SiteAnnouncement {
  const now = new Date();
  return {
    id: `announcement-${now.getTime()}`,
    title: "Untitled announcement",
    status: "draft",
    scope: "all-public",
    routes: [],
    layout: "prose",
    initialState: "route-aware",
    collapsible: true,
    compactMdx: "",
    bodyMdx: "",
    startsAt: "",
    endsAt: "",
    updatedAt: now.toISOString(),
  };
}

function fingerprint(value: SiteAnnouncement | null) {
  return value ? JSON.stringify(value) : "";
}

function routesFromText(value: string) {
  return Array.from(
    new Set(
      value
        .split(/[\n,]/)
        .map((route) => route.trim())
        .filter(Boolean)
        .map((route) => (route.startsWith("/") ? route : `/${route}`)),
    ),
  );
}

function RoutesField({ routes, invalid, update }: { routes: string[]; invalid: boolean; update: (routes: string[]) => void }) {
  const [text, setText] = useState(routes.join("\n"));
  const canonical = routes.join("\n");
  if (routesFromText(text).join("\n") !== canonical) setText(canonical);
  return <textarea className={dashboardStyles.textArea} data-announcement-field="routes" aria-invalid={invalid} value={text}
    onChange={event => { setText(event.target.value); update(routesFromText(event.target.value)); }}
    onBlur={() => setText(canonical)} placeholder={"/news\n/blog"} rows={3} />;
}

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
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
  const payload = await response.json().catch(() => null);
  if (!response.ok || payload?.ok === false) {
    throw Object.assign(new Error(payload?.error || `${response.status} ${response.statusText}`), { status: response.status });
  }
  return (payload?.data ?? payload) as T;
}

export function SiteAdminAnnouncementsPanel({
  actor,
  pending,
  live,
  onReview,
  onDirtyChange,
  onSavingChange,
  onSaved,
  beforeNavigate,
  navigationPending = false,
  navigationActions,
}: {
  actor: string;
  pending: boolean;
  live: boolean;
  onReview: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onSavingChange?: (saving: boolean) => void;
  onSaved?: (action: "save" | "delete" | "restore") => void;
  beforeNavigate?: () => Promise<boolean>;
  navigationPending?: boolean;
  navigationActions?: MutableRefObject<SiteAdminNavigationActions | null>;
}) {
  const [payload, setPayload] = useState<AnnouncementsPayload | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [draft, setDraft] = useState<SiteAnnouncement | null>(null);
  const [baseline, setBaseline] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [conflict, setConflict] = useState<AnnouncementsPayload | null>(null);
  const [previewOpen, setPreviewOpen] = useState<"route" | "compact" | "expanded" | null>(null);
  const [bodyFocusRequest, setBodyFocusRequest] = useState(0);
  const issues = draft ? announcementProblems(draft) : [];
  const dirty = Boolean(draft && fingerprint(draft) !== baseline);
  // All announcements share one file, so a version covers the whole list.
  const currentSource = useMemo(() => {
    const items = payload?.data.items || [];
    const saved = items.some((item) => item.id === draft?.id);
    const edited = !draft || !dirty ? items
      : saved ? items.map((item) => (item.id === draft.id ? draft : item)) : [draft, ...items];
    return `${JSON.stringify({ version: 1, items: edited }, null, 2)}\n`;
  }, [payload, draft, dirty]);
  const columns = useMemo(() => draft?.layout === "columns" ? announcementColumnPair(draft.bodyMdx, draft.columnBreakAt) : null, [draft?.layout, draft?.bodyMdx, draft?.columnBreakAt]);
  const draftRef = useRef(draft); draftRef.current = draft;
  const payloadRef = useRef(payload); payloadRef.current = payload;
  const persistence = useSiteAdminSingletonDraft({
    kind: `${actor}:announcements`, id: "active", ready: Boolean(payload) && !loading,
    dirty, source: fingerprint(draft), form: draft, baseVersion: payload?.sourceVersion.fileSha || "",
    enabled: !loading && !saving && Boolean(draft) && !conflict,
    pauseAutosave: navigationPending,
    onSave: () => save(),
    onRestore: (restored) => {
      if (!restored) return;
      setDraft(restored); setSelectedId(restored.id);
      setBaseline(fingerprint(payload?.data.items.find((item) => item.id === restored.id) || null));
    },
  });
  useLayoutEffect(() => {
    if (!navigationActions) return;
    navigationActions.current = {
      save: persistence.save,
      discard: () => {
        persistence.dismiss(); persistence.resume();
        const saved = payloadRef.current?.data.items.find((item) => item.id === draftRef.current?.id) || null;
        setDraft(saved ? structuredClone(saved) : null);
        setSelectedId(saved?.id || "");
        setBaseline(fingerprint(saved));
      },
    };
    return () => { navigationActions.current = null; };
  });

  async function load(preferredId?: string) {
    setLoading(true);
    setError("");
    try {
      const next = await requestJson<AnnouncementsPayload>("/api/site-admin/announcements");
      setPayload(next);
      const selected =
        next.data.items.find((item) => item.id === preferredId) || next.data.items[0] || null;
      setSelectedId(selected?.id || "");
      setDraft(selected ? structuredClone(selected) : null);
      setBaseline(fingerprint(selected));
    } catch (nextError: unknown) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    onDirtyChange?.(dirty);
    return () => onDirtyChange?.(false);
  }, [dirty, onDirtyChange]);
  useEffect(() => {
    onSavingChange?.(saving);
    return () => onSavingChange?.(false);
  }, [saving, onSavingChange]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "s") return;
      if (!dirty || saving || navigationPending) return;
      event.preventDefault();
      void persistence.save();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  });

  function update<K extends keyof SiteAnnouncement>(key: K, value: SiteAnnouncement[K]) {
    setDraft((current) => (current ? { ...current, [key]: value } : current));
    setNotice("");
  }

  async function select(id: string) {
    if (id === selectedId) return;
    if (beforeNavigate && !await beforeNavigate()) return;
    if (!beforeNavigate && (dirty || saving)) return;
    persistence.dismiss(); persistence.resume();
    const selected = payloadRef.current?.data.items.find((item) => item.id === id) || null;
    setSelectedId(selected?.id || "");
    setDraft(selected ? structuredClone(selected) : null);
    setBaseline(fingerprint(selected));
    setError("");
    setNotice("");
  }

  async function createAnnouncement() {
    if (beforeNavigate && !await beforeNavigate()) return;
    if (!beforeNavigate && (dirty || saving)) return;
    persistence.dismiss(); persistence.resume();
    const next = freshAnnouncement();
    setSelectedId(next.id);
    setDraft(next);
    setBaseline(fingerprint(next));
    setError("");
    setNotice("");
  }

  async function save(expectedVersion?: string): Promise<boolean> {
    if (!draft || !payload || saving) return false;
    const captured = draft;
    const normalized = normalizeAnnouncement(captured, captured.id);
    if (!normalized) return false;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const next = await requestJson<AnnouncementsPayload>("/api/site-admin/announcements", {
        method: "POST",
        body: JSON.stringify({
          action: "upsert",
          announcement: normalized,
          expectedFileSha: expectedVersion ?? payload.sourceVersion.fileSha,
        }),
      });
      const saved = next.data.items.find((item) => item.id === normalized.id) || normalized;
      setPayload(next);
      setSelectedId(saved.id);
      setBaseline(fingerprint(captured));
      setNotice(
        saved.status === "published"
          ? "Announcement saved. Publish the content update when ready."
          : "Draft announcement saved.",
      );
      onSaved?.("save");
      return true;
    } catch (nextError: unknown) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
      if ((nextError as { status?: number })?.status === 409) {
        const remote = await requestJson<AnnouncementsPayload>("/api/site-admin/announcements").catch(() => null);
        if (remote) setConflict(remote);
      }
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!draft || !payload || saving) return;
    if (!window.confirm(`Delete “${draft.title}”? You can restore it later from Version history.`)) return;
    setSaving(true);
    setError("");
    try {
      const next = await requestJson<AnnouncementsPayload>("/api/site-admin/announcements", {
        method: "POST",
        body: JSON.stringify({
          action: "delete",
          id: draft.id,
          expectedFileSha: payload.sourceVersion.fileSha,
        }),
      });
      setPayload(next);
      const selected = next.data.items[0] || null;
      setSelectedId(selected?.id || "");
      setDraft(selected ? structuredClone(selected) : null);
      setBaseline(fingerprint(selected));
      setNotice("Announcement deleted.");
      persistence.dismiss(); persistence.resume();
      onSaved?.("delete");
    } catch (nextError: unknown) {
      setError(nextError instanceof Error ? nextError.message : String(nextError));
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <LoadingState label="Loading announcements…" />;

  function focusIssue(field: string) {
    if (field === "bodyMdx") setBodyFocusRequest((value) => value + 1);
    const element = document.querySelector<HTMLElement>(`[data-announcement-field="${field}"]`);
    element?.scrollIntoView({ block: "center" });
    if (element?.matches("input,textarea")) element.focus({ preventScroll: true });
  }

  return (
    <div className={styles.workspace}>
      {error ? <StatusNotice tone="danger">{error}</StatusNotice> : null}
      {notice ? <StatusNotice tone="success">{notice}</StatusNotice> : null}
      {!draft && persistence.recovery ? <SiteAdminDraftStatus {...persistence} dirty={false} saving={saving} pending={pending} live={live} onRetry={() => void persistence.save()} onRestore={persistence.restore} onDismiss={persistence.dismiss} /> : null}
      <Card className={styles.panel}>
        <header className={styles.header}>
          <div>
            <p className={styles.eyebrow}>Site announcements</p>
            <h2>Notices and banners</h2>
            <p>Publish flexible MDX above the public site without changing its color treatment.</p>
          </div>
          <Button onClick={createAnnouncement} variant="subtle" size="sm" disabled={saving}>
            New
          </Button>
        </header>

        {payload?.data.items.length ? (
          <div className={styles.list} aria-label="Announcements">
            {payload.data.items.map((item) => (
              <button
                type="button"
                key={item.id}
                data-active={item.id === selectedId}
                disabled={saving}
                onClick={() => select(item.id)}
              >
                <span>
                  <strong>{item.title || "Untitled announcement"}</strong>
                  <small>{item.scope === "all-public" ? "All public pages" : item.scope === "home" ? "Home" : item.routes.join(", ")}</small>
                </span>
                <em data-status={item.status}>{item.status}</em>
              </button>
            ))}
          </div>
        ) : (
          <div className={styles.empty}>
            <p>No announcements yet.</p>
            <Button onClick={createAnnouncement} tone="accent" size="sm">Create announcement</Button>
          </div>
        )}
        {payload?.sourceVersion.fileSha ? (
          <details className={dashboardStyles.editorDetails}>
            <summary>
              <span>Version history</span>
              <small>Covers all announcements, including deleted ones</small>
            </summary>
            <div className={dashboardStyles.editorDetailsBody}>
              <SiteAdminVersionHistory
                path="content/filesystem/announcements.json"
                currentSource={currentSource}
                currentVersion={payload.sourceVersion.fileSha}
                beforeRestore={beforeNavigate}
                onRestoringChange={setSaving}
                onRestored={async () => {
                  persistence.dismiss(); persistence.resume();
                  await load(selectedId);
                  onSaved?.("restore");
                }}
              />
            </div>
          </details>
        ) : null}
      </Card>

      {draft ? (
        <Card className={styles.editor}>
          <header className={styles.header}>
            <div>
              <p className={styles.eyebrow}>Announcement</p>
              <h2>{draft.title}</h2>
              <p>{dirty ? "Unsaved changes" : `Saved ${draft.updatedAt ? new Date(draft.updatedAt).toLocaleString() : ""}`}</p>
            </div>
            <div className={styles.actions}>
              <Button variant="subtle" size="sm" onClick={() => setPreviewOpen("route")}>Preview draft</Button>
              <Button onClick={() => void remove()} variant="ghost" size="sm" disabled={saving}>Delete</Button>
              <SaveButton onClick={() => void persistence.save()} pending={dirty} disabled={saving}>
                {saving ? "Saving draft" : "Save draft"}
              </SaveButton>
            </div>
          </header>

          {!dirty && !payload?.data.items.some(item => item.id === draft.id) && !persistence.recovery ?
            <p role="status">New announcement</p> :
            <SiteAdminDraftStatus {...persistence} dirty={dirty} saving={saving} pending={pending} live={live} onRetry={() => void persistence.save()} onRestore={persistence.restore} onDismiss={persistence.dismiss} onReview={onReview} />}
          {issues.length ? <section><p>Drafts can be saved. Review these fields before publication.</p><ul aria-label="Announcement fields needing attention" className={styles.issues}>{issues.map((issue) => <li key={issue.field}><button type="button" onClick={() => focusIssue(issue.field)}>{issue.message}</button></li>)}</ul></section> : null}
          <div className={styles.fieldGrid}>
            <label className={dashboardStyles.fieldLabel}>
              Title
              <input className={dashboardStyles.textField} data-announcement-field="title" aria-invalid={issues.some((issue) => issue.field === "title")} value={draft.title} onChange={(event) => update("title", event.target.value)} />
            </label>
            <label className={dashboardStyles.fieldLabel}>
              Visibility on publish
              <select className={dashboardStyles.textField} value={draft.status} onChange={(event) => update("status", event.target.value as SiteAnnouncement["status"])}>
                <option value="draft">Hidden</option>
                <option value="published">Visible</option>
                <option value="archived">Archived</option>
              </select>
            </label>
            <label className={dashboardStyles.fieldLabel}>
              Scope
              <select className={dashboardStyles.textField} value={draft.scope} onChange={(event) => update("scope", event.target.value as SiteAnnouncement["scope"])}>
                <option value="all-public">All public pages</option>
                <option value="home">Home only</option>
                <option value="paths">Selected paths</option>
              </select>
            </label>
            <label className={dashboardStyles.fieldLabel}>
              Layout
              <select className={dashboardStyles.textField} value={draft.layout} onChange={(event) => update("layout", event.target.value as SiteAnnouncement["layout"])}>
                <option value="prose">Single flexible flow</option>
                <option value="columns">Two columns</option>
              </select>
            </label>
            <label className={dashboardStyles.fieldLabel}>
              Initial display
              <select className={dashboardStyles.textField} value={draft.initialState} onChange={(event) => update("initialState", event.target.value as SiteAnnouncement["initialState"])}>
                <option value="route-aware">Expanded on home, compact elsewhere</option>
                <option value="expanded">Always expanded</option>
                <option value="compact">Always compact</option>
              </select>
            </label>
            <label className={dashboardStyles.checkField}>
              <input type="checkbox" checked={draft.collapsible} onChange={(event) => update("collapsible", event.target.checked)} />
              Allow visitors to collapse it
            </label>
            <label className={dashboardStyles.fieldLabel}>
              Starts
              <input className={dashboardStyles.textField} type="date" data-announcement-field="startsAt" aria-invalid={issues.some((issue) => issue.field === "startsAt")} value={draft.startsAt} onChange={(event) => update("startsAt", event.target.value)} />
            </label>
            <label className={dashboardStyles.fieldLabel}>
              Ends (optional)
              <input className={dashboardStyles.textField} type="date" data-announcement-field="endsAt" aria-invalid={issues.some((issue) => issue.field === "endsAt")} value={draft.endsAt} onChange={(event) => update("endsAt", event.target.value)} />
            </label>
          </div>

          {draft.scope === "paths" ? (
            <label className={dashboardStyles.fieldLabel}>
              Paths
              <RoutesField key={draft.id} routes={draft.routes} invalid={issues.some(issue => issue.field === "routes")} update={next => update("routes", next)} />
            </label>
          ) : null}

          <section className={styles.editorSection}>
            <div>
              <h3>Compact banner</h3>
              <Button variant="ghost" size="sm" onClick={() => setPreviewOpen("compact")}>Preview collapsed</Button>
            </div>
            <SiteAdminMarkdownEditor
              label="Compact announcement"
              persistenceKey={`${actor}:announcement:${draft.id}:compact`}
              value={draft.compactMdx}
              onChange={(next) => update("compactMdx", next)}
              minHeight={180}
              size="compact"
              allowImageUpload={false}
            />
          </section>

          <section className={styles.editorSection} data-announcement-field="bodyMdx">
            <div>
              <h3>Expanded content</h3>
              <Button variant="ghost" size="sm" onClick={() => setPreviewOpen("expanded")}>Preview expanded</Button>
            </div>
            {columns ? <div className={styles.columnEditors}>
              {([0, 1] as const).map(side => {
                const name = side === 0 ? "First column" : "Second column";
                return <section key={side}>
                  <input className={styles.columnName} aria-label={`${name} label`} placeholder={name} maxLength={80}
                    value={draft.columnNames?.[side] || ""} onChange={event => {
                      const names: [string,string] = [...(draft.columnNames || ["", ""] as const)];
                      names[side] = event.target.value; update("columnNames", names);
                    }} />
                  <SiteAdminMarkdownEditor label={`${name} content`} persistenceKey={`${actor}:announcement:${draft.id}:column:${side}`}
                    focusRequest={side === 0 ? bodyFocusRequest : 0} value={columns[side]} size="compact" minHeight={240}
                    onChange={next => { setDraft(current => current && setAnnouncementColumn(current, side, next)); setNotice(""); }} />
                </section>;
              })}
            </div> : <SiteAdminMarkdownEditor
              label="Announcement content"
              persistenceKey={`${actor}:announcement:${draft.id}:body`}
              focusRequest={bodyFocusRequest}
              value={draft.bodyMdx}
              onChange={next => { setDraft(current => current && ({ ...current, bodyMdx: next, columnBreakAt: undefined })); setNotice(""); }}
              minHeight={620}
              size="large"
              allowImageUpload
            />}
          </section>
        </Card>
      ) : null}
      {previewOpen && draft ? <SiteAdminPagePreview title={draft.title} source="" initialDisplay={previewOpen} announcement={draft} home={draft.scope !== "paths" || draft.routes[0] === "/"} routePath={draft.scope === "paths" ? draft.routes[0] || "/" : "/"} onClose={() => setPreviewOpen(null)} /> : null}
      {conflict ? <SiteAdminConflictDialog busy={saving} conflict={{
        title: draft?.title || "Announcement", localSource: JSON.stringify(draftRef.current, null, 2),
        remoteSource: JSON.stringify(conflict.data.items.find((item) => item.id === selectedId) || null, null, 2),
      }} onClose={() => setConflict(null)}
        onReload={() => { void load(selectedId).then(() => { setConflict(null); persistence.dismiss(); persistence.resume(); }); }}
        onKeepMine={() => { void save(conflict.sourceVersion.fileSha).then((saved) => { if (saved) { setConflict(null); persistence.resume(); } }); }} /> : null}
    </div>
  );
}
