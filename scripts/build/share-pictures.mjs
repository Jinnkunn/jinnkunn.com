// Draws the pictures that other sites show for a link to an article or a paper.
// lib/seo/share-picture.ts decides what they say and where they are. After a
// change to how they look, count up DRAWING there.

import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import sharp from "sharp";

import { sharePictureAssetPath } from "../../lib/shared/static-release.ts";
import { escapeHtml } from "../../lib/shared/text-utils.mjs";

// The text engine inside sharp reads these with the first text it draws.
// Without them, macOS takes its own fonts instead of the site's.
process.env.PANGOCAIRO_BACKEND = "fontconfig";
process.env.FONTCONFIG_FILE = fileURLToPath(new URL("./share-picture-fonts.conf", import.meta.url));

const GEIST = createRequire(import.meta.url).resolve("geist/font/sans");
const PORTRAIT = fileURLToPath(new URL("../../public/assets/profile.png", import.meta.url));

const WIDTH = 1200;
const HEIGHT = 630;
const TEXT_LEFT = 80;
const TEXT_WIDTH = 712;
/** Apps can cover the lower edge with the page's title, so the text keeps clear of it. */
const TEXT_HEIGHT = 400;
const PORTRAIT_LEFT = 848;
const PORTRAIT_WIDTH = 280;
const PORTRAIT_HEIGHT = 364;

const INK = "#37352f";
const MUTED = "#73726d";
const TITLE = { weight: "SemiBold", leading: 1.15, tracking: -0.022 };
const TITLE_SIZES = [72, 68, 64, 60, 56, 52, 48, 44, 40];
const DETAILS = { size: 31, leading: 1.36 };

/** How much of the type size a capital letter takes up. */
const CAPITALS = 0.71;

/** Curly quotes, and no line break after an initial or, unless it is long, inside a hyphenated word. */
function typeset(text) {
  return text
    .replace(/(^|[\s([–—])"/g, "$1“")
    .replace(/(^|[\s([–—])'/g, "$1‘")
    .replace(/"/g, "”")
    .replace(/'/g, "’")
    .replace(/(?<=(?:^|[\s.-])\p{Lu}\.) /gu, "\u00a0")
    .replace(/\S+/g, (word) => (word.length > 24 ? word : word.replaceAll("-", "\u2060-\u2060")));
}

/** Draws a text. `height` reaches from the top of its first capital to its last baseline. */
async function set(text, { size, leading, weight = "Regular", tracking = 0, color = INK, width = TEXT_WIDTH }) {
  const { data, info } = await sharp({
    text: {
      text: `<span foreground="${color}" letter_spacing="${Math.round(tracking * size * 1024)}" line_height="${Math.round(leading * size * 1024)}">${escapeHtml(typeset(text))}</span>`,
      font: `Geist ${weight} ${size}`,
      fontfile: path.join(path.dirname(GEIST), `fonts/geist-sans/Geist-${weight}.ttf`),
      width: Math.round(width),
      dpi: 72,
      rgba: true,
    },
  }).png().toBuffer({ resolveWithObject: true });
  const lines = 1 + Math.round((info.height / size - CAPITALS) / leading);
  return { input: data, width: info.width, lines, height: size * (CAPITALS + (lines - 1) * leading) };
}

/** The same number of lines, but about equally long. */
async function setEvenly(text, style) {
  let best = await set(text, style);
  let [tooNarrow, width] = [best.width / 2, best.width];
  while (best.lines > 1 && width - tooNarrow > 8) {
    const middle = (tooNarrow + width) / 2;
    const trial = await set(text, { ...style, width: middle });
    if (trial.lines > best.lines || trial.width > middle) tooNarrow = middle;
    else [best, width] = [trial, middle];
  }
  return best;
}

/** The title as large as it fits. Three large lines read better than four larger ones. */
async function setTitle(text, room) {
  const tries = await Promise.all(TITLE_SIZES.map(async (size) => ({ size, ...await set(text, { ...TITLE, size }) })));
  const fitting = tries.filter(({ height, width }) => height <= room && width <= TEXT_WIDTH);
  const { size } = fitting.find(({ size, lines }) => size >= 48 && lines <= 3)
    ?? fitting.find(({ size }) => size <= 56)
    ?? tries.at(-1);
  return setEvenly(text, { ...TITLE, size });
}

/** Places parts below each other, centred on the height of the picture. */
function column(left, parts) {
  let top = (HEIGHT - parts.reduce((sum, { gap = 0, height }) => sum + gap + height, 0)) / 2;
  return parts.map(({ input, gap = 0, height }) => {
    top += gap;
    const place = { input, left, top: Math.round(top) };
    top += height;
    return place;
  });
}

/** Draws the picture whose alternative text this is, as a JPEG. */
export async function drawSharePicture(alt) {
  const [title, details, note, owner, site] = alt.split("\n");
  const below = [
    details && { ...await setEvenly(details, DETAILS), gap: 52 },
    note && { ...await setEvenly(note, { ...DETAILS, color: MUTED }), gap: 28 },
  ].filter(Boolean);
  const room = TEXT_HEIGHT - below.reduce((sum, { gap, height }) => sum + gap + height, 0);
  const text = [await setTitle(title, room), ...below];
  if (text.some(({ width }) => TEXT_LEFT + width > PORTRAIT_LEFT)) throw new Error("A word would run into the portrait.");
  const portrait = await sharp(PORTRAIT).resize(PORTRAIT_WIDTH, PORTRAIT_HEIGHT).png().toBuffer();
  return sharp({ create: { width: WIDTH, height: HEIGHT, channels: 3, background: "#fff" } })
    .composite([
      ...column(TEXT_LEFT, text),
      ...column(PORTRAIT_LEFT, [
        { input: portrait, height: PORTRAIT_HEIGHT },
        { ...await set(owner, { size: 27, leading: 1.35, weight: "SemiBold" }), gap: 30 },
        { ...await set(site, { size: 25, leading: 1.35, color: MUTED }), gap: 18 },
      ]),
    ])
    .jpeg({ quality: 90, chromaSubsampling: "4:4:4", mozjpeg: true })
    .toBuffer();
}

const ENTITIES = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#x27;": "'" };

/** The picture that a page names in its HTML, if it is one of these. */
function namedPicture(html) {
  const meta = (property) => (new RegExp(`<meta property="${property}" content="([^"]*)"`).exec(html)?.[1] ?? "")
    .replace(/&(?:amp|lt|gt|quot|#x27);/g, (entity) => ENTITIES[entity]);
  const assetPath = sharePictureAssetPath(URL.parse(meta("og:image"))?.pathname ?? "");
  const alt = meta("og:image:alt");
  return assetPath && alt ? { assetPath, alt } : null;
}

/** Draws the pictures that these pages name, and stores them for the Worker. */
export async function writeSharePictures(htmlFiles, assetsRoot) {
  const pictures = new Map(htmlFiles
    .map((file) => namedPicture(fs.readFileSync(file, "utf8")))
    .filter(Boolean)
    .map(({ assetPath, alt }) => [assetPath, alt]));
  const problems = [];
  for (const [assetPath, alt] of pictures) {
    try {
      const jpeg = await drawSharePicture(alt);
      const file = path.join(assetsRoot, assetPath);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      // A publication holds text only.
      fs.writeFileSync(file, JSON.stringify(jpeg.toString("base64")));
    } catch (error) {
      problems.push(`${assetPath}: ${error.message}`);
    }
  }
  return { drawn: pictures.size - problems.length, problems };
}
