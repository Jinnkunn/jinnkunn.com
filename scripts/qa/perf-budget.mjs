import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import zlib from "node:zlib";

import { startNextServer } from "../_lib/local-next.mjs";
import { launchBrowser } from "../_lib/playwright.mjs";

const OUT_ROOT = process.env.PERF_OUTPUT_DIR || path.join(process.cwd(), "output", "perf");
const TRUE_VALUES = new Set(["1", "true", "yes", "on"]);

function envFlag(name, defaultValue = false) {
  const raw = String(process.env[name] || "").trim().toLowerCase();
  if (!raw) return defaultValue;
  return TRUE_VALUES.has(raw);
}

function envNumber(name, defaultValue) {
  const n = Number.parseFloat(String(process.env[name] || ""));
  return Number.isFinite(n) ? n : defaultValue;
}

function parsePaths(value) {
  const raw = String(value || "")
    .split(/[\s,]+/g)
    .map((it) => String(it || "").trim())
    .filter(Boolean);
  const out = [];
  const seen = new Set();
  for (const it of raw) {
    const p = it.startsWith("/") ? it : `/${it}`;
    const normalized = p === "/" ? "/" : p.replace(/\/+$/g, "");
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
  }
  return out;
}

function isoStampForPath(d = new Date()) {
  return d.toISOString().replace(/[:.]/g, "-");
}

async function sleep(ms) {
  await new Promise((r) => setTimeout(r, ms));
}

async function waitForServer(url, timeoutMs = 45_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url, { redirect: "manual" });
      if (res.status >= 200 && res.status < 500) return;
    } catch {
      // ignore
    }
    await sleep(400);
  }
  throw new Error(`Server not ready: ${url}`);
}

function ensureBuild() {
  const r = spawnSync("npm", ["run", "build"], {
    stdio: "inherit",
    env: process.env,
  });
  if (r.status !== 0) {
    throw new Error("Build failed; cannot run performance budget checks.");
  }
}

function round(n, digits = 2) {
  const m = Math.pow(10, digits);
  return Math.round(Number(n || 0) * m) / m;
}

// Byte budgets catch what an unthrottled local LCP cannot: a 292 KB SVG drawn
// as an icon, a glyph that pulls a 160 KB fallback font, a new client bundle.
// Bodies are normalized with Brotli, with the encoded transfer size as a
// fallback when Playwright cannot read a body. Analytics and Cloudflare's
// injected scripts are outside the build and are excluded.
const BYTE_BUDGET_TYPES = ["document", "script", "stylesheet", "font", "image"];
// Calibrated 2026-12 at ~20 % above the heaviest of /, /blog, /publications,
// /teaching (script 146, stylesheet 40, font 77.5, image 29, total 333 KB).
// Quality-11 Brotli runs ~20 % smaller than Cloudflare's on-the-wire bytes.
const DEFAULT_BYTE_BUDGET_KB = {
  document: 25,
  script: 175,
  stylesheet: 50,
  font: 95,
  image: 80,
  total: 400,
};
const EXCLUDED_HOSTS = /(^|\.)(googletagmanager\.com|google-analytics\.com|cloudflareinsights\.com)$/;

function brotliBytes(buffer) {
  return zlib.brotliCompressSync(buffer, {
    params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11 },
  }).length;
}

async function responseBytes(response) {
  const request = response.request();
  const status = response.status();
  if (request.method() === "HEAD" || status === 204 || status === 205 || status === 304) return 0;
  try {
    const body = await response.body();
    return body.length ? brotliBytes(body) : 0;
  } catch {
    const { responseBodySize } = await request.sizes();
    if (Number.isSafeInteger(responseBodySize) && responseBodySize >= 0) return responseBodySize;
    throw new Error("The encoded response size is unavailable.");
  }
}

