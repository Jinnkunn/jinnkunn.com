import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

import { CLASSIC_LINK_ICON_CONTRACT } from "../_lib/classic-link-icons.mjs";
import {
  ensureNextBuild,
  findAvailablePort,
  sleep,
  startNextServer,
  waitForHttp,
} from "../_lib/local-next.mjs";
import { gotoWithFallback, launchBrowser, readDocumentParagraphGaps } from "../_lib/playwright.mjs";

const ROOT = process.cwd();
const ARTIFACT_DIR = path.join(ROOT, "output", "playwright", "classic-style-contract");
const BLOG_STABLE_POST =
  "/blog/context-order-and-reasoning-drift-measuring-order-sensitivity-from-token-probabilities";

const CLASSIC_ROUTES = [
  {
    path: "/",
    pageClass: "page__index",
    titleIncludes: JSON.parse(fs.readFileSync(path.join(ROOT, "content/home.json"), "utf8")).title,
    expectedLinks: 8,
    kind: "home",
  },
  {
    path: "/blog",
    pageClass: "page__blog",
    titleIncludes: "Blog",
    expectedLinks: 1,
  },
  {
    path: BLOG_STABLE_POST,
    pageClass: "page__blog-post",
    titleIncludes: "Context Order",
    expectedLinks: 0,
    breadcrumbs: true,
  },
  {
    path: "/news",
    pageClass: "page__mdx-page",
    titleIncludes: "News",
    expectedLinks: 0,
  },
  {
    path: "/publications",
    pageClass: "page__mdx-page",
    titleIncludes: "Publications",
    expectedLinks: 3,
  },
  {
    path: "/teaching",
    pageClass: "page__mdx-page",
    titleIncludes: "Teaching",
    expectedLinks: 1,
  },
  {
    path: "/works",
    pageClass: "page__mdx-page",
    titleIncludes: "Works",
    expectedLinks: 1,
  },
  {
    path: "/bio",
    pageClass: "page__mdx-page",
    titleIncludes: "BIO",
    expectedLinks: 0,
  },
  {
    path: "/connect",
    pageClass: "page__mdx-page",
    titleIncludes: "Connect",
    expectedLinks: 0,
  },
  {
    path: "/chen",
    pageClass: "page__mdx-page",
    titleIncludes: "Yimen Chen",
    expectedLinks: 0,
    breadcrumbs: true,
  },
];

const BLOG_RSS_LINK_BASELINE = {
  path: "/blog",
  name: "Blog RSS",
  selector: 'span[data-link-style="icon"] > a[href="/rss.xml"].notion-link.link',
  icon: true,
};

const CONTENT_LINK_STYLE_SAMPLES = [
  {
    path: "/",
    name: "Home regular link",
    selector: 'a[href="https://exorcat.com/"].notion-link.link',
    icon: false,
  },
  {
    path: "/",
    name: "Home Dalhousie icon link",
    selector: 'span[data-link-style="icon"] > a[href="https://www.dal.ca/"].notion-link.link',
    icon: true,
  },
  {
    path: "/",
    name: "Home blog icon link",
    selector: 'span[data-link-style="icon"] > a[href="/blog"].notion-link.link',
    icon: true,
  },
  {
    path: "/publications",
    name: "Publications icon link",
    selector: 'span[data-link-style="icon"] > a[href*="scholar.google"].notion-link.link',
    icon: true,
  },
  {
    path: "/teaching",
    name: "Teaching regular link",
    selector: 'a[href="/teaching/archive"].notion-link.link',
    icon: false,
  },
];

const NOTION_BLOCK_SPACING_PROBES = [
  {
    name: "Notion text",
    selector:
      ".notion-root .notion-text__content, .notion-root .mdx-post__body > p, .notion-root .bio-page > p:not(.bio-section__intro)",
  },
  {
    name: "Notion bulleted list item",
    selector: ".notion-root .notion-bulleted-list .notion-list-item",
  },
  {
    name: "Notion quote",
    selector: ".notion-root blockquote, .notion-root .notion-quote",
  },
  {
    name: "Notion toggle",
    selector: ".notion-root .notion-toggle",
  },
];

