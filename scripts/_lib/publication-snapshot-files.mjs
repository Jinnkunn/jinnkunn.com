import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isPublicationSource, publicationSnapshot } from "../../lib/shared/publication-snapshot.mjs";

export function readPublicationSnapshot(root) {
  const sources = {};
  function walk(dir, prefix = "") {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = `${prefix}${entry.name}`;
      if (entry.isDirectory() && ["posts", "pages", "components", "filesystem"].includes(rel.split("/")[0])) walk(path.join(dir, entry.name), `${rel}/`);
      else if (entry.isFile() && isPublicationSource(rel)) sources[rel] = fs.readFileSync(path.join(dir, entry.name), "utf8");
    }
  }
  walk(path.join(root, "content"));
  return publicationSnapshot(sources);
}

export function validatePublishedSnapshot(value) {
  if (value?.version !== 1 || !value.sources || Array.isArray(value.sources) || typeof value.sources !== "object") {
    throw new Error("Invalid published content baseline.");
  }
  for (const [rel, body] of Object.entries(value.sources)) {
    if (!isPublicationSource(rel) || typeof body !== "string" || rel.includes("\\") ||
        rel.includes("\0") || rel.split("/").some((part) => part === ".." || part === "." || !part)) {
      throw new Error("Invalid path or source in published content baseline.");
    }
  }
  const snapshot = publicationSnapshot(value.sources);
  if (snapshot.sha !== value.sha) throw new Error("Published content baseline checksum mismatch.");
  return snapshot;
}

// Only call with an immutable release workspace, never the operator's checkout.
export function materializePublicationSnapshot(root, baseline) {
  const { sources, sha } = validatePublishedSnapshot(baseline);
  const content = path.join(root, "content");
  for (const rel of Object.keys(readPublicationSnapshot(root).sources)) {
    if (!Object.hasOwn(sources, rel)) fs.unlinkSync(path.join(content, rel));
  }
  for (const [rel, body] of Object.entries(sources)) {
    const file = path.join(content, rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  }
  if (readPublicationSnapshot(root).sha !== sha) throw new Error("Could not reproduce the published content baseline.");
}

/** Unix milliseconds. A row saved in May 2026 holds an ISO date instead. */
function saveTime(save) {
  const time = Number(save.updated_at);
  return Number.isFinite(time) ? time : Date.parse(String(save.updated_at));
}

/** When a text became what it is, going by the saves of its file. */
function savedSince(saves, sha) {
  const dated = saves
    .map((save) => ({ sha: save.sha, at: saveTime(save) }))
    .filter(({ at }) => at > 0)
    .sort((a, b) => a.at - b.at);
  let run = null;
  let since = null;
  // Oldest first. A text saved again unchanged is as old as its first save, and
  // one that was changed and then put back is as old as the putting back.
  for (const save of dated) {
    if (save.sha !== sha) {
      run = null;
      continue;
    }
    run ??= save.at;
    since = run;
  }
  return since;
}

/**
 * Gives each published file the time its text was saved.
 *
 * The build dates a page by its file (`scripts/build/prebuild.mjs`), and the
 * files of a release workspace were all written a moment ago. Without this,
 * every release and every publication tells the sitemap that every page changed
 * that minute.
 *
 * `saves` are the rows of `content_files` and `content_files_history` for these
 * files: `rel_path`, `sha`, `updated_at`. Returns the files that no save accounts
 * for. They get the time 0, which the build reads as no date at all: the time a
 * file was written here says nothing about its page.
 */
export function datePublishedFiles(root, baseline, saves) {
  const byFile = new Map();
  for (const save of saves) {
    if (!byFile.has(save.rel_path)) byFile.set(save.rel_path, []);
    byFile.get(save.rel_path).push(save);
  }
  const undated = [];
  for (const [rel, body] of Object.entries(baseline.sources)) {
    const since = savedSince(byFile.get(rel) ?? [], createHash("sha1").update(body).digest("hex"));
    if (since === null) undated.push(rel);
    const time = new Date(since ?? 0);
    fs.utimesSync(path.join(root, "content", rel), time, time);
  }
  return undated;
}
