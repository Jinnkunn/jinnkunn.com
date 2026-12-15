#!/usr/bin/env node

import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

import {
  ensureNextBuild,
  findAvailablePort,
  sleep,
  startNextServer,
  waitForHttp,
} from "../_lib/local-next.mjs";
import { launchBrowser, readDocumentParagraphGaps } from "../_lib/playwright.mjs";
import { loadProjectEnv } from "../_lib/load-project-env.mjs";
import { createNextAuthSessionCookie } from "../_lib/site-admin-auth-cookie.mjs";

const ROOT = process.cwd();
const DEFAULT_PRODUCTION_ORIGIN = "https://jinkunchen.com";
const DEFAULT_STAGING_ORIGIN = "https://staging.jinkunchen.com";
const CLASSIC_DEFAULT_TEXT_COLOR = "rgb(55, 53, 47)";
const MONOCHROME_DEFAULT_TEXT_COLOR = "rgb(47, 47, 47)";
const MONOCHROME_NOTION_GRAY_TEXT_COLOR = "rgba(47, 47, 47, 0.74)";
// Darkened from Notion's published #787774 (rgb 120/119/116, 4.48:1
// vs white) to #6F6E6B (rgb 111/110/107, 5.10:1) so gray prose clears
// WCAG AA. See app/design-system.css and the corresponding fix(a11y)
// commit. Update production tooling alongside the design token.
const CLASSIC_NOTION_GRAY_TEXT_COLOR = "rgb(111, 110, 107)";
const CLASSIC_LINK_OPACITY = "0.7";

const ROUTES = [
  {
    path: "/",
    pageClass: "page__index",
    titleIncludes: JSON.parse(fs.readFileSync(path.join(ROOT, "content/home.json"), "utf8")).title,
    kind: "home",
    readableColor: CLASSIC_DEFAULT_TEXT_COLOR,
    grayTextColor: CLASSIC_NOTION_GRAY_TEXT_COLOR,
    required: [
      [".home-layout--variant-classicIntro", 1],
      [".page__index .mdx-post__body", 1],
    ],
  },
  {
    path: "/news",
    pageClass: "page__mdx-page",
    titleIncludes: "News",
    readableColor: CLASSIC_DEFAULT_TEXT_COLOR,
    required: [
      [".super-navbar__breadcrumbs .notion-breadcrumb__item", 2],
      [".notion-heading", 1],
      [".news-entry__body", 1],
    ],
    forbidden: [".news-timeline", ".news-card", ".news-list__toolbar"],
  },
  {
    path: "/publications",
    pageClass: "page__mdx-page",
    titleIncludes: "Publications",
    readableColor: CLASSIC_DEFAULT_TEXT_COLOR,
    grayTextColor: CLASSIC_NOTION_GRAY_TEXT_COLOR,
    required: [
      [".super-navbar__breadcrumbs .notion-breadcrumb__item", 2],
      [".notion-toggle.publication-toggle", 1],
      [".highlighted-color", 1],
    ],
    forbidden: [".pub-list", ".pub-card", ".pub-list__toolbar", ".pub-filter"],
  },
  {
    path: "/works",
    pageClass: "page__mdx-page",
    titleIncludes: "Works",
    readableColor: CLASSIC_DEFAULT_TEXT_COLOR,
    required: [
      [".super-navbar__breadcrumbs .notion-breadcrumb__item", 2],
      [".notion-toggle.works-toggle", 1],
      [".notion-heading", 1],
    ],
    forbidden: [".works-list", ".work-card", ".works-item__body"],
  },
  {
    path: "/teaching",
    pageClass: "page__mdx-page",
    titleIncludes: "Teaching",
    readableColor: CLASSIC_DEFAULT_TEXT_COLOR,
    required: [
      [".super-navbar__breadcrumbs .notion-breadcrumb__item", 2],
      [".notion-bulleted-list .notion-list-item", 1],
    ],
    forbidden: [".teaching-card", ".teaching-table", ".teaching-list__toolbar"],
  },
  {
    path: "/blog",
    pageClass: "page__blog",
    titleIncludes: "Blog",
    required: [
      [".super-navbar__breadcrumbs .notion-breadcrumb__item", 2],
      [".notion-collection.inline", 1],
      [".notion-collection-list__item", 1],
    ],
    forbidden: [".blog-index__toolbar", ".blog-row", ".blog-card"],
  },
  {
    path: "/bio",
    pageClass: "page__mdx-page",
    titleIncludes: "BIO",
    readableColor: CLASSIC_DEFAULT_TEXT_COLOR,
    compareReadableStyle: false,
    required: [
      [".super-navbar__breadcrumbs .notion-breadcrumb__item", 2],
      [".mdx-post__body", 1],
      [".bio-intro", 1],
      [".bio-focus-grid", 1],
      [".bio-timeline", 1],
      [".bio-experience", 1],
      [".bio-intro__links a", 3],
    ],
  },
  {
    path: "/connect",
    pageClass: "page__mdx-page",
    titleIncludes: "Connect",
    readableColor: CLASSIC_DEFAULT_TEXT_COLOR,
    required: [
      [".super-navbar__breadcrumbs .notion-breadcrumb__item", 2],
      [".mdx-post__body", 1],
    ],
  },
  {
    path: "/chen",
    pageClass: "page__mdx-page",
    titleIncludes: "Yimen Chen",
    readableColor: CLASSIC_DEFAULT_TEXT_COLOR,
    required: [
      [".super-navbar__breadcrumbs .notion-breadcrumb__item", 2],
      [".mdx-post__body", 1],
    ],
  },
  {
    path: "/notice",
    expectedStatus: 404,
    titleIncludes: "",
    required: [],
  },
];

