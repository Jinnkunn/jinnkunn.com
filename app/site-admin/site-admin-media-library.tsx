"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { StatusNotice } from "@/components/ui/status-notice";
import type { AssetReference } from "@/lib/shared/asset-references";
import {
  ASSET_FILENAME_HEADER,
  MAX_PDF_BYTES,
  PDF_MIME_TYPE,
  PDF_TOO_LARGE_MESSAGE,
  isPdfFile,
  pdfMarkdownLink,
} from "@/lib/shared/pdf-assets";
import styles from "./site-admin-dashboard.module.css";

export type SiteAdminAsset = {
  key: string;
  url: string;
  filename: string;
  size: number;
  contentType: string;
  version: string;
  uploadedAt: string;
  usageVerified?: boolean;
  references?: AssetReference[];
};

type AssetsPayload = { assets: SiteAdminAsset[] };

type MediaKind = "image" | "pdf";

const UPLOAD_HINTS: Record<MediaKind | "any", { accept: string; title: string; formats: string }> = {
  any: {
    accept: `image/*,${PDF_MIME_TYPE}`,
    title: "Drop images or PDFs to upload",
    formats: "PNG, JPEG, GIF, or WebP up to 5 MB. PDF up to 20 MB.",
  },
  image: {
    accept: "image/*",
    title: "Drop images to upload",
    formats: "PNG, JPEG, GIF, or WebP up to 5 MB.",
  },
  pdf: {
    accept: PDF_MIME_TYPE,
    title: "Drop a PDF to upload",
    formats: "PDF up to 20 MB.",
  },
};

function unwrapPayload<T>(raw: unknown): T {
  if (
    raw &&
    typeof raw === "object" &&
    !Array.isArray(raw) &&
    (raw as { ok?: unknown }).ok === true &&
    Object.prototype.hasOwnProperty.call(raw, "data")
  ) {
    return (raw as { data: T }).data;
  }
  return raw as T;
}