/** The rules that all pages but the home page share; docs/design-system.md explains them. */
const TITLE_GAP = 20;
const TEXT_COLUMN = 28;
const HEADING_SIZES = { H2: "24px", H3: "20px" };
const ENTRY_LISTS = {
  "/publications": { row: ".pub-entry", text: ".pub-title-text" },
  "/works": { row: ".works-toggle", text: "strong" },
  "/blog": { row: ".blog-index > li", text: ".blog-index-title" },
  "/teaching": { row: ".teaching-item", text: "strong" },
};

function assert(condition, message, details = {}) {
  if (condition) return;
  const payload = details && typeof details === "object" ? details : {};
  const suffix = Object.keys(payload).length ? `\n${JSON.stringify(payload, null, 2)}` : "";
  throw new Error(`${message}${suffix}`);
}

function assertBetween(value, min, max, message, details = {}) {
  assert(value >= min && value <= max, message, { value, min, max, ...details });
}

function artifactName(label) {
  return String(label || "artifact")
    .replace(/^\/+/, "")
    .replace(/[^a-z0-9._-]+/gi, "-")
    .replace(/^-+|-+$/g, "") || "root";
}

async function saveFailureArtifact(page, label) {
  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
  const base = path.join(ARTIFACT_DIR, artifactName(label));
  await page.screenshot({ path: `${base}.png`, fullPage: true }).catch(() => {});
  const html = await page.content().catch(() => "");
  if (html) fs.writeFileSync(`${base}.html`, html);
}

function parseArgs(argv = process.argv.slice(2)) {
  return {
    homeOnly: argv.includes("--home-only"),
    skipBuild: argv.includes("--skip-build"),
    port: argv.find((arg) => arg.startsWith("--port="))?.slice("--port=".length),
  };
}

function routeTargets({ homeOnly }) {
  return homeOnly ? CLASSIC_ROUTES.filter((route) => route.kind === "home") : CLASSIC_ROUTES;
}

async function readRouteContract(page, pageClass) {
  const contract = await page.evaluate((targetClass) => {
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
    const styleOf = (selector, pseudo = null) => {
      const node = document.querySelector(selector);
      if (!node) return null;
      const style = window.getComputedStyle(node, pseudo);
      return {
        color: style.color,
        content: style.content,
        display: style.display,
        fontSize: style.fontSize,
        height: style.height,
        lineHeight: style.lineHeight,
        marginBottom: style.marginBottom,
        textDecorationLine: style.textDecorationLine,
        width: style.width,
        backgroundImage: style.backgroundImage,
      };
    };
    const firstReadable = document.querySelector(
      ".notion-root p, .notion-root li, .notion-root blockquote, .notion-root .mdx-post__body",
    );
    const firstReadableStyle = firstReadable
      ? {
          fontSize: getComputedStyle(firstReadable).fontSize,
          lineHeight: getComputedStyle(firstReadable).lineHeight,
        }
      : null;
    const firstLink = document.querySelector(".notion-root a.notion-link.link");
    const firstLinkStyle = firstLink
      ? {
          href: firstLink.getAttribute("href"),
          color: getComputedStyle(firstLink).color,
          textDecorationLine: getComputedStyle(firstLink).textDecorationLine,
        }
      : null;

    return {
      pathname: window.location.pathname,
      viewportWidth: window.innerWidth,
      clientWidth: document.documentElement.clientWidth,
      scrollWidth: document.documentElement.scrollWidth,
      mainIds: document.querySelectorAll("#main-content").length,
      mainClassName: document.querySelector("#main-content")?.className || "",
      hasTargetPageClass: Boolean(document.querySelector(`#main-content.${targetClass}`)),
      hasHomeAnnouncement: Boolean(document.querySelector(".site-announcement--expanded")),
      titleText:
        document.querySelector(".notion-header__title")?.textContent?.trim() || "",
      root: rectOf(`.${targetClass} .notion-root.max-width`),
      headerContent: rectOf(`.${targetClass} .notion-header__content.max-width`),
      cover: rectOf(`.${targetClass} .notion-header__cover`),
      articleStyle: styleOf(`.${targetClass} .notion-root.max-width`),
      firstReadableStyle,
      firstLinkStyle,
      blockSpacing: [
        {
          name: "Notion text",
          selector:
            ".notion-root .notion-text__content, .notion-root .mdx-post__body > p, .notion-root .bio-page > p:not(.bio-section__intro)",
        },
        {
          name: "Notion bulleted list item",
          selector: ".notion-root .notion-bulleted-list .notion-list-item",
        },
        {
          name: "Notion quote",
          selector: ".notion-root blockquote, .notion-root .notion-quote",
        },
        {
          name: "Notion toggle",
          selector: ".notion-root .notion-toggle",
        },
      ].map((probe) => {
        const candidates = Array.from(document.querySelectorAll(probe.selector));
        const node = candidates.find((candidate) => {
          const rect = candidate.getBoundingClientRect();
          const style = getComputedStyle(candidate);
          return (
            style.display !== "none" &&
            rect.height > 0 &&
            rect.width > 0 &&
            (candidate.textContent || "").trim().length > 0
          );
        });
        if (!node) return { ...probe, exists: false, candidateCount: candidates.length };
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return {
          ...probe,
          exists: true,
          display: style.display,
          fontSize: style.fontSize,
          lineHeight: style.lineHeight,
          marginTop: style.marginTop,
          marginBottom: style.marginBottom,
          paddingTop: style.paddingTop,
          paddingBottom: style.paddingBottom,
          height: rect.height,
        };
      }),
      linkCount: document.querySelectorAll(".notion-root a.notion-link.link").length,
      breadcrumbCount: document.querySelectorAll(".super-navbar__breadcrumbs .notion-breadcrumb__item").length,
    };
  }, pageClass);
  return { ...contract, paragraphGaps: await readDocumentParagraphGaps(page) };
}