const DESKTOP = { width: 2048, height: 1220, name: "desktop" };
const MOBILE = { width: 390, height: 844, name: "mobile" };

const LINK_STYLE_PROBES = [
  {
    route: "/blog",
    name: "Blog RSS icon link",
    selector: 'span[data-link-style="icon"] > a[href="/rss.xml"].notion-link.link',
    icon: true,
  },
  {
    route: "/",
    name: "Home regular link",
    selector: 'a[href="https://exorcat.com/"].notion-link.link',
    icon: false,
  },
  {
    route: "/",
    name: "Home Dalhousie icon link",
    selector: 'span[data-link-style="icon"] > a[href="https://www.dal.ca/"].notion-link.link',
    icon: true,
  },
  {
    route: "/",
    name: "Home blog icon link",
    selector: 'span[data-link-style="icon"] > a[href="/blog"].notion-link.link',
    icon: true,
  },
  {
    route: "/news",
    name: "News inline link",
    selector: 'a[href="https://icml.cc/Conferences/2026"].notion-link.link',
    icon: false,
  },
  {
    route: "/publications",
    name: "Publications profile icon link",
    selector: 'span[data-link-style="icon"] > a[href*="scholar.google"].notion-link.link',
    icon: true,
  },
  {
    route: "/works",
    name: "Works internal link",
    selector: 'a[href="/teaching"].notion-link.link',
    icon: false,
  },
  {
    route: "/teaching",
    name: "Teaching archive link",
    selector: 'a[href="/teaching/archive"].notion-link.link',
    icon: false,
  },
  {
    route: "/connect",
    name: "Connect profile link",
    selector: 'a[href="https://www.linkedin.com/in/jinnkunn/"].notion-link.link',
    icon: false,
  },
];

function parseArgs(argv = process.argv.slice(2)) {
  return {
    skipBuild: argv.includes("--skip-build"),
    candidateAuth:
      argv.includes("--candidate-auth") ||
      ["1", "true", "yes", "on"].includes(
        String(process.env.PRODUCTION_STYLE_CANDIDATE_AUTH || "").toLowerCase(),
      ),
    candidateOrigin:
      argv
        .find((arg) => arg.startsWith("--candidate-origin="))
        ?.slice("--candidate-origin=".length) ||
      process.env.PRODUCTION_STYLE_CANDIDATE_ORIGIN ||
      "",
    productionOrigin:
      argv
        .find((arg) => arg.startsWith("--production-origin="))
        ?.slice("--production-origin=".length) ||
      process.env.PRODUCTION_STYLE_ORIGIN ||
      DEFAULT_PRODUCTION_ORIGIN,
    port: argv.find((arg) => arg.startsWith("--port="))?.slice("--port=".length),
  };
}

function normalizeOrigin(origin) {
  return String(origin || "").trim().replace(/\/+$/, "");
}

