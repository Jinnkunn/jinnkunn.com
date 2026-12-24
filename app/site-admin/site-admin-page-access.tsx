"use client";

import { useEffect, useState, type FormEvent } from "react";
import type { SiteAdminRoutesGetPayload } from "@jinnkunn/contracts/api";
import { SaveButton } from "@/components/site-admin/save-button";
import { Button } from "@/components/ui/button";
import { StatusNotice } from "@/components/ui/status-notice";
import { findProtectedMatch } from "@/lib/routes/strategy";
import type { AccessMode } from "@/lib/shared/access";
import { pageAccessPath } from "@/lib/shared/route-utils";
import { readJson, SiteAdminRequestError, writeJson } from "./site-admin-http";
import styles from "./site-admin-dashboard.module.css";

const ROUTES_ENDPOINT = "/api/site-admin/routes";

export function SiteAdminPageAccess({ href, disabled, onSaved }: {
  href: string;
  disabled: boolean;
  onSaved: () => void;
}) {
  const path = pageAccessPath(href);
  const [snapshot, setSnapshot] = useState<SiteAdminRoutesGetPayload | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [choice, setChoice] = useState<AccessMode | null>(null);
  const [password, setPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  const [conflict, setConflict] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void readJson<SiteAdminRoutesGetPayload>(ROUTES_ENDPOINT, { signal: controller.signal }).then(
      (next) => {
        if (controller.signal.aborted) return;
        if (Array.isArray(next?.protectedRoutes) && next.sourceVersion?.protectedRoutesSha) setSnapshot(next);
        else setError("Could not load page access.");
      },
      (failure) => {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Could not load page access.");
      },
    );
    return () => controller.abort();
  }, [attempt]);

  const rules = snapshot?.protectedRoutes ?? [];
  const direct = rules.filter((row) => pageAccessPath(row.path) === path);
  const rule = direct[0];
  const inherited = findProtectedMatch(href, rules.filter((row) => pageAccessPath(row.path) !== path));
  const currentAuth = rule?.auth ?? "public";
  const auth = choice ?? currentAuth;
  const nextPassword = auth === "password" ? password.trim() : "";
  const ready = Boolean(snapshot?.sourceVersion.protectedRoutesSha) && direct.length <= 1;
  const inactive = disabled || saving || conflict || !ready;
  const changed = auth !== currentAuth || Boolean(nextPassword);
  const canSave = !inactive && changed && (auth !== "password" || Boolean(nextPassword));

  function reload() {
    setSnapshot(null);
    setChoice(null);
    setPassword("");
    setConflict(false);
    setError("");
    setAttempt((current) => current + 1);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSave || !snapshot) return;
    setSaving(true);
    setSaved(false);
    setError("");
    try {
      await writeJson(ROUTES_ENDPOINT, "POST", {
        kind: "protected",
        path: rule?.path ?? path,
        pageId: rule?.pageId ?? "",
        mode: rule?.mode ?? "prefix",
        auth,
        password: nextPassword,
        expectedProtectedRoutesSha: snapshot.sourceVersion.protectedRoutesSha,
      });
      reload();
      setSaved(true);
      onSaved();
    } catch (failure) {
      if (failure instanceof SiteAdminRequestError && failure.status === 409) {
        setConflict(true);
        setError("Access rules changed. Reload page access before saving.");
      } else {
        setError("Could not save page access. Try again.");
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className={styles.inspectorSection} aria-label="Page access">
      <h3 className={styles.inspectorLabel}>Access</h3>
      <p className={styles.editorHint}>Applies to <code className={styles.accessPath}>{path}</code> and its subpages.</p>
      {inherited ? <p className={styles.editorHint}>Protected by the rule for <code className={styles.accessPath}>{pageAccessPath(inherited.path)}</code>.</p> : null}
      {direct.length > 1 ? <StatusNotice tone="warning">Multiple access rules cover this path.</StatusNotice> : null}
      {saved ? <div role="status"><StatusNotice tone="success">Access saved. It changes on the site when you publish.</StatusNotice></div> : null}
      {error ? <div role="alert"><StatusNotice tone="danger">{error}</StatusNotice></div> : null}
      {error && (!snapshot || conflict) ? <div><Button variant="subtle" size="sm" onClick={reload}>Reload access</Button></div> : null}
      {!snapshot && !error ? <p role="status" className={styles.editorHint}>Loading access rules…</p> : null}
      {snapshot && direct.length <= 1 ? (
        <form className={styles.accessForm} onSubmit={(event) => void save(event)}>
          <label className={styles.fieldLabel}>
            Who can open it
            <select className={styles.textField} value={auth} disabled={inactive} onChange={(event) => {
              setChoice(event.target.value as AccessMode);
              setPassword("");
              setSaved(false);
            }}>
              <option value="public">{inherited ? "Same as the page above it" : "Everyone"}</option>
              <option value="password">People with the password</option>
              <option value="github">Signed in with GitHub</option>
            </select>
          </label>
          {auth === "password" ? (
            <label className={styles.fieldLabel}>
              {currentAuth === "password" ? "New password" : "Password"}
              <input
                className={styles.textField}
                type="password"
                autoComplete="new-password"
                maxLength={160}
                value={password}
                disabled={inactive}
                onChange={(event) => { setPassword(event.target.value); setSaved(false); }}
              />
            </label>
          ) : null}
          <div className={styles.inspectorActions}>
            <SaveButton type="submit" pending={canSave || saving} disabled={saving}>
              {saving ? "Saving…" : auth === "public" && rule ? "Remove protection" : "Save access"}
            </SaveButton>
          </div>
          <p className={styles.editorHint}>{auth === "github"
            ? "Publish this change, then release a site update. GitHub sign-in needs both."
            : "This changes on the site when you publish."}</p>
        </form>
      ) : null}
    </section>
  );
}