async function requestAssets<T>(init?: RequestInit): Promise<T> {
  const response = await fetch("/api/site-admin/assets", {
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
  const error = raw as { error?: string } | null;
  if (!response.ok) throw new Error(error?.error || `Asset request failed (${response.status})`);
  return unwrapPayload<T>(raw);
}

function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  const chunkSize = 0x8000;
  for (let index = 0; index < bytes.length; index += chunkSize) {
    out += String.fromCharCode(...bytes.subarray(index, index + chunkSize));
  }
  return window.btoa(out);
}

async function uploadRequest(file: File): Promise<RequestInit> {
  if (isPdfFile(file)) {
    if (file.size > MAX_PDF_BYTES) throw new Error(PDF_TOO_LARGE_MESSAGE);
    return {
      method: "POST",
      headers: {
        "content-type": PDF_MIME_TYPE,
        [ASSET_FILENAME_HEADER]: encodeURIComponent(file.name),
      },
      body: file,
    };
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  return {
    method: "POST",
    body: JSON.stringify({
      filename: file.name,
      contentType: file.type || "application/octet-stream",
      base64: bytesToBase64(bytes),
    }),
  };
}

export async function uploadSiteAdminAsset(file: File): Promise<SiteAdminAsset> {
  const uploaded = await requestAssets<{
    key: string;
    url: string;
    size: number;
    contentType: string;
    version: string;
  }>(await uploadRequest(file));
  return {
    ...uploaded,
    filename: file.name,
    uploadedAt: new Date().toISOString(),
  };
}

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function isPdfAsset(asset: SiteAdminAsset): boolean {
  return asset.contentType === PDF_MIME_TYPE;
}

function assetDisplayName(asset: SiteAdminAsset): string {
  const stem = asset.filename.replace(/\.[^.]+$/, "");
  if (/^[a-f0-9]{16,64}$/i.test(stem)) return isPdfAsset(asset) ? "Uploaded PDF" : "Uploaded image";
  return asset.filename;
}

export function SiteAdminMediaLibrary({
  mode = "manage",
  kind,
  onSelect,
  onClose,
  refresh = 0,
}: {
  mode?: "manage" | "pick";
  /** Limits the library to files that fit the field being filled. */
  kind?: MediaKind;
  onSelect?: (asset: SiteAdminAsset) => void;
  onClose?: () => void;
  /** Another number reads the files again. */
  refresh?: number;
}) {
  const uploadHint = UPLOAD_HINTS[kind ?? "any"];
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [assets, setAssets] = useState<SiteAdminAsset[]>([]);
  const [query, setQuery] = useState("");
  const [usageFilter, setUsageFilter] = useState("all");
  const [descriptions, setDescriptions] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState("");
  const [uploadProgress, setUploadProgress] = useState("");
  const [view, setView] = useState<"grid" | "list">("list");
  const [brokenAssets, setBrokenAssets] = useState<Set<string>>(() => new Set());
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  async function loadAssets() {
    setLoading(true);
    setError("");
    try {
      const payload = await requestAssets<AssetsPayload>();
      setAssets(payload.assets || []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAssets();
  }, [refresh]);

  const usableAssets = useMemo(
    () => assets.filter((asset) => !kind || isPdfAsset(asset) === (kind === "pdf")),
    [assets, kind],
  );

  const visibleAssets = useMemo(() => {
    const normalized = query.trim().toLowerCase();
    return usableAssets.filter((asset) => {
      const used = Boolean(asset.references?.length);
      if (usageFilter === "used" && !used) return false;
      if (usageFilter === "unused" && (!asset.usageVerified || used)) return false;
      return [asset.filename, asset.key, asset.contentType, ...(asset.references || []).map((ref) => ref.path)].some((value) =>
        value.toLowerCase().includes(normalized),
      );
    });
  }, [usableAssets, query, usageFilter]);

  async function uploadFiles(files: FileList | File[]) {
    const list = Array.from(files).filter((file) => file.size > 0);
    if (list.length === 0) return;
    if (kind && list.some((file) => isPdfFile(file) !== (kind === "pdf"))) {
      setError(kind === "pdf" ? "Choose a PDF file." : "Choose an image file.");
      return;
    }
    setBusyKey("upload");
    setError("");
    setNotice("");
    try {
      const uploaded: SiteAdminAsset[] = [];
      for (const [index, file] of list.entries()) {
        setUploadProgress(`${index + 1} of ${list.length}`);
        uploaded.push(await uploadSiteAdminAsset(file));
      }
      await loadAssets();
      setNotice(`${uploaded.length} asset${uploaded.length === 1 ? "" : "s"} uploaded.`);
      if (mode === "pick" && uploaded[0] && onSelect) onSelect(uploaded[0]);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey("");
      setUploadProgress("");
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  async function deleteAsset(asset: SiteAdminAsset) {
    if (!asset.usageVerified || asset.references?.length) return;
    // The reference scan covers this site only, and PDF links are often shared elsewhere.
    const warning = isPdfAsset(asset) ? " Links to it from other sites and messages will stop working." : "";
    if (!window.confirm(`Delete ${asset.filename}?${warning}`)) return;
    setBusyKey(asset.key);
    setError("");
    try {
      await requestAssets<{ deleted: true }>({
        method: "DELETE",
        body: JSON.stringify({ key: asset.key, version: asset.version }),
      });
      setAssets((current) => current.filter((item) => item.key !== asset.key));
      setNotice(`${asset.filename} deleted.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey("");
    }
  }

  function assetMarkdown(asset: SiteAdminAsset) {
    if (isPdfAsset(asset)) return pdfMarkdownLink(assetDisplayName(asset), asset.url);
    const alt = (descriptions[asset.key] || "").replace(/([\\[\]])/g, "\\$1").replace(/\s+/g, " ");
    return `![${alt}](<${asset.url}>)`;
  }

  async function copyAsset(asset: SiteAdminAsset, markdown = false) {
    try {
      await navigator.clipboard.writeText(markdown ? assetMarkdown(asset) : asset.url);
      setNotice(`${asset.filename} ${!markdown ? "URL" : isPdfAsset(asset) ? "Markdown link" : "image Markdown"} copied.`);
    } catch { setError("Clipboard unavailable. Open the file to copy its URL."); }
  }

  function renderAssetPreview(asset: SiteAdminAsset) {
    if (isPdfAsset(asset)) return <span className={styles.assetFileMark}>PDF</span>;
    if (asset.contentType.startsWith("image/") && !brokenAssets.has(asset.key)) {
      return (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={asset.url}
            alt=""
            onError={() => setBrokenAssets((current) => new Set(current).add(asset.key))}
          />
          {asset.size <= 100 ? (
            <span className={styles.assetPreviewBadge}>Transparent or empty image</span>
          ) : null}
        </>
      );
    }
    return (
      <span>{brokenAssets.has(asset.key) ? "Preview unavailable" : asset.contentType}</span>
    );
  }

  return (
    <section className={styles.mediaLibrary} aria-label="Media library">
      <div className={styles.contentIndexHeader}>
        <div className={styles.contentIndexTitleLine}>
          <h2 className={styles.panelTitle}>{mode === "pick" ? "Choose media" : "Files"}</h2>
          <span className={styles.contentIndexCount}>
            {loading ? "Loading files…" : `${usableAssets.length} ${usableAssets.length === 1 ? "file" : "files"}`}
          </span>
        </div>
        <div className={styles.contentIndexHeaderActions}>
          <input
            type="search"
            aria-label="Search media"
            className={`${styles.textField} ${styles.contentIndexSearch}`}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search files or references"
          />
          <select aria-label="Media usage" className={`${styles.textField} ${styles.contentIndexFilter}`} data-active={usageFilter !== "all"}
            value={usageFilter} onChange={(event) => setUsageFilter(event.target.value)}>
            <option value="all">All files</option>
            <option value="used">In use</option>
            <option value="unused">Unused</option>
          </select>
          <div className={styles.segmented} role="group" aria-label="Media view">
            <button type="button" data-active={view === "grid"} aria-pressed={view === "grid"} onClick={() => setView("grid")}>
              Grid
            </button>
            <button type="button" data-active={view === "list"} aria-pressed={view === "list"} onClick={() => setView("list")}>
              List
            </button>
          </div>
          <Button
            onClick={() => inputRef.current?.click()}
            tone="accent"
            size="sm"
            disabled={busyKey === "upload"}
          >
            {busyKey === "upload" ? `Uploading ${uploadProgress}` : "Upload"}
          </Button>
          <input
            ref={inputRef}
            hidden
            type="file"
            accept={uploadHint.accept}
            multiple={mode === "manage"}
            onChange={(event) => {
              if (event.target.files) void uploadFiles(event.target.files);
            }}
          />
          {onClose ? (
            <Button onClick={onClose} variant="ghost" size="sm">
              Close
            </Button>
          ) : null}
        </div>
      </div>

      {notice ? <StatusNotice tone="success">{notice}</StatusNotice> : null}
      {error ? <StatusNotice tone="danger">{error}</StatusNotice> : null}

      <div
        className={styles.assetDropZone}
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          void uploadFiles(event.dataTransfer.files);
        }}
      >
        <strong>{busyKey === "upload" ? `Uploading ${uploadProgress}` : uploadHint.title}</strong>
        <span>{uploadHint.formats}</span>
        <p>Uploaded files are public: anyone with the link can open them.{kind === "image" ? "" : " A PDF also shows its file name."}</p>
      </div>

      {!loading && !error && visibleAssets.length === 0 ? (
        <p className={styles.listEmpty}>{usableAssets.length ? <>No file matches.{" "}
          <button type="button" className={styles.inlineLink} onClick={() => { setQuery(""); setUsageFilter("all"); }}>Show all files</button></> : "No files yet."}</p>
      ) : null}
      <div className={styles.assetGrid} data-view={view}>
        {visibleAssets.map((asset) => (
          <article key={asset.key} className={styles.assetItem} data-file={isPdfAsset(asset)}>
            {onSelect ? (
              <button
                type="button"
                className={styles.assetPreview}
                onClick={() => onSelect(asset)}
                aria-label={`Use ${asset.filename}`}
              >
                {renderAssetPreview(asset)}
              </button>
            ) : (
              <a
                className={styles.assetPreview}
                href={asset.url}
                target="_blank"
                rel="noreferrer"
                aria-label={`Open ${asset.filename}`}
              >
                {renderAssetPreview(asset)}
              </a>
            )}
            <div className={styles.assetMeta}>
              <strong title={asset.filename}>{assetDisplayName(asset)}</strong>
              <small>
                {asset.contentType.replace(/^.*\//, "").toUpperCase()} · {formatBytes(asset.size)}
              </small>
              {asset.uploadedAt ? (
                <small>{new Date(asset.uploadedAt).toLocaleDateString()}</small>
              ) : null}
              <details className={styles.assetReferences}>
                <summary>{!asset.usageVerified ? "Usage not verified" : asset.references?.length ? `${asset.references.length} references` : "No references"}</summary>
                {asset.references?.length ? <ul>{asset.references.map((ref) => <li key={`${ref.environment}:${ref.state}:${ref.path}`}>
                  <span>{ref.environment} / {ref.state}</span> <code>{ref.path}</code>
                </li>)}</ul> : null}
                {isPdfAsset(asset) ? null : <label className={styles.fieldLabel}>
                  Image description (alt text)
                  <input className={styles.textField} value={descriptions[asset.key] || ""} onChange={(event) => { const value = event.target.value; setDescriptions((current) => ({ ...current, [asset.key]: value })); }} />
                </label>}
                <Button variant="ghost" size="sm" onClick={() => void copyAsset(asset, true)}>{isPdfAsset(asset) ? "Copy Markdown link" : "Copy image Markdown"}</Button>
              </details>
            </div>
            <div className={styles.assetActions}>
              {onSelect ? (
                <Button onClick={() => onSelect(asset)} tone="accent" size="sm">
                  Use
                </Button>
              ) : (
                <Button
                  onClick={() => void copyAsset(asset)}
                  variant="subtle"
                  size="sm"
                >
                  Copy link
                </Button>
              )}
              <Button
                onClick={() => void deleteAsset(asset)}
                variant="ghost"
                tone="danger"
                size="sm"
                disabled={Boolean(busyKey) || !asset.usageVerified || Boolean(asset.references?.length)}
                title={!asset.usageVerified ? "Refresh to verify references before deletion" : asset.references?.length ? "Remove draft and published references first" : "Delete unused file"}
              >
                Delete
              </Button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