async function createCandidateAuthCookies(candidateOrigin) {
  loadProjectEnv({ cwd: ROOT, override: true, files: [".env"] });
  const secret = String(process.env.NEXTAUTH_SECRET || process.env.AUTH_SECRET || "").trim();
  assert(secret, "NEXTAUTH_SECRET or AUTH_SECRET is required for candidate auth");
  const auth = await createNextAuthSessionCookie({
    secret,
    maxAge: 5 * 60,
    subjectPrefix: "production-style",
  });
  assert(auth.ok, auth.reason);
  const token = auth.cookie.match(/__Secure-next-auth\.session-token=([^;]+)/)?.[1] || "";
  const secure = normalizeOrigin(candidateOrigin).startsWith("https://");
  return ["__Secure-next-auth.session-token", "next-auth.session-token"].map((name) => ({
    name,
    value: token,
    url: candidateOrigin,
    httpOnly: true,
    sameSite: "Lax",
    secure,
  }));
}

function assert(condition, message, details = {}) {
  if (condition) return;
  const suffix = Object.keys(details).length
    ? `\n${JSON.stringify(details, null, 2)}`
    : "";
  throw new Error(`${message}${suffix}`);
}

function assertClose(actual, expected, tolerance, message, details = {}) {
  assert(
    Number.isFinite(actual) &&
      Number.isFinite(expected) &&
      Math.abs(actual - expected) <= tolerance,
    message,
    { actual, expected, tolerance, ...details },
  );
}

function normalizeStyleValue(value) {
  return String(value || "").trim();
}

function comparableLineHeight(value) {
  const normalized = normalizeStyleValue(value);
  if (normalized === "normal") return normalized;
  const numeric = Number.parseFloat(normalized);
  return Number.isFinite(numeric) ? String(Math.round(numeric)) : normalized;
}

function compareTextStyle(local, production, label, options = {}) {
  if (!local || !production) return;
  assert(
    normalizeStyleValue(local.fontSize) === normalizeStyleValue(production.fontSize),
    `${label} font size drifted from production`,
    { local, production },
  );
  assert(
    comparableLineHeight(local.lineHeight) === comparableLineHeight(production.lineHeight),
    `${label} line height drifted from production`,
    { local, production },
  );
  const expectedColor = options.expectedColor || production.color;
  assert(
    normalizeStyleValue(local.color) === normalizeStyleValue(expectedColor),
    options.expectedColor
      ? `${label} text color drifted from the classic text-color contract`
      : `${label} text color drifted from production`,
    { local, production, expectedColor },
  );
}

function compareLinkStyle(local, production, label, options = {}) {
  if (!local || !production) return;
  if (options.expectedColor !== false) {
    const expectedColor = options.expectedColor || production.color;
    assert(
      normalizeStyleValue(local.color) === normalizeStyleValue(expectedColor),
      options.expectedColor
        ? `${label} link color drifted from the classic link contract`
        : `${label} link color drifted from production`,
      { local, production, expectedColor },
    );
  }
  const expectedOpacity = options.expectedOpacity || production.opacity;
  if (expectedOpacity) {
    assert(
      normalizeStyleValue(local.opacity) === normalizeStyleValue(expectedOpacity),
      options.expectedOpacity
        ? `${label} link opacity drifted from the Blog RSS baseline`
        : `${label} link opacity drifted from production`,
      { local, production, expectedOpacity },
    );
  }
  assert(
    String(local.textDecorationLine || "").includes("underline"),
    `${label} link underline drifted from the Notion link contract`,
    { local, production },
  );
  assert(
    normalizeStyleValue(local.backgroundColor) ===
      normalizeStyleValue(production.backgroundColor),
    `${label} link highlight background drifted from production`,
    { local, production },
  );
}

function assertRange(actual, min, max, message, details = {}) {
  assert(
    Number.isFinite(actual) && actual >= min && actual <= max,
    message,
    { actual, min, max, ...details },
  );
}

async function gotoWithRetry(page, url) {
  let lastError = null;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await page.goto(url, {
        waitUntil: "domcontentloaded",
        timeout: 30_000,
      });
      await page.waitForTimeout(500);
      return response;
    } catch (error) {
      lastError = error;
      await sleep(500 * attempt);
    }
  }
  throw lastError;
}

