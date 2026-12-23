"use client";

import { basicSetup } from "codemirror";
import { defaultKeymap, historyKeymap, indentWithTab } from "@codemirror/commands";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import { defaultHighlightStyle, HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, keymap, placeholder as editorPlaceholder } from "@codemirror/view";
import {
  type ClipboardEvent,
  type DragEvent,
  useEffect,
  useRef,
  useState,
} from "react";

import { isPdfFile, pdfMarkdownLink } from "@/lib/shared/pdf-assets";
import { uploadSiteAdminAsset } from "./site-admin-media-library";
import styles from "./site-admin-dashboard.module.css";

type SiteAdminSourceEditorProps = {
  label: string;
  value: string;
  onChange: (next: string) => void;
  minHeight: number;
  placeholder?: string;
  disabled?: boolean;
  allowImageUpload?: boolean;
};

/* CodeMirror's colours are made for a white page: on the dark theme its links and
 * strings nearly disappear, and its caret stays black. This keeps each colour's
 * hue, mixed with enough white to read, and turns on CodeMirror's dark caret and
 * menus. */
const darkSourceTheme = [
  EditorView.theme({
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground": {
      backgroundColor: "var(--ds-selection-bg)",
    },
  }, { dark: true }),
  syntaxHighlighting(HighlightStyle.define(defaultHighlightStyle.specs.map((spec) => (
    spec.color ? { ...spec, color: `color-mix(in srgb, ${spec.color} 45%, white)` } : spec
  )))),
];

function sourceTheme() {
  return document.documentElement.dataset.theme === "dark" ? darkSourceTheme : [];
}

function findUpload(files: FileList): File | undefined {
  return Array.from(files).find((file) => file.type.startsWith("image/") || isPdfFile(file));
}

