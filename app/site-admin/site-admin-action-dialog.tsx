"use client";

import { useEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import styles from "./site-admin-dashboard.module.css";

export function SiteAdminActionDialog({ title, children, onClose, busy = false, wide = false, closeOnBackdrop = false }: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  busy?: boolean;
  wide?: boolean;
  closeOnBackdrop?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog?.showModal();
    // Otherwise the cursor starts on the button that closes the window.
    dialog?.querySelector<HTMLInputElement>("input[data-start-here]")?.focus();
    return () => {
      dialog?.close();
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, []);
  const handleKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== "Tab") return;
    const focusable = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), [contenteditable="true"], [tabindex]:not([tabindex="-1"])',
    )).filter((element) => element.getClientRects().length > 0);
    const first = focusable[0];
    const last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last?.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first?.focus();
    }
  };
  return (
    <dialog ref={ref} className={styles.actionDialog} data-wide={wide} aria-label={title}
      onKeyDown={handleKeyDown}
      onClick={(event) => {
        if (!closeOnBackdrop || busy || event.target !== event.currentTarget) return;
        const rect = event.currentTarget.getBoundingClientRect();
        if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) onClose();
      }}
      // A file input or another dialog inside this one also reports here that it was canceled or closed.
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        if (!busy) onClose();
      }}
      // After Escape is pressed several times, the browser closes the dialog on its own.
      onClose={(event) => { if (event.target === event.currentTarget) event.currentTarget.showModal(); }}>
      <header className={styles.panelHeader}>
        <h2 className={styles.panelTitle}>{title}</h2>
        <Button variant="ghost" size="sm" onClick={onClose} disabled={busy} aria-label="Close dialog" title="Close">×</Button>
      </header>
      {children}
    </dialog>
  );
}