async function readSnapshot(page, route, origin, viewportName) {
  const url = `${normalizeOrigin(origin)}${route.path}?theme=light`;
  const response = await gotoWithRetry(page, url);
  const status = response?.status() ?? 0;

  const data = await page.evaluate(
    ({ required, forbidden, linkStyleProbes, pageClass }) => {
      const rectOf = (selector) => {
        const node = document.querySelector(selector);
        if (!node) return null;
        const rect = node.getBoundingClientRect();
        return {
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
        };
      };
      const styleFromNode = (node) => {
        const style = window.getComputedStyle(node);
        const before = window.getComputedStyle(node, "::before");
        const rect = node.getBoundingClientRect();
        return {
          color: style.color,
          opacity: style.opacity,
          backgroundColor: style.backgroundColor,
          backgroundImage: style.backgroundImage,
          backgroundSize: style.backgroundSize,
          display: style.display,
          fontSize: style.fontSize,
          height: rect.height,
          lineHeight: style.lineHeight,
          marginBottom: style.marginBottom,
          marginTop: style.marginTop,
          paddingTop: style.paddingTop,
          paddingBottom: style.paddingBottom,
          textDecorationLine: style.textDecorationLine,
          width: rect.width,
          before: {
            content: before.content,
            display: before.display,
            backgroundImage: before.backgroundImage,
          },
        };
      };
      const styleOf = (selector) => {
        const node = document.querySelector(selector);
        return node ? styleFromNode(node) : null;
      };
      const visibleTextBlockStyleOf = (selector) => {
        const node = [...document.querySelectorAll(selector)].find((candidate) => {
          const rect = candidate.getBoundingClientRect();
          const style = window.getComputedStyle(candidate);
          return (
            style.display !== "none" &&
            rect.height > 0 &&
            rect.width > 0 &&
            (candidate.textContent || "").trim().length > 0
          );
        });
        return node ? styleFromNode(node) : null;
      };
      const countOf = (selector) => document.querySelectorAll(selector).length;
      const firstReadable = [
        ".notion-root .mdx-post__body p",
        ".notion-root p",
        ".notion-root li",
        ".notion-root blockquote",
        ".notion-root .mdx-post__body",
      ].reduce((found, selector) => {
        if (found) return found;
        return (
          [...document.querySelectorAll(selector)].find((node) =>
            node.textContent?.trim(),
          ) || null
        );
      }, null);
      const firstLink = document.querySelector(
        [
          ".notion-root .home-section__body a.notion-link.link",
          ".notion-root .mdx-post__body a.notion-link.link",
          ".notion-root .notion-text__content a.notion-link.link",
        ].join(", "),
      );
      const firstGrayText = document.querySelector(
        [
          ".notion-root span[data-color='gray']",
          ".notion-root .highlighted-color.color-gray",
        ].join(", "),
      );

      return {
        pathname: window.location.pathname,
        clientWidth: document.documentElement.clientWidth,
        scrollWidth: document.documentElement.scrollWidth,
        mainIds: countOf("#main-content"),
        mainClassName: document.querySelector("#main-content")?.className || "",
        hasPageClass: pageClass
          ? Boolean(document.querySelector(`#main-content.${pageClass}`))
          : false,
        monochromeMode: Boolean(
          document.querySelector('.super-root[data-monochrome-mode="true"]'),
        ),
        hasHomeAnnouncement: Boolean(document.querySelector(".site-announcement--expanded")),
        title:
          document.querySelector(".notion-header__title")?.textContent?.trim() || "",
        root: pageClass ? rectOf(`.${pageClass} .notion-root.max-width`) : null,
        header: pageClass
          ? rectOf(`.${pageClass} .notion-header__content.max-width`)
          : null,
        cover: pageClass ? rectOf(`.${pageClass} .notion-header__cover`) : null,
        firstReadableStyle: firstReadable
          ? {
              color: getComputedStyle(firstReadable).color,
              fontSize: getComputedStyle(firstReadable).fontSize,
              lineHeight: getComputedStyle(firstReadable).lineHeight,
            }
          : null,
        firstLinkStyle: firstLink
          ? {
              color: getComputedStyle(firstLink).color,
              opacity: getComputedStyle(firstLink).opacity,
              backgroundColor: getComputedStyle(firstLink).backgroundColor,
              textDecorationLine: getComputedStyle(firstLink).textDecorationLine,
            }
          : null,
        grayTextCount: document.querySelectorAll(
          ".notion-root span[data-color='gray'], .notion-root .highlighted-color.color-gray",
        ).length,
        linkProbes: linkStyleProbes.map((probe) => ({
          ...probe,
          style: styleOf(probe.selector),
        })),
        blockProbes: [
          {
            name: "Text block",
            selector:
              ".notion-root .notion-text__content, .notion-root .mdx-post__body > p",
          },
          {
            name: "Bulleted list item",
            selector: ".notion-root .notion-bulleted-list .notion-list-item",
          },
          {
            name: "Quote block",
            selector: ".notion-root blockquote, .notion-root .notion-quote",
          },
          {
            name: "Toggle block",
            selector: ".notion-root .notion-toggle",
          },
          {
            name: "Publications toggle",
            selector: ".notion-root .publication-toggle",
          },
          {
            name: "Works toggle",
            selector: ".notion-root .works-toggle",
          },
        ].map((probe) => ({
          ...probe,
          style: visibleTextBlockStyleOf(probe.selector),
        })),
        firstGrayTextStyle: firstGrayText
          ? {
              color: getComputedStyle(firstGrayText).color,
              fontSize: getComputedStyle(firstGrayText).fontSize,
              lineHeight: getComputedStyle(firstGrayText).lineHeight,
            }
          : null,
        home: {
          intro: rectOf(".home-layout--variant-classicIntro"),
          introImage: rectOf(
            [
              ".home-layout--variant-classicIntro .home-layout__block--image",
              ".home-layout--variant-classicIntro .home-layout__column:first-child img",
            ].join(", "),
          ),
          introText: rectOf(
            [
              ".home-layout--variant-classicIntro .home-layout__block--markdown",
              ".home-layout--variant-classicIntro .home-layout__column:nth-child(2)",
            ].join(", "),
          ),
          introParagraphStyle: styleOf(
            [
              ".home-layout--variant-classicIntro .home-section__body p",
              ".home-layout--variant-classicIntro .home-layout__column:nth-child(2) p",
            ].join(", "),
          ),
          bodyParagraphStyle: styleOf(
            [
              ".home-rich-text--variant-classicBody .home-section__body > p",
              ".page__index .mdx-post__body > p",
            ].join(", "),
          ),
        },
        counts: Object.fromEntries(required.map(([selector]) => [selector, countOf(selector)])),
        forbiddenCounts: Object.fromEntries(
          forbidden.map((selector) => [selector, countOf(selector)]),
        ),
      };
    },
    {
      pageClass: route.pageClass || "",
      required: route.required || [],
      forbidden: route.forbidden || [],
      linkStyleProbes: LINK_STYLE_PROBES.filter((probe) => probe.route === route.path),
    },
  );

  if (route.kind === "home") data.home.paragraphGaps = await readDocumentParagraphGaps(page);
  return { url, status, viewportName, ...data };
}