async function readLayout(page, list) {
  return await page.evaluate((entries) => {
    const root = document.querySelector(".notion-root");
    const visible = (element) => {
      const { width, height } = element.getBoundingClientRect();
      return width > 1 && height > 1 && !element.closest(".sr-only");
    };
    /** The first line of an element, with the space its line height adds above the letters. */
    const firstLine = (element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const { left, top, height } = range.getClientRects()[0];
      return { left, top: top - (Number.parseFloat(getComputedStyle(element).lineHeight) - height) / 2 };
    };
    const hasOwnText = (element) =>
      [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.data.trim());
    const everything = [...root.querySelectorAll("*")].filter(visible);
    const text = everything.find(hasOwnText);
    // A framed date counts from its frame. A picture may stand beside the first line.
    const starts = [text.closest(".mdx-post__meta")?.getBoundingClientRect().top ?? firstLine(text).top];
    const picture = everything.find((element) => element.matches("img"));
    if (picture) starts.push(picture.getBoundingClientRect().top);
    const column = root.getBoundingClientRect().left + Number.parseFloat(getComputedStyle(root).paddingLeft);
    return {
      titleGap: Math.min(...starts) - document.querySelector(".notion-header__title").getBoundingClientRect().bottom,
      headings: everything
        .filter((element) => element.matches("h2, h3") && !element.closest(".bio-page"))
        .map((element) => ({
          tag: element.tagName, text: element.textContent.trim(),
          fontSize: getComputedStyle(element).fontSize, fontWeight: getComputedStyle(element).fontWeight,
        })),
      entryStarts: entries
        ? [...root.querySelectorAll(entries.row)].map((row) => firstLine(row.querySelector(entries.text)).left - column)
        : [],
    };
  }, list ?? null);
}

