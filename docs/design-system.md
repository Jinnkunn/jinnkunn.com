# Design System

This repo now has a code-first design system built as a compatibility layer on top of the existing Super/Notion CSS base.

## Scope

- Public shell and admin UI share the same token contract and primitive components.
- Raw content rendering is still driven by the existing `public/styles/super*.css` and `public/styles/notion.css` stack.
- Light and dark themes are both supported through `html[data-theme="light" | "dark"]`.

## Source of Truth

- Typed tokens: [`lib/design-system/tokens.ts`](/Users/jinnkunn/Desktop/jinnkunn.com/lib/design-system/tokens.ts)
- Theme resolution/runtime: [`lib/design-system/theme.ts`](/Users/jinnkunn/Desktop/jinnkunn.com/lib/design-system/theme.ts)
- Global design system CSS: [`app/design-system.css`](/Users/jinnkunn/Desktop/jinnkunn.com/app/design-system.css)
- Classic compatibility bridge: [`app/(classic)/design-system-bridge.css`](</Users/jinnkunn/Desktop/jinnkunn.com/app/(classic)/design-system-bridge.css>)
- Shared primitives: [`components/ui`](/Users/jinnkunn/Desktop/jinnkunn.com/components/ui)
- Inventory and migration rules: [`docs/design-system-inventory.md`](/Users/jinnkunn/Desktop/jinnkunn.com/docs/design-system-inventory.md)
- Visual gallery: `/site-admin/design-system`

## Rules

- New visual decisions should be expressed through `--ds-*` tokens first.
- Legacy `--color-*` and `--navbar-*` variables are bridge output only.
- New shared UI should use `Button`, `IconButton`, `Badge`, `Field`, `Textarea`, `CheckboxRow`, `Card`, `Panel`, `SectionHeader`, `StatusNotice`, or `NavItem` before adding feature-local primitives.
- New repeated UI patterns should use `TextLink`, `EmptyState`, `ListRow`, `Toolbar`, `LoadingState`, or `DialogPanel` before adding feature-local pattern markup.
- Route-scoped CSS may still exist, but it should consume design-system tokens instead of introducing new hard-coded colors.
- Public classic pages are protected compatibility surfaces. Do not replace their
  Notion/Super markup with shared admin primitives unless a visual migration is
  explicitly approved and compared against production first.
- Body links in public content must keep the `notion-link link` contract so
  color, underline, highlight background, and homepage icon hooks stay stable.

## Document typography

Home, posts, and pages share standard typography through `.mdx-post__body.ds-prose`.
Use the `--ds-prose-*` tokens for the same metrics in Write and Fragment preview.
Preview draft renders the public document layout and loads its built stylesheets.

- Standard text uses 16px type, a 24px line height, and 12px between paragraphs.
  A line break stays inside the current paragraph.
- Sizes: 40px for the title (30px on phones), 24px for `h2`, 20px for `h3`, 16px for
  text and `h4`. Labels such as the dates of News are 13px capitals in gray.
- Weights: 400 for text and `--ds-weight-strong` (600) for headings, links, and bold
  words. Only the title is heavier.
- The first line stands 20px below the title, whatever a page begins with. Section
  headings get 32px above and 12px below, or 12px after another heading.
- The title is the only `h1`. If the text brings first-level headings of its own,
  `keepHeadingsBelowTitle` in `lib/posts/outline.ts` moves them down.
- List items and News copy use a compact 4px gap. Paragraphs inside expanded
  course and work notes use the standard 12px gap.
- The Home intro and standalone sections own their outer spacing. Consecutive
  body paragraphs, including standalone color spans, use the standard 12px gap.
- BIO keeps its own grid and the smaller headings inside it.

## Links

- A link in the text has the same underline and highlight everywhere, also one that
  is written as an `<a>` tag, and one that is a button, such as BibTeX. Underlines are
  only for links.
- The title of a paper or a post leads to its page. It is bold text in the list and
  looks like a link only while it is pointed at.

## Lists of entries

Publications, Works, Teaching, and Blog are one pattern. Use it for a new list too.

- Each entry starts with a marker in a column of `--ds-prose-indent` (28px): a triangle
  if the entry opens, a bullet if it does not. Numbers and plain bullets use the same
  column.
- The first line is bold. The lines below it have the size of the text and are gray,
  apart from bold names and links.
- Entries are 16px apart.
- What an entry opens starts 8px below it and stays in the text column.
- `npm run check:classic-style` measures the title gap, the heading sizes, and the text
  column on desktop and phone.

Teaching starts with the terms that are not over, and lists the other courses by role.
`lib/courses/teaching-list.ts` sorts them when the content is published. A small script
then says which term is taught now, because the HTML is older than the visit. After the
last month of a term, its courses keep the name of the term as their heading until the
next publication moves them to the lists.

## Course pages

A page with `course` in its header is the home of a course, and the pages below its
address belong to it. `components/course/course-parts.tsx` draws the parts, and
`packages/content-core/src/course.ts` knows the data.

- Every page of the course starts with the same two lines below the title: the facts in
  gray, then the links to its pages. The current page has a dark line under its link.
- Rows are a date, the text, and links on the right, with a thin line between them.
  On a phone the date stands above the text. A row has no card and no marker.
- Deadlines and exams are bold. Days without a class, and topics that are not known yet,
  are gray.
- "This week" is chosen in the browser, because the HTML is built when the content is
  published. All weeks are in the page, and a small script shows one before the page is
  painted.