function compareRoute(route, local, production, viewportName) {
  const expectedStatus = route.expectedStatus ?? production.status;
  assert(
    local.status === expectedStatus,
    `${route.path} returned wrong local status on ${viewportName}`,
    { localStatus: local.status, expectedStatus, productionStatus: production.status },
  );
  if (expectedStatus === 404) return;

  assert(local.mainIds === 1, `${route.path} lost its single main-content root`, {
    mainIds: local.mainIds,
  });
  assert(local.hasPageClass, `${route.path} lost its page class`, {
    expected: route.pageClass,
    mainClassName: local.mainClassName,
  });
  assert(
    local.title.includes(route.titleIncludes),
    `${route.path} title drifted`,
    { title: local.title, expected: route.titleIncludes },
  );

  if (viewportName === "desktop") {
    if (production.root && production.header && production.cover) {
      assertClose(
        local.root?.width ?? 0,
        production.root?.width ?? 0,
        4,
        `${route.path} root width drifted from production`,
      );
      assertClose(
        local.header?.width ?? 0,
        production.header?.width ?? 0,
        4,
        `${route.path} header width drifted from production`,
      );
      if (local.hasHomeAnnouncement) {
        assertRange(
          local.cover?.height ?? 0,
          27,
          29,
          `${route.path} announcement cover spacer height drifted`,
        );
      } else {
        assertClose(
          local.cover?.height ?? 0,
          production.cover?.height ?? 0,
          4,
          `${route.path} cover spacer height drifted from production`,
        );
      }
    } else {
      assertRange(
        local.root?.width ?? 0,
        899,
        901,
        `${route.path} root width drifted from the production visual contract`,
      );
      assertRange(
        local.header?.width ?? 0,
        899,
        901,
        `${route.path} header width drifted from the production visual contract`,
      );
      assertRange(
        local.cover?.height ?? 0,
        local.hasHomeAnnouncement ? 27 : 139,
        local.hasHomeAnnouncement ? 29 : 141,
        `${route.path} cover spacer height drifted from the production visual contract`,
      );
    }
  }

  assert(
    local.scrollWidth <= local.clientWidth + 1,
    `${route.path} overflows horizontally on ${viewportName}`,
    {
      scrollWidth: local.scrollWidth,
      clientWidth: local.clientWidth,
    },
  );

  if (!route.grayTextColor && route.compareReadableStyle !== false) {
    compareTextStyle(local.firstReadableStyle, production.firstReadableStyle, route.path, {
      expectedColor: local.monochromeMode
        ? MONOCHROME_DEFAULT_TEXT_COLOR
        : route.readableColor,
    });
  }
  if (route.grayTextColor) {
    const expectedGrayTextColor = local.monochromeMode
      ? MONOCHROME_NOTION_GRAY_TEXT_COLOR
      : route.grayTextColor;
    assert(
      local.grayTextCount > 0,
      `${route.path} lost explicit Notion gray text marks`,
      { grayTextCount: local.grayTextCount },
    );
    assert(
      normalizeStyleValue(local.firstGrayTextStyle?.color) ===
        normalizeStyleValue(expectedGrayTextColor),
      `${route.path} gray text color drifted from the Notion gray mark contract`,
      { firstGrayTextStyle: local.firstGrayTextStyle, expectedColor: expectedGrayTextColor },
    );
  }
  if (local.firstLinkStyle) {
    compareLinkStyle(
      local.firstLinkStyle,
      production.firstLinkStyle || local.firstLinkStyle,
      route.path,
      {
        expectedColor: route.linkColor || false,
        expectedOpacity: route.linkOpacity || CLASSIC_LINK_OPACITY,
      },
    );
  }

  const localLinkProbes = local.linkProbes || [];
  for (const localProbe of localLinkProbes) {
    const productionProbe = (production.linkProbes || []).find(
      (probe) => probe.name === localProbe.name,
    );
    assert(localProbe.style, `${route.path} lost link probe: ${localProbe.name}`, {
      probe: localProbe,
      knownProbes: LINK_STYLE_PROBES,
    });
    compareLinkStyle(
      localProbe.style,
      productionProbe?.style || localProbe.style,
      `${route.path} ${localProbe.name}`,
      { expectedColor: false, expectedOpacity: CLASSIC_LINK_OPACITY },
    );
    assert(
      String(localProbe.style.backgroundImage || "").includes("linear-gradient"),
      `${route.path} ${localProbe.name} lost the Notion ink-rise gradient`,
      localProbe.style,
    );
    if (localProbe.icon) {
      assert(
        localProbe.style.before?.content === '""' &&
          localProbe.style.before?.display !== "none" &&
          localProbe.style.before?.backgroundImage !== "none",
        `${route.path} ${localProbe.name} lost its icon slot`,
        localProbe.style.before || {},
      );
    }
  }

  for (const localProbe of local.blockProbes || []) {
    if (!localProbe.style) continue;
    assert(
      localProbe.style.display !== "none" &&
        (localProbe.style.height ?? 0) > 0 &&
        (localProbe.style.width ?? 0) > 0,
      `${route.path} ${localProbe.name} block disappeared`,
      localProbe.style,
    );
    assertRange(
      Number.parseFloat(localProbe.style.fontSize || "0"),
      13,
      22,
      `${route.path} ${localProbe.name} font size left the Notion block contract`,
      localProbe.style,
    );
    assertRange(
      Number.parseFloat(localProbe.style.marginBottom || "0"),
      0,
      40,
      `${route.path} ${localProbe.name} margin rhythm left the Notion block contract`,
      localProbe.style,
    );
  }

  for (const [selector, min] of route.required || []) {
    const localCount = local.counts[selector] || 0;
    const productionCount = production.counts[selector] || 0;
    const expectedCount = Math.max(min, Math.min(productionCount, min));
    assert(
      localCount >= expectedCount,
      `${route.path} lost production Notion structure: ${selector}`,
      { selector, localCount, productionCount, expectedCount },
    );
  }

  for (const selector of route.forbidden || []) {
    const count = local.forbiddenCounts[selector] || 0;
    assert(count === 0, `${route.path} reintroduced non-production UI selector`, {
      selector,
      count,
    });
  }

  if (route.kind === "home") {
    const gaps = local.home.paragraphGaps;
    assert(
      gaps.length > 0 && gaps.every((gap) => gap === 12),
      "Homepage body paragraphs should use the standard 12px gap",
      { viewportName, gaps },
    );
  }

  if (route.kind === "home" && viewportName === "desktop") {
    if (production.home.intro && production.home.introImage && production.home.introText) {
      assertClose(
        local.home.intro?.width ?? 0,
        production.home.intro?.width ?? 0,
        6,
        "Homepage intro width drifted from production",
      );
      assertClose(
        local.home.introImage?.width ?? 0,
        production.home.introImage?.width ?? 0,
        4,
        "Homepage image column width drifted from production",
      );
      assertClose(
        local.home.introText?.width ?? 0,
        production.home.introText?.width ?? 0,
        8,
        "Homepage text column width drifted from production",
      );
    } else {
      assertRange(
        local.home.intro?.width ?? 0,
        700,
        716,
        "Homepage intro width drifted from the production visual contract",
      );
      assertRange(
        local.home.introImage?.width ?? 0,
        218,
        222,
        "Homepage image column width drifted from the production visual contract",
      );
      assertRange(
        local.home.introText?.width ?? 0,
        430,
        452,
        "Homepage text column width drifted from the production visual contract",
      );
    }
    compareTextStyle(
      local.home.introParagraphStyle,
      production.home.introParagraphStyle || production.firstReadableStyle,
      "Homepage intro paragraph",
      {
        expectedColor: local.monochromeMode
          ? MONOCHROME_DEFAULT_TEXT_COLOR
          : route.readableColor,
      },
    );
    compareTextStyle(
      local.home.bodyParagraphStyle,
      production.home.bodyParagraphStyle || production.firstReadableStyle,
      "Homepage body paragraph",
      {
        expectedColor: local.monochromeMode
          ? MONOCHROME_DEFAULT_TEXT_COLOR
          : route.readableColor,
      },
    );
  }
}