function assertLayout(route, layout) {
  if (route.kind === "home") return;
  assertBetween(layout.titleGap, TITLE_GAP - 2, TITLE_GAP + 2,
    `${route.path} text does not start ${TITLE_GAP}px below the title`);
  for (const heading of layout.headings) {
    assert(heading.fontSize === HEADING_SIZES[heading.tag] && heading.fontWeight === "600",
      `${route.path} has a heading of its own size or weight`, heading);
  }
  assert(!ENTRY_LISTS[route.path] || layout.entryStarts.length > 0, `${route.path} lost its list`);
  for (const start of layout.entryStarts) {
    assertBetween(start, TEXT_COLUMN - 1, TEXT_COLUMN + 1,
      `${route.path} has an entry that does not start in the text column`);
  }
}

async function readHomeContract(page) {
  return await page.evaluate(() => {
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
    const styleOf = (selector) => {
      const node = document.querySelector(selector);
      if (!node) return null;
      const style = window.getComputedStyle(node);
      return {
        fontSize: style.fontSize,
        lineHeight: style.lineHeight,
      };
    };
    return {
      classicIntro: rectOf(".home-layout--variant-classicIntro"),
      introImage: rectOf(
        ".home-layout--variant-classicIntro .home-layout__column:first-child img",
      ),
      introText: rectOf(
        ".home-layout--variant-classicIntro .home-layout__column:nth-child(2)",
      ),
      introParagraph: styleOf(
        ".home-layout--variant-classicIntro .home-layout__column:nth-child(2) :is(p, span[data-color])",
      ),
      bodyParagraph: styleOf(
        ".page__index .mdx-post__body > :is(p, span[data-color])",
      ),
    };
  });
}

async function readMobileHomeContract(page) {
  return await page.evaluate(() => {
    const rectOf = (selector) => {
      const node = document.querySelector(selector);
      if (!node) return null;
      const rect = node.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    };
    return {
      image: rectOf(
        ".home-layout--variant-classicIntro .home-layout__column:first-child img",
      ),
      text: rectOf(
        ".home-layout--variant-classicIntro .home-layout__column:nth-child(2)",
      ),
    };
  });
}

function assertParagraphSpacing(route, contract) {
  if (route.kind === "home" || route.path === BLOG_STABLE_POST || route.path === "/chen") {
    const gaps = contract.paragraphGaps;
    assert(gaps.length > 0 && gaps.every((gap) => gap === 12),
      `${route.path} should separate consecutive paragraphs by 12px`, { gaps });
  }
}

