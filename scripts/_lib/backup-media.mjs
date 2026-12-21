// Lists the media bucket and copies its files into a backup.
//
// The list comes from the bucket itself, never from the pages that use it: a
// file nothing links to yet is just as lost when it is deleted. There are two
// ways to get it. Site Admin reads it through the Worker's own bucket binding,
// so the deploy token needs no R2 permission. The Cloudflare API covers a Site
// Admin that does not offer the list yet, while the token can read R2.

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";

import { checksum } from "./backup-store.mjs";

const DOWNLOAD_ATTEMPTS = 3;
const PARALLEL_DOWNLOADS = 6;

const encodeKey = (key) => key.split("/").map(encodeURIComponent).join("/");

async function readJson(url, headers) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(60_000) });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) throw new Error(`HTTP ${response.status}`);
  return payload;
}

async function listFromSiteAdmin({ origin, token }) {
  if (!token) throw new Error("no admin sign-in is configured");
  const { data } = await readJson(`${origin}/api/site-admin/assets?scope=bucket`, { Authorization: `Bearer ${token}` });
  if (!Array.isArray(data?.files)) throw new Error("the deployed Site Admin does not offer it yet");
  return data.files;
}

async function listFromCloudflare({ accountId, apiToken, bucket }) {
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/r2/buckets/${bucket}/objects?per_page=1000`;
  const files = [];
  for (let cursor = ""; ; ) {
    const page = await readJson(`${url}${cursor && `&cursor=${encodeURIComponent(cursor)}`}`, {
      Authorization: `Bearer ${apiToken}`,
    });
    for (const { custom_metadata: metadata = {}, etag, http_metadata: httpMetadata = {}, key, size } of page.result) {
      files.push({ etag, httpMetadata, key, metadata, size });
    }
    if (!page.result_info?.is_truncated) return files;
    // Stopping here would leave a partial list that looks complete.
    if (!page.result_info.cursor || page.result_info.cursor === cursor) throw new Error("it ended early");
    cursor = page.result_info.cursor;
  }
}

/**
 * Every object in the bucket, sorted by key.
 * @returns {Promise<{ files: object[], source: string }>}
 */
export async function listBucket({ cloudflare, siteAdmin }) {
  const failures = [];
  for (const [source, list] of [
    ["Site Admin", () => listFromSiteAdmin(siteAdmin)],
    ["Cloudflare API", () => listFromCloudflare(cloudflare)],
  ]) {
    try {
      const files = await list();
      if (files.length === 0) throw new Error("it is empty");
      if (!files.every(({ etag, key, size }) => key && etag && Number.isInteger(size))) {
        throw new Error("an entry has no name, size or checksum");
      }
      return { files: files.sort((a, b) => (a.key < b.key ? -1 : 1)), source };
    } catch (error) {
      failures.push(`${source}: ${error.message}`);
    }
  }
  throw new Error(`No complete list of the media bucket. ${failures.join(". ")}`);
}

/**
 * Where to keep each file. Names stay as they are, so a person can find a
 * picture by hand. A name that could leave the folder, or that macOS cannot
 * keep apart from another one, is replaced; the manifest records the real key.
 */
export function assignPaths(keys) {
  const taken = new Map();
  const fold = (name) => name.normalize("NFC").toLowerCase();
  return keys.map((key) => {
    const parts = key.split("/");
    const parents = parts.slice(0, -1).map((_, index) => fold(parts.slice(0, index + 1).join("/")));
    const usable =
      parts.every((part) => part && !/^\.+$|^\.DS_Store$|[\0-\x1f\x7f]/.test(part) && Buffer.byteLength(part) <= 200) &&
      Buffer.byteLength(key) <= 700 &&
      !taken.has(fold(key)) &&
      parents.every((parent) => taken.get(parent) !== "file");
    if (!usable) {
      const [extension = ""] = /\.[A-Za-z0-9]{1,8}$/.exec(key) ?? [];
      return `renamed/${createHash("sha256").update(key).digest("hex").slice(0, 32)}${extension.toLowerCase()}`;
    }
    taken.set(fold(key), "file");
    for (const parent of parents) taken.set(parent, "folder");
    return key;
  });
}

/** Whether these are the bytes the bucket holds, as far as its etag can tell. */
export function matchesBucket(bytes, { etag, size }) {
  // The etag is the file's MD5, unless it was uploaded in parts.
  return (
    bytes.length === size &&
    (!/^[0-9a-f]{32}$/.test(etag) || createHash("md5").update(bytes).digest("hex") === etag)
  );
}

async function download(file, origin) {
  // An empty file has no range to ask for.
  if (file.size === 0) return Buffer.alloc(0);
  for (let attempt = 1; ; attempt += 1) {
    try {
      // The etag in the URL keeps an older cached copy out. Asking for a range
      // matters too: Cloudflare adds a script to whole HTML files on the way.
      const version = `${file.etag}${attempt > 1 ? `-${attempt}` : ""}`;
      const response = await fetch(`${origin}/${encodeKey(file.key)}?v=${encodeURIComponent(version)}`, {
        headers: { range: "bytes=0-" },
        signal: AbortSignal.timeout(120_000),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (!matchesBucket(bytes, file)) throw new Error("the content differs from the bucket's");
      return bytes;
    } catch (error) {
      if (attempt === DOWNLOAD_ATTEMPTS) throw new Error(`Could not download ${file.key}: ${error.message}`);
      await pause(500 * attempt);
    }
  }
}

/**
 * Puts every file under `<dir>/images`. A file that has not changed since the
 * previous backup is copied from there. One file that cannot be fetched and
 * checked fails the whole run.
 * @param previous an intact backup, or null
 */
export async function copyBucket({ dir, files, origin, previous }) {
  // The Cloudflare dashboard keeps an empty object to show an empty folder.
  const isFolder = ({ key, size }) => key.endsWith("/") && size === 0;
  const wanted = files.filter((file) => !isFolder(file));
  const paths = assignPaths(wanted.map(({ key }) => key));
  const kept = new Map(previous?.manifest.files.filter(({ key }) => key).map((file) => [file.key, file]));
  const entries = [];
  const queue = [...wanted.entries()];
  let reused = 0;

  async function worker() {
    for (let item = queue.shift(); item; item = queue.shift()) {
      const [index, file] = item;
      const relative = `images/${paths[index]}`;
      const target = path.join(dir, relative);
      const same = kept.get(file.key);
      let sha256;
      await mkdir(path.dirname(target), { recursive: true });
      if (same?.etag === file.etag && same.bytes === file.size) {
        // On APFS the copy shares its disk space with the original.
        await copyFile(path.join(previous.dir, same.path), target, constants.COPYFILE_FICLONE);
        sha256 = same.sha256;
        reused += 1;
      } else {
        const bytes = await download(file, origin);
        await writeFile(target, bytes);
        sha256 = checksum(bytes);
      }
      const { etag, httpMetadata, key, metadata, size } = file;
      entries[index] = { path: relative, bytes: size, sha256, key, etag, httpMetadata, metadata };
    }
  }

  const results = await Promise.allSettled(
    Array.from({ length: PARALLEL_DOWNLOADS }, () =>
      worker().catch((error) => {
        queue.length = 0;
        throw error;
      })),
  );
  const failure = results.find(({ status }) => status === "rejected");
  if (failure) throw failure.reason;
  return { entries, folders: files.filter(isFolder).map(({ key }) => key), reused };
}
