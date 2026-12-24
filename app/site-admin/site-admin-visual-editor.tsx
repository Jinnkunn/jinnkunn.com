"use client";

import { Crepe } from "@milkdown/crepe";
import "@milkdown/crepe/theme/common/style.css";
import "@milkdown/crepe/theme/classic.css";
import { commandsCtx, editorViewCtx, prosePluginsCtx } from "@milkdown/kit/core";
import { Plugin, TextSelection } from "@milkdown/kit/prose/state";
import { Fragment, type Node as ProseNode } from "@milkdown/kit/prose/model";
import { linkTooltipAPI } from "@milkdown/kit/component/link-tooltip";
import { uploadConfig } from "@milkdown/kit/plugin/upload";
import {
  clearTextInCurrentBlockCommand,
  htmlAttr,
} from "@milkdown/kit/preset/commonmark";
import { getMarkdown, insert, replaceAll } from "@milkdown/kit/utils";
import { useEffect, useRef, useState } from "react";

import { isPdfFile, pdfLinkText } from "@/lib/shared/pdf-assets";
import { uploadSiteAdminAsset } from "./site-admin-media-library";
import styles from "./site-admin-dashboard.module.css";

type SiteAdminVisualEditorProps = {
  label: string;
  value: string;
  onChange: (next: string) => void;
  minHeight: number;
  placeholder?: string;
  disabled?: boolean;
  allowImageUpload?: boolean;
  onVisualError?: (message: string) => void;
  onEditComponent?: (component: string) => void;
  insertLink?: { current: (() => void) | null };
  immediate?: boolean;
};

const componentIcon = `
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
    <path d="M8 5 3 12l5 7M16 5l5 7-5 7M14 3l-4 18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>
`;

function mdxComponentName(value: unknown) {
  if (typeof value !== "string") return "";
  return value.match(/^\s*<([A-Z][A-Za-z0-9.]*)\b/)?.[1] || "";
}