function assertClassicRoute(route, contract) {
  assertParagraphSpacing(route, contract);
  assert(contract.mainIds === 1, `${route.path} must have exactly one main-content id`, {
    mainIds: contract.mainIds,
  });
  assert(contract.hasTargetPageClass, `${route.path} lost its page class`, {
    expected: route.pageClass,
    mainClassName: contract.mainClassName,
  });
  assert(
    contract.titleText.includes(route.titleIncludes),
    `${route.path} title drifted`,
    { titleText: contract.titleText, expected: route.titleIncludes },
  );
  assertBetween(
    contract.root?.width ?? 0,
    899,
    901,
    `${route.path} root width drifted on large screens`,
  );
  assertBetween(
    contract.headerContent?.width ?? 0,
    899,
    901,
    `${route.path} header width drifted on large screens`,
  );
  const coverHeightRange = contract.hasHomeAnnouncement ? [27, 29] : [139, 141];
  assertBetween(
    contract.cover?.height ?? 0,
    coverHeightRange[0],
    coverHeightRange[1],
    `${route.path} cover spacer height drifted`,
  );
  const expectedX = (contract.viewportWidth - (contract.root?.width ?? 0)) / 2;
  assertBetween(
    contract.root?.x ?? -1,
    expectedX - 1,
    expectedX + 1,
    `${route.path} root is no longer centered`,
  );
  assert(
    contract.firstReadableStyle?.fontSize === "16px",
    `${route.path} readable body font size drifted`,
    contract.firstReadableStyle ?? {},
  );
  const rawLineHeight = contract.firstReadableStyle?.lineHeight || "";
  const lineHeight = Number.parseFloat(rawLineHeight);
  assert(
    rawLineHeight === "normal" || (lineHeight >= 20 && lineHeight <= 28),
    `${route.path} readable body line height drifted`,
    contract.firstReadableStyle ?? {},
  );
  assert(
    contract.linkCount >= route.expectedLinks,
    `${route.path} has fewer styled Notion links than expected`,
    { linkCount: contract.linkCount, expectedLinks: route.expectedLinks },
  );
  if (contract.firstLinkStyle) {
    assert(
      contract.firstLinkStyle.color !== "rgb(0, 0, 238)",
      `${route.path} link color fell back to browser default blue`,
      contract.firstLinkStyle,
    );
    assert(
      String(contract.firstLinkStyle.textDecorationLine || "").includes("underline"),
      `${route.path} link underline style drifted`,
      contract.firstLinkStyle,
    );
  }
  if (route.breadcrumbs) {
    assert(
      contract.breadcrumbCount >= 2,
      `${route.path} breadcrumbs disappeared`,
      { breadcrumbCount: contract.breadcrumbCount },
    );
  }

  const presentProbes = (contract.blockSpacing || []).filter((probe) => probe.exists);
  assert(
    presentProbes.length > 0,
    `${route.path} has no readable Notion block spacing probes`,
    { probes: NOTION_BLOCK_SPACING_PROBES.map((probe) => probe.selector) },
  );
  for (const probe of presentProbes) {
    const fontSize = Number.parseFloat(probe.fontSize || "");
    const lineHeight = Number.parseFloat(probe.lineHeight || "");
    const marginBottom = Number.parseFloat(probe.marginBottom || "0");
    assert(
      probe.display !== "none" && (probe.height ?? 0) > 0,
      `${route.path} ${probe.name} block disappeared`,
      probe,
    );
    assertBetween(
      fontSize,
      13,
      22,
      `${route.path} ${probe.name} font size left the Notion block contract`,
      probe,
    );
    if (Number.isFinite(lineHeight)) {
      assertBetween(
        lineHeight,
        18,
        34,
        `${route.path} ${probe.name} line height left the Notion block contract`,
        probe,
      );
    }
    assertBetween(
      marginBottom,
      0,
      40,
      `${route.path} ${probe.name} margin rhythm left the Notion block contract`,
      probe,
    );
  }
}

function assertHomeDesktop(contract) {
  assertBetween(
    contract.classicIntro?.width ?? 0,
    700,
    716,
    "Homepage classic intro content width drifted",
  );
  assertBetween(
    contract.introImage?.width ?? 0,
    219,
    221,
    "Homepage classic intro image width drifted",
  );
  assertBetween(
    contract.introText?.width ?? 0,
    430,
    452,
    "Homepage classic intro text column width drifted",
  );
  assert(
    contract.introParagraph?.fontSize === "16px" &&
      contract.introParagraph?.lineHeight === "24px",
    "Homepage classic intro typography drifted",
    contract.introParagraph,
  );
  assert(
    contract.bodyParagraph?.fontSize === "16px" &&
      contract.bodyParagraph?.lineHeight === "24px",
    "Homepage body typography drifted",
    contract.bodyParagraph,
  );
}

function assertMobileRoute(route, contract) {
  assertParagraphSpacing(route, contract);
  assert(
    contract.scrollWidth <= contract.clientWidth + 1,
    `${route.path} overflows horizontally on mobile`,
    contract,
  );
  assert(
    contract.root && contract.root.width <= contract.clientWidth + 1,
    `${route.path} root exceeds mobile viewport`,
    contract,
  );
}

function assertMobileHome(contract) {
  assertBetween(
    contract.image?.width ?? 0,
    219,
    221,
    "Homepage classic intro image width drifted on mobile",
  );
  assert(
    (contract.text?.y ?? 0) > (contract.image?.y ?? 0),
    "Homepage classic intro should stack image before text on mobile",
    contract,
  );
}