function observedResources(page, origin) {
  const tracked = new Set(["document", "stylesheet", "script"]);
  let responses = [];
  let failures = [];
  page.on("response", (response) => {
    const url = new URL(response.url());
    const type = response.request().resourceType();
    if (url.origin !== origin || !tracked.has(type) || responses.length >= 100) return;
    const headers = response.headers();
    responses.push({ path: url.pathname, status: response.status(), type, etag: headers.etag,
      staticShell: headers["x-static-shell"], staticOverlay: headers["x-static-overlay"], assetPath: headers["x-static-shell-path"],
      publication: headers["x-publication-snapshot"] });
  });
  page.on("requestfailed", (request) => {
    const url = new URL(request.url());
    if (url.origin === origin && tracked.has(request.resourceType()) && failures.length < 50) {
      failures.push({ path: url.pathname, type: request.resourceType() });
    }
  });
  return { reset: () => { responses = []; failures = []; }, read: () => ({ responses, failures }) };
}

async function saveVisualFailure({ route, viewportName, error, pairs }) {
  const root = path.join(ROOT, "output", "playwright", "production-style-regression");
  fs.mkdirSync(root, { recursive: true });
  const reportDir = fs.mkdtempSync(path.join(root, `${viewportName}-${route.replace(/[^a-z0-9-]/gi, "-")}-`));
  const evidence = await Promise.all(pairs.map(async ({ label, page, origin, resources }) => {
    const result = { label, origin, ...resources.read(), screenshot: false };
    // Never persist a redirected sign-in page or any authentication data.
    const pageUrl = new URL(page.url());
    if (pageUrl.origin === origin && pageUrl.pathname === route) {
      await page.screenshot({ path: path.join(reportDir, `${label}.png`), timeout: 5000, animations: "disabled" })
        .then(() => { result.screenshot = true; }, () => {});
    }
    return result;
  }));
  const release = String(process.env.SITE_ADMIN_VISUAL_RELEASE || "");
  fs.writeFileSync(path.join(reportDir, "evidence.json"), JSON.stringify({ route, viewport: viewportName,
    release: /^[a-f0-9:-]+$/i.test(release) ? release : null,
    reason: String(error?.message || error).split("\n")[0].slice(0, 500), evidence }, null, 2) + "\n");
  console.error(`[production-style-regression] failure evidence: ${reportDir}`);
}

