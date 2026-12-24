"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  analyzeVisualMdxCompatibility,
  visualCompatibilitySummary,
} from "@/lib/site-admin/mdx-visual-compatibility";
import { isVisualModeAvailable } from "@/lib/site-admin/mdx-visual-mode";
import { readBioTemplate } from "@/lib/site-admin/bio-text-template";
import { SiteAdminBioEditor } from "./site-admin-bio-editor";
import styles from "./site-admin-dashboard.module.css";
import { SiteAdminPagePreview } from "./site-admin-page-preview";
import type { PagePreviewOptions } from "@/lib/site-admin/page-preview-context";

const SiteAdminSourceEditor = dynamic(
  () =>
    import("./site-admin-source-editor").then((module) => module.SiteAdminSourceEditor),
  {
    ssr: false,
    loading: () => <div className={styles.editorLoading}>Opening source editor…</div>,
  },
);

const SiteAdminVisualEditor = dynamic(
  () =>
    import("./site-admin-visual-editor").then((module) => module.SiteAdminVisualEditor),
  {
    ssr: false,
    loading: () => <div className={styles.editorLoading}>Opening editor…</div>,
  },
);

type MarkdownEditorSize = "regular" | "compact" | "large";
type MarkdownPreviewLayout = "tabs" | "split";
type EditorMode = "visual" | "source" | "preview";

type MarkdownEditorProps = {
  label?: string;
  value: string;
  onChange: (next: string) => void;
  minHeight?: number;
  placeholder?: string;
  size?: MarkdownEditorSize;
  disabled?: boolean;
  /**
   * Locks the editor for a mutation that replaces the document underneath it
   * (delete, rename, version restore). Autosave must never set this: going
   * read-only mid-keystroke swallows typing and moves the caret.
   */
  blocking?: boolean;
  previewLayout?: MarkdownPreviewLayout;
  allowImageUpload?: boolean;
  initialMode?: EditorMode;
  visualEditing?: boolean;
  onEditComponent?: (component: string) => void;
  persistenceKey?: string;
  focusRequest?: number;
  pagePreview?: PagePreviewOptions;
  proseDensity?: "standard" | "compact";
  bioTemplate?: boolean;
  immediate?: boolean;
};