async function assertIcon(page, item) {
  const icon = await page.evaluate((selector) => {
    const node = document.querySelector(selector);
    if (!node) return null;
    const style = window.getComputedStyle(node, "::before");
    return {
      content: style.content,
      display: style.display,
      backgroundImage: style.backgroundImage,
      width: style.width,
      height: style.height,
    };
  }, item.selector);

  assert(icon, `${item.name} link icon selector was not found`, item);
  assert(icon.content === '""', `${item.name} link icon pseudo-element is missing`, icon);
  assert(icon.display !== "none", `${item.name} link icon is hidden`, icon);
  assert(
    icon.backgroundImage.includes(item.asset),
    `${item.name} link icon uses the wrong asset`,
    icon,
  );
}

async function readLinkStyle(page, selector) {
  return await page.evaluate((targetSelector) => {
    const node = document.querySelector(targetSelector);
    if (!node) return null;
    const style = window.getComputedStyle(node);
    const before = window.getComputedStyle(node, "::before");
    return {
      color: style.color,
      opacity: style.opacity,
      backgroundImage: style.backgroundImage,
      backgroundSize: style.backgroundSize,
      textDecorationColor: style.textDecorationColor,
      textDecorationLine: style.textDecorationLine,
      before: {
        content: before.content,
        display: before.display,
        backgroundImage: before.backgroundImage,
      },
    };
  }, selector);
}

async function readLinkInteraction(page, item) {
  await page.waitForSelector(item.selector, { timeout: 10_000 });
  await page.mouse.move(1, 1);
  await page.waitForTimeout(80);
  const normal = await readLinkStyle(page, item.selector);
  await page.hover(item.selector);
  await page.waitForTimeout(700);
  const hover = await readLinkStyle(page, item.selector);
  await page.mouse.move(1, 1);
  return { normal, hover };
}

function assertContentLinkBaseline(item, state) {
  assert(state.normal, `${item.name} link was not found`, item);
  assert(state.hover, `${item.name} hover state was not readable`, item);
  assert(
    state.normal.opacity === "0.7",
    `${item.name} default opacity drifted from the Feb 26 link baseline`,
    state.normal,
  );
  assert(
    state.hover.opacity === "1",
    `${item.name} hover opacity drifted from the Feb 26 link baseline`,
    state.hover,
  );
  assert(
    state.normal.color === state.hover.color,
    `${item.name} should inherit the same user-set text color before and after hover`,
    { normal: state.normal.color, hover: state.hover.color },
  );
  assert(
    String(state.normal.textDecorationLine || "").includes("underline"),
    `${item.name} underline drifted from the Blog RSS baseline`,
    state.normal,
  );
  assert(
    String(state.normal.backgroundImage || "").includes("linear-gradient"),
    `${item.name} ink-rise highlight disappeared`,
    state.normal,
  );
  assert(
    state.hover.backgroundSize !== state.normal.backgroundSize,
    `${item.name} hover highlight animation no longer expands`,
    { normal: state.normal.backgroundSize, hover: state.hover.backgroundSize },
  );
  if (item.icon) {
    assert(
      state.normal.before.content === '""' &&
        state.normal.before.display !== "none" &&
        state.normal.before.backgroundImage !== "none",
      `${item.name} icon link lost its icon slot`,
      state.normal.before,
    );
  }
}

async function assertSharedContentLinkBaseline(page, baseURL) {
  await gotoWithFallback(page, `${baseURL}${BLOG_RSS_LINK_BASELINE.path}?theme=light`, {
    waitUntil: "networkidle",
  });
  const baseline = await readLinkInteraction(page, BLOG_RSS_LINK_BASELINE);
  assertContentLinkBaseline(BLOG_RSS_LINK_BASELINE, baseline);

  for (const item of CONTENT_LINK_STYLE_SAMPLES) {
    await gotoWithFallback(page, `${baseURL}${item.path}?theme=light`, {
      waitUntil: "networkidle",
    });
    const state = await readLinkInteraction(page, item);
    assertContentLinkBaseline(item, state);
  }
}