async function compareViewport({
  browser,
  viewport,
  localOrigin,
  productionOrigin,
  candidateAuthCookies = [],
}) {
  const productionContext = await browser.newContext({
    viewport,
    colorScheme: "light",
    userAgent: "jinnkunn.com production-style-regression",
  });
  const localContext = await browser.newContext({
    viewport,
    colorScheme: "light",
    userAgent: "jinnkunn.com production-style-regression",
  });
  if (candidateAuthCookies.length > 0) {
    await localContext.addCookies(candidateAuthCookies);
  }

  try {
    const productionPage = await productionContext.newPage();
    const localPage = await localContext.newPage();
    const pairs = [
      { label: "production", page: productionPage, origin: productionOrigin, resources: observedResources(productionPage, productionOrigin) },
      { label: "candidate", page: localPage, origin: localOrigin, resources: observedResources(localPage, localOrigin) },
    ];
    for (const route of ROUTES) {
      for (const pair of pairs) pair.resources.reset();
      try {
        const [production, local] = await Promise.allSettled([
          readSnapshot(productionPage, route, productionOrigin, viewport.name),
          readSnapshot(localPage, route, localOrigin, viewport.name),
        ]);
        if (production.status === "rejected") throw production.reason;
        if (local.status === "rejected") throw local.reason;
        compareRoute(route, local.value, production.value, viewport.name);
      } catch (error) {
        await saveVisualFailure({ route: route.path, viewportName: viewport.name, error, pairs }).catch((failure) => {
          console.error(`[production-style-regression] could not save failure evidence: ${failure.message}`);
        });
        throw error;
      }
    }
  } finally {
    await productionContext.close();
    await localContext.close();
  }
}