export function SiteAdminSourceEditor({
  label,
  value,
  onChange,
  minHeight,
  placeholder,
  disabled = false,
  allowImageUpload = true,
}: SiteAdminSourceEditorProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  const valueRef = useRef(value);
  const disabledRef = useRef(disabled);
  // Rebuilding the view drops the cursor, the undo stack, and any keystrokes
  // typed while the state was being recreated, so everything that can change
  // while the author is typing is applied through a compartment or a ref.
  const editableCompartmentRef = useRef(new Compartment());
  const labelRef = useRef(label);
  const minHeightRef = useRef(minHeight);
  const placeholderRef = useRef(placeholder);
  const [uploadError, setUploadError] = useState("");
  const [uploading, setUploading] = useState("");

  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    disabledRef.current = disabled;
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: editableCompartmentRef.current.reconfigure([
        EditorState.readOnly.of(disabled),
        EditorView.editable.of(!disabled),
      ]),
    });
  }, [disabled]);

  useEffect(() => {
    labelRef.current = label;
    const view = viewRef.current;
    if (!view) return;
    view.contentDOM.setAttribute("aria-label", label);
  }, [label]);

  useEffect(() => {
    if (!hostRef.current) return;
    const initialLabel = labelRef.current;
    const initialMinHeight = minHeightRef.current;
    const initialPlaceholder = placeholderRef.current;
    const editableCompartment = editableCompartmentRef.current;
    const themeCompartment = new Compartment();

    const view = new EditorView({
      parent: hostRef.current,
      state: EditorState.create({
        doc: valueRef.current,
        extensions: [
          basicSetup,
          markdown({ base: markdownLanguage }),
          keymap.of([indentWithTab, ...defaultKeymap, ...historyKeymap]),
          EditorView.lineWrapping,
          themeCompartment.of(sourceTheme()),
          editableCompartment.of([
            EditorState.readOnly.of(disabledRef.current),
            EditorView.editable.of(!disabledRef.current),
          ]),
          EditorView.contentAttributes.of({
            "aria-label": initialLabel,
            spellcheck: "false",
          }),
          initialPlaceholder ? editorPlaceholder(initialPlaceholder) : [],
          EditorView.updateListener.of((update) => {
            if (!update.docChanged) return;
            const next = update.state.doc.toString();
            valueRef.current = next;
            onChangeRef.current(next);
          }),
          EditorView.theme({
            "&": {
              minHeight: `${initialMinHeight}px`,
              backgroundColor: "transparent",
              color: "var(--ds-text-primary)",
              fontSize: "14px",
            },
            ".cm-scroller": {
              minHeight: `${initialMinHeight}px`,
              fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
              lineHeight: "1.62",
              padding: "18px 20px 32px",
            },
            ".cm-content": {
              maxWidth: "88ch",
              margin: "0 auto",
              caretColor: "var(--ds-accent)",
            },
            ".cm-gutters": {
              backgroundColor: "transparent",
              color: "var(--ds-text-faint)",
              border: "0",
            },
            ".cm-activeLine, .cm-activeLineGutter": {
              backgroundColor: "var(--ds-surface-soft)",
            },
            ".cm-selectionBackground, ::selection": {
              backgroundColor: "var(--ds-selection-bg)",
            },
            ".cm-focused": { outline: "none" },
          }),
        ],
      }),
    });

    viewRef.current = view;
    const themeObserver = new MutationObserver(() => {
      view.dispatch({ effects: themeCompartment.reconfigure(sourceTheme()) });
    });
    themeObserver.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    return () => {
      themeObserver.disconnect();
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  useEffect(() => {
    valueRef.current = value;
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    // A save round-trip re-normalizes the document; keep the caret where the
    // author left it instead of collapsing it to the top of the file.
    const anchor = Math.min(view.state.selection.main.anchor, value.length);
    const head = Math.min(view.state.selection.main.head, value.length);
    view.dispatch({
      changes: { from: 0, to: current.length, insert: value },
      selection: { anchor, head },
    });
  }, [value]);

  async function insertUpload(file: File) {
    const view = viewRef.current;
    if (!view || disabled) return;
    setUploadError("");
    setUploading(file.name);
    try {
      const asset = await uploadSiteAdminAsset(file);
      const selection = view.state.selection.main;
      let insert: string;
      if (isPdfFile(file)) {
        // Selected words become the link text; a selection over several lines cannot.
        const selected = view.state.sliceDoc(selection.from, selection.to);
        insert = selected && !selected.includes("\n")
          ? `[${selected}](${asset.url})`
          : pdfMarkdownLink(file.name, asset.url);
      } else {
        const alt = file.name.replace(/\.[^.]+$/, "").replace(/[-_]+/g, " ");
        const prefix = selection.from > 0 ? "\n\n" : "";
        insert = `${prefix}![${alt}](${asset.url})\n\n`;
      }
      view.dispatch({
        changes: {
          from: selection.from,
          to: selection.to,
          insert,
        },
        selection: { anchor: selection.from + insert.length },
        scrollIntoView: true,
      });
      view.focus();
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : String(error));
    } finally {
      setUploading("");
    }
  }

  function handlePaste(event: ClipboardEvent<HTMLDivElement>) {
    if (!allowImageUpload) return;
    const file = findUpload(event.clipboardData.files);
    if (!file) return;
    event.preventDefault();
    void insertUpload(file);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    if (!allowImageUpload) return;
    const file = findUpload(event.dataTransfer.files);
    if (!file) return;
    event.preventDefault();
    void insertUpload(file);
  }

  return (
    <div className={styles.sourceEditorShell}>
      {uploadError ? (
        <p className={styles.editorInlineError} role="alert">
          Upload failed: {uploadError}
        </p>
      ) : null}
      {uploading ? <p className={styles.editorUploadStatus} role="status">Uploading {uploading}…</p> : null}
      <div
        ref={hostRef}
        className={styles.sourceEditor}
        onPasteCapture={handlePaste}
        onDropCapture={handleDrop}
        onDragOver={(event) => event.preventDefault()}
      />
    </div>
  );
}