/** On a dark page a logo keeps its light plate. The feed mark is one flat colour and has none. */
async function assertDarkIconPlates(page, baseURL) {
  const plateOf = async (item) => {
    await gotoWithFallback(page, `${baseURL}${item.path}?theme=dark`, { waitUntil: "networkidle" });
    return await page.evaluate((selector) => {
      const node = document.querySelector(selector);
      return node ? window.getComputedStyle(node, "::before").backgroundColor : null;
    }, item.selector);
  };
  const clear = (color) => color === "transparent" || /^rgba\(.*,\s*0\)$/.test(String(color));
  const feed = await plateOf(BLOG_RSS_LINK_BASELINE);
  assert(clear(feed), "Blog RSS icon sits on a plate in dark mode", { plate: feed });
  const logo = CONTENT_LINK_STYLE_SAMPLES.find((item) => item.name === "Home Dalhousie icon link");
  const kept = await plateOf(logo);
  assert(kept && !clear(kept), "Home Dalhousie icon lost its plate in dark mode", { plate: kept });
}

async function runContracts(baseURL, options = {}) {
  const targets = routeTargets(options);
  const browser = await launchBrowser();
  try {
    const desktop = await browser.newContext({
      viewport: { width: 2048, height: 1220 },
      colorScheme: "light",
    });
    const desktopPage = await desktop.newPage();

    for (const route of targets) {
      try {
        await gotoWithFallback(desktopPage, `${baseURL}${route.path}?theme=light`, {
          waitUntil: "networkidle",
        });
        await desktopPage.waitForSelector(`#main-content.${route.pageClass}`, {
          timeout: 10_000,
        });
        await desktopPage.waitForTimeout(200);

        const contract = await readRouteContract(desktopPage, route.pageClass);
        assertClassicRoute(route, contract);
        assertLayout(route, await readLayout(desktopPage, ENTRY_LISTS[route.path]));
        if (route.kind === "home") assertHomeDesktop(await readHomeContract(desktopPage));

        for (const item of CLASSIC_LINK_ICON_CONTRACT.filter(
          (icon) => icon.route === route.path,
        )) {
          // The registry describes optional content links; required links are
          // checked separately by the route and shared link style contracts.
          if (!(await desktopPage.locator(item.selector).count())) continue;
          await assertIcon(desktopPage, item);
        }
      } catch (error) {
        await saveFailureArtifact(desktopPage, `desktop-${route.path}`);
        throw error;
      }
    }
    await assertSharedContentLinkBaseline(desktopPage, baseURL);
    await assertDarkIconPlates(desktopPage, baseURL);
    await desktop.close();

    const mobile = await browser.newContext({
      viewport: { width: 390, height: 844 },
      colorScheme: "light",
    });
    const mobilePage = await mobile.newPage();
    for (const route of targets) {
      try {
        await gotoWithFallback(mobilePage, `${baseURL}${route.path}?theme=light`, {
          waitUntil: "networkidle",
        });
        await mobilePage.waitForSelector(`#main-content.${route.pageClass}`, {
          timeout: 10_000,
        });
        await mobilePage.waitForTimeout(200);
        const contract = await readRouteContract(mobilePage, route.pageClass);
        assertMobileRoute(route, contract);
        assertLayout(route, await readLayout(mobilePage, ENTRY_LISTS[route.path]));
        if (route.kind === "home") assertMobileHome(await readMobileHomeContract(mobilePage));
      } catch (error) {
        await saveFailureArtifact(mobilePage, `mobile-${route.path}`);
        throw error;
      }
    }
    await mobile.close();
  } finally {
    await browser.close();
  }
}

export async function main(options = parseArgs()) {
  if (!options.skipBuild) ensureNextBuild(ROOT, { force: true });
  const port = await findAvailablePort(options.port || process.env.CLASSIC_STYLE_PORT);
  const baseURL = `http://127.0.0.1:${port}`;
  const server = startNextServer({ root: ROOT, port });
  try {
    await waitForHttp(`${baseURL}/`);
    await runContracts(baseURL, options);
    console.log(
      options.homeOnly
        ? "[classic-style-contract] home subset passed"
        : "[classic-style-contract] public classic pages passed",
    );
  } catch (error) {
    console.error(server.getLogs?.() || "");
    throw error;
  } finally {
    server.kill("SIGTERM");
    await sleep(150);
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
