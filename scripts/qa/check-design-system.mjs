import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const TARGET_DIRS = [
  path.join(ROOT, "app"),
  path.join(ROOT, "public", "styles"),
];

// Where `--ds-*` names are defined and used, for the undefined-name check.
const TOKEN_DIRS = [path.join(ROOT, "app"), path.join(ROOT, "components")];

const EXCEPTION_FILES = new Set([
  "app/design-system.css",
  "app/(classic)/notion-blocks.css",
  "public/styles/notion.css",
]);
const EXCEPTION_PREFIXES = ["public/styles/super"];

const COLOR_LITERAL_RE = /\brgba?\([^)]*\)|\bhsla?\([^)]*\)|#[0-9A-Fa-f]{3,8}\b/g;

function rel(absPath) {
  return path.relative(ROOT, absPath).replace(/\\/g, "/");
}

function walk(dirAbs, out, extension = /\.css$/) {
  let entries = [];
  try {
    entries = fs.readdirSync(dirAbs, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    const abs = path.join(dirAbs, entry.name);
    if (entry.isDirectory()) {
      walk(abs, out, extension);
      continue;
    }
    if (entry.isFile() && extension.test(abs)) out.push(abs);
  }
}

function shouldSkip(relPath) {
  if (EXCEPTION_FILES.has(relPath)) return true;
  return EXCEPTION_PREFIXES.some((prefix) => relPath.startsWith(prefix));
}

function collectColorLiteralViolations(source, relPath) {
  const lines = source.split(/\r?\n/);
  const out = [];

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!COLOR_LITERAL_RE.test(line)) continue;
    COLOR_LITERAL_RE.lastIndex = 0;
    out.push({
      file: relPath,
      line: i + 1,
      snippet: line.trim(),
    });
  }

  return out;
}

/* The browser silently drops a declaration that uses a name nobody defines, so a
 * border or a background just goes missing. A use with a fallback is fine. */
function collectUndefinedTokens() {
  const files = [];
  for (const dir of TOKEN_DIRS) walk(dir, files, /\.(css|tsx?)$/);
  const sources = files.sort().map((file) => [rel(file), fs.readFileSync(file, "utf8")]);
  const defined = new Set(
    sources.flatMap(([, source]) => source.match(/--ds-[\w-]+(?=["']?\]?\s*:)/g) ?? []),
  );
  return sources.flatMap(([file, source]) =>
    source.split(/\r?\n/).flatMap((line, index) =>
      [...line.matchAll(/var\(\s*(--ds-[\w-]+)\s*\)/g)]
        .filter(([, name]) => !defined.has(name))
        .map(([snippet]) => ({ file, line: index + 1, snippet }))));
}

function main() {
  const undefinedTokens = collectUndefinedTokens();
  if (undefinedTokens.length > 0) {
    console.error("[design-system] These --ds-* names are not defined in app/ or components/:");
    for (const use of undefinedTokens) console.error(`- ${use.file}:${use.line} ${use.snippet}`);
    process.exit(1);
  }

  const cssFiles = [];
  for (const targetDir of TARGET_DIRS) walk(targetDir, cssFiles);

  cssFiles.sort((a, b) => a.localeCompare(b));

  const scanned = [];
  const violations = [];

  for (const absFile of cssFiles) {
    const relFile = rel(absFile);
    if (shouldSkip(relFile)) continue;
    scanned.push(relFile);

    const source = fs.readFileSync(absFile, "utf8");
    violations.push(...collectColorLiteralViolations(source, relFile));
  }

  if (violations.length > 0) {
    console.error("[design-system] Core surface color literal violations detected:");
    for (const violation of violations) {
      console.error(`- ${violation.file}:${violation.line}`);
      console.error(`  ${violation.snippet}`);
    }
    console.error(
      "\nOnly documented compatibility exceptions may contain raw color literals:",
    );
    console.error(
      "- app/design-system.css, app/(classic)/notion-blocks.css, public/styles/notion.css, public/styles/super*.css",
    );
    process.exit(1);
  }

  console.log(`[design-system] Checked ${scanned.length} core-surface CSS files (OK).`);
}

main();