export function SiteAdminVisualEditor({
  label,
  value,
  onChange,
  minHeight,
  placeholder,
  disabled = false,
  allowImageUpload = true,
  onVisualError,
  onEditComponent,
  insertLink,
  immediate = false,
}: SiteAdminVisualEditorProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const crepeRef = useRef<Crepe | null>(null);
  const onChangeRef = useRef(onChange);
  const onVisualErrorRef = useRef(onVisualError);
  const onEditComponentRef = useRef(onEditComponent);
  const disabledRef = useRef(disabled);
  const lastMarkdownRef = useRef(value);
  const replacing = useRef(false);
  // The console derives the label from the document title, so keeping `label`
  // in the create effect meant every keystroke in the title field tore the
  // editor down and lost the caret, the undo stack, and in-flight typing.
  const labelRef = useRef(label);
  const placeholderRef = useRef(placeholder);
  const [editorError, setEditorError] = useState("");
  const [uploadError, setUploadError] = useState("");

  useEffect(() => {
    onChangeRef.current = onChange;
    onVisualErrorRef.current = onVisualError;
    onEditComponentRef.current = onEditComponent;
  }, [onChange, onEditComponent, onVisualError]);

  useEffect(() => {
    disabledRef.current = disabled;
    crepeRef.current?.setReadonly(disabled);
  }, [disabled]);

  useEffect(() => {
    labelRef.current = label;
    crepeRef.current?.editor.action((ctx) => {
      ctx.get(editorViewCtx).dom.setAttribute("aria-label", label);
    });
  }, [label]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let disposed = false;

    const upload = async (file: File) => {
      if (!allowImageUpload) throw new Error("File uploads are disabled here.");
      return (await uploadSiteAdminAsset(file)).url;
    };

    const crepe = new Crepe({
      root,
      defaultValue: lastMarkdownRef.current,
      // Every block that is not edited keeps the text it was saved with.
      preserveSource: true,
      featureConfigs: {
        [Crepe.Feature.Placeholder]: {
          text: placeholderRef.current || "Write, or type / for commands…",
          mode: "doc",
        },
        [Crepe.Feature.ImageBlock]: {
          onUpload: upload,
          blockCaptionPlaceholderText: "Add a caption",
          blockUploadPlaceholderText: "Paste an image URL",
          inlineUploadPlaceholderText: "Paste an image URL",
          maxWidth: 1600,
          maxHeight: 1200,
        },
        [Crepe.Feature.BlockEdit]: {
          buildMenu: (builder) => {
            builder.getGroup("advanced").addItem("mdx-component", {
              label: "Component (advanced)",
              icon: componentIcon,
              onRun: (ctx) => {
                const requested = window.prompt("Component name", "Component")?.trim();
                const name = requested?.match(/^[A-Z][A-Za-z0-9.]*$/)?.[0];
                if (!name) return;
                ctx.get(commandsCtx).call(clearTextInCurrentBlockCommand.key);
                insert(`<${name} />`)(ctx);
              },
            });
          },
        },
      },
    });

    crepe.editor.config((ctx) => {
      // Short fields persist on input. Long articles serialize on idle or blur,
      // so opening the preview immediately after typing includes the last edit.
      let pending = false;
      const flush = () => {
        if (!pending || disposed) return;
        pending = false;
        const markdown = getMarkdown()(ctx);
        if (markdown === lastMarkdownRef.current) return;
        lastMarkdownRef.current = markdown;
        onChangeRef.current(markdown);
      };
      ctx.update(prosePluginsCtx, plugins => [...plugins, new Plugin({
        props: { handleDOMEvents: { blur() { flush(); return false; } } },
        view: () => ({ update(view, previous) {
          if (view.state.doc.eq(previous.doc)) return;
          pending = !replacing.current;
          if (immediate) flush();
        } }),
      })]);
      ctx.update(uploadConfig.key, (previous) => ({
        ...previous,
        uploader: async (files, schema, uploadCtx, insertPos) => {
          setUploadError("");
          try {
            const links: ProseNode[] = [];
            // One at a time: several large files together could fill the Worker's memory.
            for (const file of Array.from(files).filter(isPdfFile)) {
              const link = schema.marks.link.create({ href: await upload(file) });
              if (links.length) links.push(schema.text(" "));
              links.push(schema.text(pdfLinkText(file.name), [link]));
            }
            const images = await previous.uploader(files, schema, uploadCtx, insertPos);
            return Fragment.from(links).append(Fragment.from(images));
          } catch (error) {
            // Milkdown would leave its "Upload in progress..." placeholder in place.
            if (!disposed) setUploadError(error instanceof Error ? error.message : String(error));
            return [];
          }
        },
      }));
      ctx.update(htmlAttr.key, (previous) => (node) => {
        const attrs = previous(node);
        if (/^\s*<hr\b/.test(node.attrs.value)) {
          return { ...attrs, "data-mdx-divider": "", role: "separator", contenteditable: "false" };
        }
        const component = mdxComponentName(node.attrs.value);
        if (!component) return attrs;
        const canEdit = Boolean(onEditComponentRef.current);
        return {
          ...attrs,
          "data-mdx-component": component,
          "data-component-action": canEdit ? "edit" : "source",
          "aria-label": canEdit
            ? `${component} component. Open its entries.`
            : `${component} component. Edit in Source mode.`,
          contenteditable: "false",
          ...(canEdit ? { role: "button", tabindex: "0" } : {}),
          title: canEdit
            ? `${component} · open its entries`
            : `${component} component · edit in Source mode`,
        };
      });
    });

    const activateComponent = (target: EventTarget | null) => {
      if (!(target instanceof Element)) return false;
      const componentNode = target.closest<HTMLElement>("[data-mdx-component]");
      const component = componentNode?.dataset.mdxComponent || "";
      if (!component || !onEditComponentRef.current) return false;
      onEditComponentRef.current(component);
      return true;
    };
    const handleClick = (event: MouseEvent) => {
      if (!activateComponent(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      if (!activateComponent(event.target)) return;
      event.preventDefault();
      event.stopPropagation();
    };
    root.addEventListener("click", handleClick, true);
    root.addEventListener("keydown", handleKeyDown, true);

    if (!immediate) crepe.on((listener) => {
      listener.markdownUpdated((_ctx, markdown) => {
        if (disposed || markdown === lastMarkdownRef.current) return;
        lastMarkdownRef.current = markdown;
        onChangeRef.current(markdown);
      });
    });

    crepe
      .create()
      .then(() => {
        if (disposed) return;
        crepeRef.current = crepe;
        if (insertLink) insertLink.current = () => crepe.editor.action(ctx => {
          const view = ctx.get(editorViewCtx);
          if (!view.editable) return;
          view.focus();
          // Select All can include the document boundaries; the link popover
          // accepts only positions inside inline text.
          const { $from, $to } = view.state.selection;
          const text = TextSelection.between($from, $to);
          if (text instanceof TextSelection) ctx.get(linkTooltipAPI.key).addLink(text.from, text.to);
        });
        crepe.setReadonly(disabledRef.current);
        crepe.editor.action((ctx) => {
          const view = ctx.get(editorViewCtx);
          view.dom.setAttribute("aria-label", labelRef.current);
        });
        setEditorError("");
      })
      .catch((error: unknown) => {
        if (disposed) return;
        const message = error instanceof Error ? error.message : String(error);
        setEditorError(message);
        onVisualErrorRef.current?.(message);
      });

    return () => {
      disposed = true;
      root.removeEventListener("click", handleClick, true);
      root.removeEventListener("keydown", handleKeyDown, true);
      crepeRef.current = null;
      if (insertLink) insertLink.current = null;
      void crepe.destroy();
    };
  }, [allowImageUpload, insertLink, immediate]);

  useEffect(() => {
    const crepe = crepeRef.current;
    if (!crepe || value === lastMarkdownRef.current) return;
    lastMarkdownRef.current = value;
    replacing.current = true;
    try { crepe.editor.action(replaceAll(value)); } finally { replacing.current = false; }
  }, [value]);

  return (
    <div className={styles.visualEditorShell} style={{ minHeight }}>
      {editorError ? (
        <div className={styles.visualEditorError} role="alert">
          <strong>This text could not be opened for writing.</strong>
          <span>Open Source to edit the original text.</span>
        </div>
      ) : null}
      {uploadError ? <p className={styles.editorInlineError} role="alert">Upload failed: {uploadError}</p> : null}
      <div ref={rootRef} className={styles.visualEditor} style={{ minHeight }} />
    </div>
  );
}
