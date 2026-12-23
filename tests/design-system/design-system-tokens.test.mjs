import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  DESIGN_THEMES,
  designThemeMeta,
  designThemeTokens,
  designViewportThemeColors,
  legacyBridgeVarNames,
} from "../../lib/design-system/tokens.ts";

const ROOT = process.cwd();
const DESIGN_SYSTEM_CSS = fs.readFileSync(
  path.join(ROOT, "app/design-system.css"),
  "utf8",
);
const CLASSIC_BRIDGE_CSS = fs.readFileSync(
  path.join(ROOT, "app/(classic)/design-system-bridge.css"),
  "utf8",
);
function readWorkspaceCssBundle() {
  const stylesRoot = path.join(ROOT, "apps/workspace/src/styles");
  const parts = [
    fs.readFileSync(path.join(ROOT, "apps/workspace/src/index.css"), "utf8"),
  ];
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(abs);
      else if (entry.isFile() && entry.name.endsWith(".css")) {
        parts.push(fs.readFileSync(abs, "utf8"));
      }
    }
  };
  walk(stylesRoot);
  return parts.join("\n");
}

const WORKSPACE_CSS = readWorkspaceCssBundle();

test("design-system-tokens: each theme exposes foundation, semantic, and component sections", () => {
  assert.deepEqual([...DESIGN_THEMES], ["light", "dark"]);

  for (const theme of DESIGN_THEMES) {
    const sections = Object.keys(designThemeTokens[theme]).sort();
    assert.deepEqual(sections, ["component", "foundation", "semantic"]);
    assert.ok(Object.keys(designThemeTokens[theme].foundation).length > 0);
    assert.ok(Object.keys(designThemeTokens[theme].semantic).length > 0);
    assert.ok(Object.keys(designThemeTokens[theme].component).length > 0);
  }
});

test("design-system-tokens: legacy bridge variables are emitted in both bridge stylesheets", () => {
  for (const variableName of legacyBridgeVarNames) {
    assert.ok(
      DESIGN_SYSTEM_CSS.includes(`${variableName}:`),
      `missing ${variableName} in app/design-system.css`,
    );
    assert.ok(
      CLASSIC_BRIDGE_CSS.includes(`${variableName}:`),
      `missing ${variableName} in app/(classic)/design-system-bridge.css`,
    );
  }
});

test("design-system-tokens: theme metadata stays aligned with surface-page tokens", () => {
  assert.equal(
    designThemeMeta.light.themeColor,
    designThemeTokens.light.semantic.surfacePage,
  );
  assert.equal(
    designThemeMeta.dark.themeColor,
    designThemeTokens.dark.semantic.surfacePage,
  );
  assert.deepEqual(
    designViewportThemeColors,
    [
      {
        media: "(prefers-color-scheme: light)",
        color: designThemeMeta.light.themeColor,
      },
      {
        media: "(prefers-color-scheme: dark)",
        color: designThemeMeta.dark.themeColor,
      },
    ],
  );
});

test("design-system-tokens: every text grey reads on the page and on a soft surface", () => {
  const channels = (value) => (value.startsWith("#")
    ? value.slice(1).match(/../g).map((hex) => Number.parseInt(hex, 16))
    : value.match(/[\d.]+/g).map(Number));
  const paint = (value, base) => {
    const [red, green, blue, alpha = 1] = channels(value);
    return [red, green, blue].map((channel, index) => channel * alpha + base[index] * (1 - alpha));
  };
  const luminance = (color) => color
    .map((channel) => channel / 255)
    .map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
    .reduce((sum, channel, index) => sum + channel * [0.2126, 0.7152, 0.0722][index], 0);

  for (const theme of DESIGN_THEMES) {
    const tokens = designThemeTokens[theme].semantic;
    const page = channels(tokens.surfacePage);
    for (const grey of ["Secondary", "Muted", "Faint"]) {
      const value = tokens[`text${grey}`];
      // The list in tokens.ts only means something while it matches the stylesheet.
      assert.ok(DESIGN_SYSTEM_CSS.includes(`--ds-text-${grey.toLowerCase()}: ${value};`));
      for (const surface of [page, paint(tokens.surfaceSoft, page)]) {
        const [dark, light] = [luminance(paint(value, surface)), luminance(surface)].sort((a, b) => a - b);
        const contrast = (light + 0.05) / (dark + 0.05);
        assert.ok(contrast >= 4.5, `${theme} text${grey} is ${contrast.toFixed(2)}:1`);
      }
    }
  }
});

test("design-system-tokens: the design system check rejects names nothing defines", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "design-system-check-"));
  const run = (css) => {
    fs.mkdirSync(path.join(folder, "app"), { recursive: true });
    fs.writeFileSync(path.join(folder, "app", "page.css"), css);
    return spawnSync(process.execPath, [path.join(ROOT, "scripts/qa/check-design-system.mjs")], {
      cwd: folder,
      encoding: "utf8",
    });
  };
  try {
    const known = ".a { --ds-rule: 1px; border-width: var(--ds-rule); gap: var(--ds-other, 4px); }\n";
    assert.equal(run(known).status, 0);
    const failed = run(`${known}.b { color: var(--ds-missing); }\n`);
    assert.equal(failed.status, 1);
    assert.match(failed.stderr, /app\/page\.css:2 var\(--ds-missing\)/);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("design-system-tokens: Tauri workspace exposes shared semantic aliases", () => {
  const requiredAliases = [
    "--ds-surface-page: var(--color-bg-window)",
    "--ds-surface-panel: var(--color-bg-surface)",
    "--ds-text-primary: var(--color-text-primary)",
    "--ds-text-muted: var(--color-text-muted)",
    "--ds-border-subtle: var(--color-border-subtle)",
    "--ds-accent: var(--color-accent)",
  ];

  for (const alias of requiredAliases) {
    assert.ok(WORKSPACE_CSS.includes(alias), `missing workspace alias ${alias}`);
  }
});

test("design-system-tokens: public web exposes metadata and control primitives", () => {
  const requiredSelectors = [
    ".ds-meta-row",
    ".ds-meta-list",
    ".ds-status-marker",
    ".ds-status-marker__dot",
    ".ds-property-strip",
    ".ds-property-strip__property",
    ".ds-control-toolbar",
    ".ds-control-group",
    ".ds-control-button",
    ".ds-select-pill",
  ];

  for (const selector of requiredSelectors) {
    assert.ok(DESIGN_SYSTEM_CSS.includes(selector), `missing public web primitive ${selector}`);
  }
});
