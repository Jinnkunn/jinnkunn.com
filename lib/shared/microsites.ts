// Only the files named here can be served. Drafts, source archives and other
// files beside a page never become routes just because they are in the folder.
export type Microsite = {
  slug: string;
  pages: {
    path: string;
    unlisted: boolean;
    assets: string[];
    media?: Record<string, string>;
  }[];
};

export const webConf2027: Microsite = {
  slug: "www2027",
  pages: [{
    path: "teaser",
    unlisted: true,
    assets: [
      "player.css", "player.js", "projector.svg", "poster.svg", "CREDITS.txt",
      "teaser-v13.txt", "teaser-v13.en.srt", "teaser-v13.en.vtt",
      "fonts/IBMPlexMono.woff2", "fonts/IBMPlexSans.woff2",
      "fonts/Newsreader.woff2", "fonts/Newsreader-Italic.woff2",
      "fonts/IBMPlex-OFL.txt", "fonts/Newsreader-OFL.txt", "fonts/ComicNeue-OFL.txt",
    ],
    media: { "teaser-v13.mp4": "tutorials/www2027/teaser-v13.mp4" },
  }],
};

export const microsites = [webConf2027];

export function micrositeAt(pathname: string) {
  return microsites.find(({ slug }) => pathname === `/${slug}` || pathname.startsWith(`/${slug}/`));
}

export function micrositeFiles(site: Microsite) {
  return site.pages.flatMap(({ path, assets, media, unlisted }) => {
    const route = path ? `/${site.slug}/${path}` : `/${site.slug}`;
    return [
      { route, unlisted, kind: "page" as const },
      ...assets.map((name) => ({ route: `${route}/${name}`, page: route, unlisted, kind: "asset" as const })),
      ...Object.entries(media ?? {}).map(([name, key]) => ({
        route: `${route}/${name}`, page: route, unlisted, kind: "media" as const,
        url: `https://cdn.jinkunchen.com/${key}`,
      })),
    ];
  });
}

const files = microsites.flatMap(micrositeFiles);
export const micrositeRoutes = new Map(files.map((file) => [file.route, file]));
if (micrositeRoutes.size !== files.length) throw new Error("Duplicate microsite address.");