function editorStats(value: string) {
  const plain = value
    .replace(/<[^>]+>/g, " ")
    .replace(/[`*_>#\[\](){}|-]/g, " ")
    .trim();
  const words = plain.replace(/(\p{Script=Han})/gu, " $1 ").match(/[\p{L}\p{N}]+/gu)?.length || 0;
  const components = value.match(/<([A-Z][A-Za-z0-9.]*)\b/g)?.length || 0;
  return { words, components };
}

function editorHeadings(value: string) {
  return Array.from(value.matchAll(/^(#{1,3})\s+(.+)$/gm)).map((match) => ({
    level: match[1].length,
    label: match[2].replace(/\s+#+\s*$/, "").trim(),
  }));
}

/** Puts the caret behind the last word, where writing goes on. */
function continueWriting(input: HTMLElement) {
  input.focus({ preventScroll: true });
  if (input instanceof HTMLTextAreaElement) { input.setSelectionRange(input.value.length, input.value.length); return; }
  const end = document.createRange();
  end.selectNodeContents(input);
  end.collapse(false);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(end);
}

export function SiteAdminMarkdownEditor({
  label = "Text editor",
  value,
  onChange,
  minHeight = 420,
  placeholder,
  size = "regular",
  disabled = false,
  blocking = false,
  previewLayout = "tabs",
  allowImageUpload = true,
  initialMode = "visual",
  visualEditing = true,
  onEditComponent,
  persistenceKey = label,
  pagePreview,
  proseDensity = "standard",
  bioTemplate = false,
  immediate = false,
  focusRequest = 0,
}: MarkdownEditorProps) {
  const editorRootRef = useRef<HTMLDivElement | null>(null);
  const previewRequestIdRef = useRef(0);
  const lastVisualValueRef = useRef<string | null>(null);
  const lastWasTemplate = useRef(false);
  const lastEditorFocus = useRef<{ target: HTMLElement; range?: Range } | null>(null);
  const optionsRef = useRef<HTMLDetailsElement>(null);
  const insertLink = useRef<(() => void) | null>(null);
  const readOnly = disabled || blocking;
  const [mode, setMode] = useState<EditorMode>(
    visualEditing ? initialMode : initialMode === "preview" ? "preview" : "source",
  );
  const [previewHtml, setPreviewHtml] = useState("");
  const [previewError, setPreviewError] = useState("");
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewRenderer, setPreviewRenderer] = useState("");
  const [previewSource, setPreviewSource] = useState<string | null>(null);
  const [pagePreviewOpen, setPagePreviewOpen] = useState(false);
  const [visualError, setVisualError] = useState("");
  const stats = useMemo(() => editorStats(value), [value]);
  const headings = useMemo(() => editorHeadings(value), [value]);
  const visualOutput = mode === "visual" && lastVisualValueRef.current === value;
  const templateImport = bioTemplate && !visualOutput ? value : "";
  const recognizedTemplate = useMemo(() => Boolean(templateImport && readBioTemplate(templateImport)), [templateImport]);
  const templateActive = bioTemplate && (visualOutput ? lastWasTemplate.current : recognizedTemplate);
  const importSource = templateActive || visualOutput ? "" : value;
  const visualCompatibility = useMemo(() => analyzeVisualMdxCompatibility(importSource), [importSource]);
  const visualAvailable = isVisualModeAvailable({
    visualEditing,
    compatible: visualCompatibility.compatible,
    mode,
    value,
    lastVisualValue: lastVisualValueRef.current,
  });
  const activeMode = mode === "visual" && !visualAvailable ? "source" : mode;
  const isSplitPreview = previewLayout === "split";
  const focusOptionsRef = useRef({ visualEditing, compatible: visualCompatibility.compatible });
  focusOptionsRef.current = { visualEditing, compatible: visualCompatibility.compatible };

  useEffect(() => {
    if (!focusRequest) return;
    setMode(focusOptionsRef.current.visualEditing && focusOptionsRef.current.compatible ? "visual" : "source");
    let attempts = 0;
    const timer = window.setInterval(() => {
      const input = editorRootRef.current?.querySelector<HTMLElement>('.ProseMirror, .cm-content, textarea, [contenteditable="plaintext-only"]');
      if (input) continueWriting(input);
      if (input || ++attempts > 20) window.clearInterval(timer);
    }, 50);
    return () => window.clearInterval(timer);
  }, [focusRequest]);

  const renderPreview = useCallback(async () => {
    const requestId = previewRequestIdRef.current + 1;
    previewRequestIdRef.current = requestId;
    setPreviewLoading(true);
    setPreviewError("");
    try {
      const response = await fetch("/api/site-admin/preview/mdx", {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: {
          accept: "application/json",
          "content-type": "application/json",
        },
        body: JSON.stringify({ source: value }),
      });
      const payload = await response.json().catch(() => null);
      if (!response.ok || payload?.ok === false) {
        throw new Error(payload?.error || `${response.status} ${response.statusText}`);
      }
      if (previewRequestIdRef.current !== requestId) return;
      setPreviewHtml(String(payload?.data?.html || payload?.html || ""));
      setPreviewRenderer(String(payload?.data?.renderer || payload?.renderer || ""));
      setPreviewSource(value);
    } catch (error: unknown) {
      if (previewRequestIdRef.current !== requestId) return;
      setPreviewError(error instanceof Error ? error.message : String(error));
    } finally {
      if (previewRequestIdRef.current === requestId) setPreviewLoading(false);
    }
  }, [value]);

  useEffect(() => {
    if (activeMode !== "preview" && !isSplitPreview) return;
    const timer = window.setTimeout(() => void renderPreview(), 260);
    return () => window.clearTimeout(timer);
  }, [activeMode, isSplitPreview, renderPreview]);

  useEffect(() => {
    if (mode === "visual" && !visualAvailable) setMode("source");
  }, [mode, visualAvailable]);

  function changeMode(nextMode: EditorMode) {
    if (nextMode === "visual" && !visualAvailable) return;
    if (optionsRef.current) { optionsRef.current.open = false; optionsRef.current.querySelector("summary")?.focus(); }
    setMode(nextMode);
    try { sessionStorage.setItem(`site-admin:editor-mode:${persistenceKey}`, nextMode); } catch { /* Storage may be unavailable. */ }
  }

  useEffect(() => {
    previewRequestIdRef.current += 1;
    lastVisualValueRef.current = null;
    setPreviewHtml("");
    setPreviewError("");
    setPreviewSource(null);
    setPreviewRenderer("");
    setPreviewLoading(false);
    setVisualError("");
    setPagePreviewOpen(false);
    setMode(visualEditing ? initialMode : initialMode === "preview" ? "preview" : "source");
    try {
      const saved = sessionStorage.getItem(`site-admin:editor-mode:${persistenceKey}`);
      if (saved === "source" || saved === "preview" || (saved === "visual" && visualEditing)) setMode(saved);
    } catch { /* Storage may be unavailable. */ }
  }, [persistenceKey, visualEditing, initialMode]);

  function handleVisualChange(next: string) {
    lastVisualValueRef.current = next;
    lastWasTemplate.current = templateActive;
    onChange(next);
  }

  function jumpToHeading(index: number) {
    const heading = editorRootRef.current?.querySelectorAll<HTMLElement>(
      ".milkdown .ProseMirror h1, .milkdown .ProseMirror h2, .milkdown .ProseMirror h3",
    )[index];
    heading?.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function renderPreviewPane() {
    return (
      <div className={styles.markdownPreviewShell} style={{ minHeight }} aria-busy={previewLoading}>
        <p className={styles.previewStatus} role="status">{previewLoading ? "Refreshing preview…" : previewError ? "Preview could not be refreshed" : previewSource !== value && previewHtml ? "Preview is out of date" : previewHtml ? "Preview up to date" : ""}</p>
        {previewRenderer === "static-mdx-preview" ? (
          <div className={styles.editorModeNotice} role="note">
            Approximate preview: special blocks can look different on the published page.
          </div>
        ) : null}
        {previewError ? (
          <div className={styles.previewError} role="alert">
            <strong>Preview unavailable</strong>
            <span>{previewError}</span>
            <button type="button" onClick={() => void renderPreview()}>Retry preview</button>
          </div>
        ) : null}
        {previewHtml.trim() ? (
          <div
            className={styles.markdownPreview}
            dangerouslySetInnerHTML={{ __html: previewHtml }}
          />
        ) : (
          <p className={styles.previewEmpty}>{previewLoading ? "Rendering preview…" : "Nothing to preview yet."}</p>
        )}
      </div>
    );
  }

  const sourceEditor = (
    <SiteAdminSourceEditor
      label={label}
      value={value}
      onChange={onChange}
      minHeight={minHeight}
      placeholder={placeholder}
      disabled={readOnly}
      allowImageUpload={allowImageUpload}
    />
  );

  return (
    <div
      ref={editorRootRef}
      className={styles.markdownEditor}
      data-size={size}
      data-layout={previewLayout}
      data-prose-density={proseDensity}
      onBlurCapture={event => {
        const target = event.target;
        if (!(target instanceof HTMLElement) || !target.isContentEditable) return;
        const sel = window.getSelection();
        lastEditorFocus.current = { target, range: sel?.rangeCount && target.contains(sel.anchorNode) ? sel.getRangeAt(0).cloneRange() : undefined };
      }}
    >
      <div className={styles.editorModeBar}>
        {pagePreview ? <button type="button" className={styles.markdownModeButton} onClick={() => setPagePreviewOpen(true)}>Preview draft</button> : null}
        {size === "compact" && activeMode === "visual" ? <button type="button" className={styles.markdownModeButton}
          disabled={readOnly} onMouseDown={e => e.preventDefault()} onClick={() => insertLink.current?.()}>Insert link</button> : null}
        {activeMode !== "visual" && visualAvailable ? <button type="button" className={styles.markdownModeButton} onClick={() => changeMode("visual")}>Back to writing</button> : null}
        <details ref={optionsRef} className={styles.editorOptions}
          onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}
          onKeyDown={event => {
            const menu = event.currentTarget;
            if (!menu.open) return;
            if (event.key === "Escape") {
              event.preventDefault(); event.stopPropagation(); menu.open = false; menu.querySelector("summary")?.focus(); return;
            }
            if (!["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
            const choices = Array.from(menu.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
            if (!choices.length) return;
            event.preventDefault();
            const i = choices.indexOf(document.activeElement as HTMLButtonElement);
            const next = event.key === "Home" ? 0 : event.key === "End" ? choices.length - 1 :
              (i + (["ArrowLeft", "ArrowUp"].includes(event.key) ? -1 : 1) + choices.length) % choices.length;
            choices[next]?.focus();
          }}>
        <summary aria-label={`${label} editor options`}>More</summary>
        <div className={styles.editorModeTabs} role="tablist" aria-label={`${label} view`}>
          {visualEditing ? (
            <button
              type="button"
              className={styles.markdownModeButton}
              data-active={activeMode === "visual"}
              onClick={() => changeMode("visual")}
              disabled={!visualAvailable}
              title={
                visualAvailable
                  ? "Write with formatting"
                  : visualCompatibilitySummary(visualCompatibility)
              }
              role="tab"
              aria-selected={activeMode === "visual"}
            >
              Write
            </button>
          ) : null}
          <button
            type="button"
            className={styles.markdownModeButton}
            data-active={activeMode === "source"}
            onClick={() => changeMode("source")}
            role="tab"
            aria-selected={activeMode === "source"}
          >
            Source
          </button>
          <button
            type="button"
            className={styles.markdownModeButton}
            data-active={activeMode === "preview"}
            onClick={() => changeMode("preview")}
            role="tab"
            aria-selected={activeMode === "preview"}
          >
            Fragment preview
          </button>
        </div>
        </details>
        {size !== "compact" ? (
        <div className={styles.editorModeMeta}>
          {activeMode === "visual" && !templateActive && headings.length > 0 ? (
            <details className={styles.editorOutline}>
              <summary>Outline · {headings.length}</summary>
              <div>
                {headings.map((heading, index) => (
                  <button
                    key={`${heading.level}-${heading.label}-${index}`}
                    type="button"
                    data-level={heading.level}
                    onClick={() => jumpToHeading(index)}
                  >
                    {heading.label}
                  </button>
                ))}
              </div>
            </details>
          ) : null}
          {activeMode === "preview" && previewRenderer === "runtime-mdx-preview" ? (
            <span>Same as the published page</span>
          ) : null}
          <span>{stats.words} words</span>
        </div>) : null}
      </div>
      {pagePreviewOpen && pagePreview ? <SiteAdminPagePreview {...pagePreview} source={value} onClose={() => {
        setPagePreviewOpen(false);
        const focus = lastEditorFocus.current;
        requestAnimationFrame(() => {
          if (!focus?.target.isConnected) return;
          focus.target.focus({ preventScroll: true });
          if (focus.range && focus.target.contains(focus.range.commonAncestorContainer)) {
            const sel = window.getSelection(); sel?.removeAllRanges(); sel?.addRange(focus.range);
          }
        });
      }} /> : null}

      {visualError ? (
        <div className={styles.editorModeNotice} role="status">
          <span>Part of this text can only be edited in Source mode.</span>
          <button type="button" onClick={() => changeMode("source")}>
            Open Source
          </button>
        </div>
      ) : null}

      {visualEditing && !visualCompatibility.compatible ? (
        <div className={styles.editorModeNotice} role="status">
          <span>
            This page uses advanced layout blocks. Edit the source directly or preview the
            published layout before saving.
          </span>
        </div>
      ) : null}

      {isSplitPreview ? (
        <div className={styles.markdownSplit}>
          {sourceEditor}
          {renderPreviewPane()}
        </div>
      ) : activeMode === "visual" && visualAvailable ? (
        templateActive ? <SiteAdminBioEditor value={value} onChange={handleVisualChange} disabled={readOnly} onEditComponent={onEditComponent} /> : <SiteAdminVisualEditor
          label={label}
          value={value}
          onChange={handleVisualChange}
          minHeight={minHeight}
          placeholder={placeholder ?? (size === "compact" ? "Write…" : undefined)}
          disabled={readOnly}
          allowImageUpload={allowImageUpload}
          insertLink={insertLink}
          immediate={immediate || size === "compact"}
          onEditComponent={onEditComponent}
          onVisualError={(message) => {
            setVisualError(message);
            setMode("source");
          }}
        />
      ) : activeMode === "source" ? (
        sourceEditor
      ) : (
        renderPreviewPane()
      )}
    </div>
  );
}