- Teaching links to a course only if one of its entries does. The Teaching editor offers to
  add each visible course page that none of them links to.

## Site Admin

- Text fields and selects look the same in every editor: 42px high, 14px type. In the
  header of a list they stand beside a button, and are as high as it: 34px, 13px type.
- Every editor starts with the same line: how the draft stands, then `SaveButton` and
  `SiteAdminPublishButton`. On a computer it stays in view while the text below it
  scrolls. An entry of a collection has the three at the foot of its panel.
- Both buttons are filled only while there is something to do. "Publish…" saves first if
  it has to, and has the same name wherever it stands.
- A row says only what needs attention. Without a badge it is published and fine.
- Keyboard focus has one ring, the same as on the public pages. Do not add one to a
  single control.

## Theme Behavior

- Theme is resolved in this order:
  - `?theme=light|dark`
  - `localStorage["ds-theme"]`
  - system `prefers-color-scheme`
  - fallback `light`
- The root element always receives:
  - `data-theme="light|dark"`
  - compatibility class `theme-light` or `theme-dark`

## v1 Boundaries

- Long-tail Notion block dark-mode parity is intentionally incomplete.
- No Storybook or Figma library is included in this phase.

## v1 Stabilized Boundary

- Design-system owned surfaces:
  - public shell, including navigation, footer, search, state pages, lightbox, publications, and sitemap-like utility pages
  - site-admin shell, status, deploy, config, and routes views
  - shared interaction primitives under [`components/ui`](/Users/jinnkunn/Desktop/jinnkunn.com/components/ui)
- Compatibility/legacy surfaces:
  - raw content rendering through `public/styles/super*.css`
  - long-tail Notion block styling in `app/(classic)/notion-blocks.css`
  - bridge output in `app/(classic)/design-system-bridge.css`
- Temporary allowed exceptions:
  - `app/design-system.css` (foundation token definitions)
  - `public/styles/super*.css`
  - `public/styles/notion.css`
  - `app/(classic)/notion-blocks.css`
- Outside the exceptions above, new core-surface work should not introduce raw color literals. Prefer semantic or component `--ds-*` tokens, and only map back to legacy `--color-*` or `--navbar-*` through the bridge layer.

## QA Baseline

- Visual regression uses [`scripts/qa/ui-snapshots.mjs`](/Users/jinnkunn/Desktop/jinnkunn.com/scripts/qa/ui-snapshots.mjs) with a fixed light/dark matrix across:
  - home
  - `/news`
  - `/publications`
  - `/works`
  - `/teaching`
  - `/blog`
  - `/bio`
  - `/connect`
  - one representative blog post
  - `/site-admin`
  - `/site-admin/design-system`
- Interaction regression uses [`scripts/qa/smoke-ui.mjs`](/Users/jinnkunn/Desktop/jinnkunn.com/scripts/qa/smoke-ui.mjs) and must cover:
  - theme toggle
  - persisted theme after refresh
  - dark-mode navigation, search, mobile menu, and site-admin shell
- Accessibility regression stays on [`scripts/qa/a11y-check.mjs`](/Users/jinnkunn/Desktop/jinnkunn.com/scripts/qa/a11y-check.mjs) and audits representative light/dark pages through the same theme contract.
- Token leakage hard gate is [`scripts/qa/check-design-system.mjs`](/Users/jinnkunn/Desktop/jinnkunn.com/scripts/qa/check-design-system.mjs), exposed as `npm run check:design-system`.
  It also fails on a `var(--ds-*)` without a fallback whose name nothing defines:
  the browser drops such a line silently.
- Live staging visual parity is checked by `npm run check:staging-visual`, which
  compares authenticated staging public pages against production using the same
  typography, layout, link, and Notion structure contracts as local regression.

## Post-v1 Expansion Entry

- Treat v1 as stabilized only when the current worktree can pass:
  - `npm run check:design-system`
  - `npm test`
  - `npm run build`
  - `npm run check:staging-visual`
  - `SMOKE_UI_QUICK=1 SMOKE_UI_SKIP_BUILD=1 npm run smoke:ui`
  - `A11Y_SKIP_BUILD=1 A11Y_FULL_SITE=1 A11Y_FAIL_ALL=1 npm run check:a11y`
  - `npm run snapshot:ui`
- CI must keep these gates for UI-impacting changes, including light/dark snapshot generation.
- The snapshot matrix includes `/site-admin/design-system` so primitive changes have a dedicated visual review surface.
- Once those gates stay green, phase D can focus on long-tail `app/(classic)/notion-blocks.css` parity only:
  - fix blocker-level dark-mode contrast/accessibility issues
  - avoid broad visual rework in raw content rendering
  - keep shell/admin/primitives changes in the design-system layer (`--ds-*` + shared primitives)

## Phase D Minimal Closure

- `app/(classic)/notion-blocks.css` now uses `--ds-*` for blocker-level interactions:
  - copy-success feedback
  - toggle focus ring and touch active state
  - sticky table header surfaces
  - code token contrast for table headers/data in dark mode
- Regression is locked by [`tests/design-system-notion-blocks.test.mjs`](/Users/jinnkunn/Desktop/jinnkunn.com/tests/design-system-notion-blocks.test.mjs), which prevents raw color literals and legacy `--color-*` reintroduction in `notion-blocks.css`.
- This does not expand scope into full long-tail Notion visual parity; only blocker-level accessibility/readability fixes are in-phase.
