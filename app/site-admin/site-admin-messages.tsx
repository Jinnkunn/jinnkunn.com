"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { IconButton } from "@/components/ui/icon-button";
import { StatusNotice } from "@/components/ui/status-notice";
import styles from "./site-admin-dashboard.module.css";

const NOTICE_MS = 10_000;

/**
 * What the console has to say about the last action, in a corner of the window:
 * a line above the editor pushed the text down while someone was typing.
 */
export function SiteAdminMessages({ notice, warning, error, onDismiss, children }: {
  notice: string;
  warning: string;
  error: string;
  onDismiss: (kind: "notice" | "warning" | "error") => void;
  children?: ReactNode;
}) {
  const dismiss = useRef(onDismiss);
  useEffect(() => { dismiss.current = onDismiss; });
  // Good news goes away by itself. A problem stays until it is read or solved.
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => dismiss.current("notice"), NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [notice]);

  return (
    <section className={styles.messages} aria-label="Messages">
      {children}
      <div aria-live="polite">
        {([["notice", "success", notice], ["warning", "warning", warning], ["error", "danger", error]] as const).map(([kind, tone, text]) => text ? (
          <div key={kind} className={styles.message}>
            <StatusNotice tone={tone}>{text}</StatusNotice>
            <IconButton label="Dismiss message" variant="ghost" size="sm" onClick={() => onDismiss(kind)}>×</IconButton>
          </div>
        ) : null)}
      </div>
    </section>
  );
}
