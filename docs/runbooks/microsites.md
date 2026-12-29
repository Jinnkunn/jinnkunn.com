# Standalone academic pages

The Web Conference 2027 proposal has one address, `/www2027/teaser/`.
The version with no trailing slash serves the same HTML. The project's root
and every unregistered path show the site's standard 404 page at the requested
URL, with or without a trailing slash. Keep the teaser address stable when
adding the tutorial later.

## Add a page

1. Put a reviewed HTML document and its companion files under
   `microsites/<project>/<page>/`. Use a directory URL in the document's
   `<base>` so relative links work at either spelling of the page address.
   Keep scripts, styles, fonts, credits and licenses with the document.
2. Declare the page and each file it needs in `lib/shared/microsites.ts`.
   Use `path: ""` for a project homepage. For a new project, also register
   its slug and add an `app/<project>/[[...file]]/route.ts` like the WWW 2027
   one. The slug is reserved in Site Admin. Choose an unused address.
3. Put public videos on R2 under new, versioned keys. Map a relative filename
   to its key in `media`. Keep the MP4, ZIP, private materials and build output
   out of Git. The bucket and this source repository are public. Only put
   material cleared for public access in either.
4. For an unlisted page, set `unlisted: true` and include
   `<meta name="robots" content="noindex, nofollow">` in its HTML.
   The Worker also sends this directive on the page and its companion files.
   For unlisted HTML it sends `Cache-Control: no-transform` to keep Cloudflare
   from injecting analytics, and an empty `Speculation-Rules` ruleset so
   Speed Brain does not prefetch the media or transcript as navigations.
   Anyone with the URL can view them on production. A direct CDN URL is public
   even while a staging page requires sign-in.

The route handler returns the standalone document without the main layout,
analytics or navigation. The static export copies its prerendered HTML into
the same publication as other public pages. Companion files use internal
Worker assets. The Worker streams the registered CDN video at a same-origin
address for downloads and byte-range requests. Local Next.js previews redirect
media to the CDN instead.

## Verify and release

Run `node --test tests/public-web/microsites.test.mjs` and `npm run build:cf`.
Check the page under `.next/server/app` and `.open-next/assets/__static`.
Follow the [code release procedure](./production-promotion.md). Each environment
keeps its own published content. Verify the following on the deployed Worker.

- Anonymous staging visitors reach sign-in. After sign-in, the page loads
  without a main-site header, announcement, Analytics or third-party scripts.
- Check both URL spellings, the project root, subtitles, seeking via the
  transcript, credits, and the download on desktop and mobile. A video
  request for `bytes=0-1` should return 206 and two bytes.
- Check that Pause keeps the large player open. Collapse or Escape should
  pause and return to the cover. Resume continues from the displayed time
  in this tab, and Replay starts from the beginning after the film ends.
  The university logo below the resources links back to the site homepage.
- For v12, the MP4 is 29,949,672 bytes. Its SHA-256 is
  `a4fc73b7ff2479b8b77a43f21acd67c9d1d3029c05d61d9ad0a3beab52e19d73`.
- Confirm no unlisted entry appears in site search, navigation, feeds or sitemaps.

## After acceptance

Add a homepage with the confirmed programme, materials, book and repository
links. Clearing `unlisted` only lifts the Worker directive. Review the HTML
robots tag separately. These pages have no automatic discovery entry. Add
deliberate links from Teaching, News and the published tutorial summary through
Site Admin, and include the public homepage in discovery as appropriate.
Keep the proposal video and its credits intact. Link to tagged releases of the
labs so that future readers can find the exact materials used at the event.