export async function main(options = parseArgs()) {
  const candidateOrigin = normalizeOrigin(
    options.candidateOrigin ||
      (options.candidateAuth ? DEFAULT_STAGING_ORIGIN : ""),
  );
  let localOrigin = candidateOrigin;
  const productionOrigin = normalizeOrigin(options.productionOrigin);
  let server = null;
  let candidateAuthCookies = [];

  if (candidateOrigin) {
    if (options.candidateAuth) {
      candidateAuthCookies = await createCandidateAuthCookies(candidateOrigin);
    }
  } else {
    if (!options.skipBuild) ensureNextBuild(ROOT, { force: true });
    const port = await findAvailablePort(options.port || process.env.PRODUCTION_STYLE_PORT);
    localOrigin = `http://127.0.0.1:${port}`;
    server = startNextServer({ root: ROOT, port });
  }

  try {
    if (server) await waitForHttp(`${localOrigin}/`);
    const browser = await launchBrowser();
    try {
      await compareViewport({
        browser,
        viewport: DESKTOP,
        localOrigin,
        productionOrigin,
        candidateAuthCookies,
      });
      await compareViewport({
        browser,
        viewport: MOBILE,
        localOrigin,
        productionOrigin,
        candidateAuthCookies,
      });
    } finally {
      await browser.close();
    }
    console.log(
      `[production-style-regression] ${localOrigin} public pages match production contracts (${productionOrigin})`,
    );
  } catch (error) {
    if (server) console.error(server.getLogs?.() || "");
    throw error;
  } finally {
    if (server) {
      server.kill("SIGTERM");
      await sleep(150);
    }
  }
}

const isDirectRun = process.argv[1]
  ? fileURLToPath(import.meta.url) === path.resolve(process.argv[1])
  : false;

if (isDirectRun) {
  main().catch((error) => {
    console.error(error?.stack || String(error));
    process.exit(1);
  });
}