export function trackPageBytes(page) {
  const pending = [];
  const onResponse = (response) => {
    const url = new URL(response.url());
    if (EXCLUDED_HOSTS.test(url.hostname) || url.pathname.startsWith("/cdn-cgi/scripts/")) return;
    const type = response.request().resourceType();
    pending.push(
      responseBytes(response)
        .then((bytes) => ({ url: url.href, type, bytes }))
        .catch((error) => ({ url: url.href, error })),
    );
  };
  page.on("response", onResponse);
  return async () => {
    page.off("response", onResponse);
    const entries = await Promise.all(pending);
    const failed = entries.find((entry) => "error" in entry);
    if (failed) throw new Error(`Unable to measure the response for ${failed.url}.`, { cause: failed.error });
    const kb = { total: 0 };
    for (const t of BYTE_BUDGET_TYPES) kb[t] = 0;
    for (const e of entries) {
      const bucket = BYTE_BUDGET_TYPES.includes(e.type) ? e.type : null;
      if (bucket) kb[bucket] += e.bytes / 1024;
      kb.total += e.bytes / 1024;
    }
    for (const k of Object.keys(kb)) kb[k] = round(kb[k], 1);
    const largest = entries
      .sort((a, b) => b.bytes - a.bytes)
      .slice(0, 5)
      .map((e) => ({ url: e.url, type: e.type, kb: round(e.bytes / 1024, 1) }));
    return { kb, largest };
  };
}

async function collectRouteVitals(page, baseURL, routePath) {
  await page.addInitScript(() => {
    const state = { lcp: 0, cls: 0, inp: 0 };
    globalThis.__perfVitals = state;

    try {
      const lcpObs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          state.lcp = Math.max(state.lcp || 0, entry.startTime || 0);
        }
      });
      lcpObs.observe({ type: "largest-contentful-paint", buffered: true });
    } catch {
      // unsupported
    }

    try {
      const clsObs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.hadRecentInput) continue;
          state.cls += entry.value || 0;
        }
      });
      clsObs.observe({ type: "layout-shift", buffered: true });
    } catch {
      // unsupported
    }

    try {
      const inpObs = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (!entry.interactionId) continue;
          state.inp = Math.max(state.inp || 0, entry.duration || 0);
        }
      });
      inpObs.observe({ type: "event", durationThreshold: 16, buffered: true });
    } catch {
      // unsupported
    }
  });

  const response = await page.goto(`${baseURL}${routePath}`, { waitUntil: "networkidle" });
  if (!response?.ok() || new URL(page.url()).pathname !== routePath) {
    throw new Error(`Unexpected performance target: ${page.url()} (${response?.status()})`);
  }
  await page.locator("main").waitFor({ state: "visible" });
  if (!(await page.title()) || !(await page.locator("main").innerText()).trim()) {
    throw new Error(`Performance target is blank: ${routePath}`);
  }
  await page.waitForTimeout(1200);

  const vp = page.viewportSize() || { width: 1280, height: 800 };
  await page.mouse.click(Math.floor(vp.width * 0.5), Math.floor(vp.height * 0.45));
  await page.mouse.wheel(0, 450);
  await page.keyboard.press("Tab").catch(() => {});
  await page.waitForTimeout(600);

  const out = await page.evaluate(() => {
    const nav = performance.getEntriesByType("navigation")[0];
    const navObj = nav || {};
    const ttfb =
      typeof navObj.responseStart === "number" && navObj.responseStart >= 0
        ? navObj.responseStart
        : 0;
    const vitals = globalThis.__perfVitals || { lcp: 0, cls: 0, inp: 0 };
    return {
      lcp: Number(vitals.lcp || 0),
      cls: Number(vitals.cls || 0),
      inp: Number(vitals.inp || 0),
      ttfb: Number(ttfb || 0),
    };
  });

  return {
    lcp: round(out.lcp, 1),
    cls: round(out.cls, 4),
    inp: round(out.inp, 1),
    ttfb: round(out.ttfb, 1),
  };
}

