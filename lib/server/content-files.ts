import "server-only";

import fs from "node:fs";
import path from "node:path";

import { localContentOverridesEnabled } from "./local-content-overrides.ts";

function sanitizeRelPath(relPath: string): string {
  const rel = String(relPath || "").trim().replace(/^\/+/, "");
  if (!rel) return "";
  // Prevent traversal; these helpers are only for `content/**` lookups.
  if (rel.includes("..")) return "";
  return rel;
}

function getGeneratedContentRoots(): string[] {
  const cwd = process.cwd();
  const dirs = [
    path.join(cwd, "content", "generated"),
    path.join(cwd, "server-functions", "default", "content", "generated"),
    path.join(cwd, ".open-next", "server-functions", "default", "content", "generated"),
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const dir of dirs) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    out.push(dir);
  }
  return out;
}

function getLocalContentRoots(): string[] {
  if (!localContentOverridesEnabled()) return [];
  const cwd = process.cwd();
  const dirs = [
    path.join(cwd, "content", "local"),
    path.join(cwd, "server-functions", "default", "content", "local"),
    path.join(cwd, ".open-next", "server-functions", "default", "content", "local"),
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const dir of dirs) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    out.push(dir);
  }
  return out;
}

function getFilesystemContentRoots(): string[] {
  const cwd = process.cwd();
  const dirs = [
    path.join(cwd, "content", "filesystem"),
    path.join(cwd, "server-functions", "default", "content", "filesystem"),
    path.join(cwd, ".open-next", "server-functions", "default", "content", "filesystem"),
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const dir of dirs) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    out.push(dir);
  }
  return out;
}

export function getContentFileCandidates(relPath: string): string[] {
  const rel = sanitizeRelPath(relPath);
  if (!rel) return [];
  const local = getLocalContentRoots().map((root) => path.join(root, rel));
  const filesystem = getFilesystemContentRoots().map((root) => path.join(root, rel));
  const generated = getGeneratedContentRoots().map((root) => path.join(root, rel));
  return [...local, ...filesystem, ...generated];
}

export function findFirstExistingFile(candidates: string[]): string | null {
  for (const p of candidates) {
    try {
      if (fs.statSync(p).isFile()) return p;
    } catch {
      // ignore
    }
  }
  return null;
}

export function findContentFile(relPath: string): string | null {
  return findFirstExistingFile(getContentFileCandidates(relPath));
}

export function readJsonFile(filePath: string): unknown | null {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function isDirSync(dir: string): boolean {
  try {
    return fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

export function getGeneratedContentDir(): string {
  const candidates = getGeneratedContentRoots();
  for (const dir of candidates) {
    if (isDirSync(dir)) return dir;
  }
  return candidates[0] ?? path.join(process.cwd(), "content", "generated");
}
