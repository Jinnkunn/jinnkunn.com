import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const CLASSIC_LAYOUT = path.join(ROOT, "app", "(classic)", "layout.tsx");
const CLASSIC_CSS = path.join(ROOT, "app", "(classic)", "classic.css");
// Route-scoped sheets: imported by their own segment layout instead of the
// classic layout, so other public pages do not load them.
const ROUTE_SCOPED_CSS = [
  { layout: path.join(ROOT, "app", "(classic)", "calendar", "layout.tsx"), file: "calendar.css" },
];

const EXPECTED_LAYOUT_IMPORTS = [
  "classic.css",
  "design-system-bridge.css",
  "search.css",
  "toc.css",
  "lightbox.css",
  "publications.css",
  "blog-index.css",
  "news.css",
  "teaching.css",
  "course.css",
  "works.css",
  "home.css",
  "bio.css",
  "posts-mdx.css",
  "page-overrides.css",
  "notion-blocks.css",
  "navigation.css",
  "runtime-polish.css",
  "announcement.css",
  "monochrome.css",
];

const EXPECTED_CLASSIC_IMPORTS = [
  "../../public/styles/super-inline.css",
  "katex/dist/katex.min.css",
  "../../public/styles/static.css",
  "../../public/styles/notion.css",
  "../../public/styles/super.css",
  "../../public/styles/super-nav.css",
];

function assert(condition, message, details = {}) {
  if (condition) return;
  const suffix = Object.keys(details).length
    ? `\n${JSON.stringify(details, null, 2)}`
    : "";
  throw new Error(`${message}${suffix}`);
}

function read(file) {
  return fs.readFileSync(file, "utf8");
}

function extractSideEffectCssImports(source) {
  return Array.from(source.matchAll(/import\s+["']\.\/([^"']+\.css)["'];/g)).map(
    (match) => match[1],
  );
}

function extractCssImports(source) {
  return Array.from(source.matchAll(/@import\s+["']([^"']+)["'];/g)).map(
    (match) => match[1],
  );
}

function assertExactOrder(actual, expected, label) {
  assert(actual.length === expected.length, `${label} import count drifted`, {
    actual,
    expected,
  });
  expected.forEach((item, index) => {
    assert(actual[index] === item, `${label} import order drifted`, {
      index,
      actual,
      expected,
    });
  });
}

function main() {
  const layoutImports = extractSideEffectCssImports(read(CLASSIC_LAYOUT));
  assertExactOrder(layoutImports, EXPECTED_LAYOUT_IMPORTS, "Classic layout CSS");

  const classicImports = extractCssImports(read(CLASSIC_CSS));
  assertExactOrder(classicImports, EXPECTED_CLASSIC_IMPORTS, "Classic base CSS");

  assert(
    layoutImports.indexOf("page-overrides.css") > layoutImports.indexOf("home.css") &&
      layoutImports.indexOf("page-overrides.css") > layoutImports.indexOf("works.css"),
    "page-overrides.css must stay after page-specific CSS",
    { layoutImports },
  );
  assert(
    layoutImports.at(-3) === "runtime-polish.css" &&
      layoutImports.at(-2) === "announcement.css" &&
      layoutImports.at(-1) === "monochrome.css",
    "announcement and monochrome CSS must stay after the regular classic CSS layers",
    { layoutImports },
  );

  for (const { layout, file } of ROUTE_SCOPED_CSS) {
    assert(!layoutImports.includes(file), `${file} is route-scoped; do not import it from the classic layout`);
    assert(
      read(layout).includes(`import "../${file}";`),
      `${path.relative(ROOT, layout)} must import ../${file}`,
    );
  }

  console.log("[classic-css-boundary-check] passed");
}

main();