async function main() {
  const skipBuild = envFlag("PERF_SKIP_BUILD");
  const strict = envFlag("PERF_STRICT", true);
  const portRaw = Number.parseInt(String(process.env.PERF_PORT || "3014"), 10);
  const port = Number.isFinite(portRaw) && portRaw > 0 ? portRaw : 3014;
  const baseURL = `http://127.0.0.1:${port}`;

  const budget = {
    lcpMs: Math.max(1, envNumber("PERF_BUDGET_LCP_MS", 4500)),
    cls: Math.max(0.001, envNumber("PERF_BUDGET_CLS", 0.12)),
    inpMs: Math.max(1, envNumber("PERF_BUDGET_INP_MS", 300)),
    kb: Object.fromEntries(
      Object.entries(DEFAULT_BYTE_BUDGET_KB).map(([type, kb]) => [
        type,
        Math.max(1, envNumber(`PERF_BUDGET_${type.toUpperCase()}_KB`, kb)),
      ]),
    ),
  };

  const paths = parsePaths(process.env.PERF_PATHS || "/,/blog,/publications,/teaching");
  if (!paths.length) throw new Error("No PERF_PATHS selected.");

  const stamp = isoStampForPath();
  const outDir = path.join(OUT_ROOT, stamp);
  await mkdir(outDir, { recursive: true });

  let server = null;
  let browser = null;

  const report = {
    generatedAt: new Date().toISOString(),
    baseURL,
    skipBuild,
    strict,
    budget,
    paths,
    pages: [],
    summary: {
      failingPages: 0,
      maxLcp: 0,
      maxCls: 0,
      maxInp: 0,
    },
  };

  try {
    if (!skipBuild) ensureBuild();
    server = startNextServer({ port });
    await waitForServer(`${baseURL}/`);
    browser = await launchBrowser();

    for (const routePath of paths) {
      const page = await browser.newPage({ viewport: { width: 1366, height: 900 } });
      const readBytes = trackPageBytes(page);
      const metrics = await collectRouteVitals(page, baseURL, routePath);
      const bytes = await readBytes();
      const checks = {
        lcp: metrics.lcp <= budget.lcpMs,
        cls: metrics.cls <= budget.cls,
        inp: metrics.inp <= budget.inpMs,
      };
      for (const [type, limit] of Object.entries(budget.kb)) {
        checks[`${type}KB`] = bytes.kb[type] <= limit;
      }
      const pass = Object.values(checks).every(Boolean);
      if (!pass) {
        const over = Object.entries(budget.kb)
          .filter(([type, limit]) => bytes.kb[type] > limit)
          .map(([type, limit]) => `${type} ${bytes.kb[type]}KB > ${limit}KB`);
        if (over.length) console.error(`[perf] ${routePath}: ${over.join(", ")}; largest: ${JSON.stringify(bytes.largest)}`);
      }
      if (!pass) {
        report.summary.failingPages += 1;
        await page.screenshot({
          path: path.join(outDir, `fail-${routePath === "/" ? "home" : routePath.slice(1)}.png`),
          fullPage: true,
        });
      }
      report.summary.maxLcp = Math.max(report.summary.maxLcp, metrics.lcp);
      report.summary.maxCls = Math.max(report.summary.maxCls, metrics.cls);
      report.summary.maxInp = Math.max(report.summary.maxInp, metrics.inp);
      report.pages.push({
        path: routePath,
        metrics,
        bytes,
        checks,
        pass,
      });
      console.log(`[perf] ${routePath}: ${JSON.stringify(bytes.kb)} (KB, Brotli or encoded transfer)`);
      await page.close();
    }

    await writeFile(path.join(outDir, "report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");
    await writeFile(path.join(OUT_ROOT, "latest.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");

    console.log(`Wrote ${path.relative(process.cwd(), outDir)}/report.json`);
    console.log(`Wrote ${path.relative(process.cwd(), OUT_ROOT)}/latest.json`);
    console.log(
      `[perf] max: LCP=${report.summary.maxLcp}ms CLS=${report.summary.maxCls} INP=${report.summary.maxInp}ms`,
    );

    if (strict && report.summary.failingPages > 0) {
      throw new Error(`Performance budget failed on ${report.summary.failingPages} page(s).`);
    }
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
    if (server) await server.stop();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error(err?.stack || String(err));
    process.exit(1);
  });
}
