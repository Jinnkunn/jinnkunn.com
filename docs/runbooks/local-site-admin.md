# Local Site Admin

`npm run qa:site-admin:local` runs the whole Site Admin on this computer and
checks it in a browser: the built Worker, a database behind it, and a signed-in
window.

The other checks each leave one of these out. The `smoke:site-admin:*` checks
open the admin too, but answer its requests from a made-up transport (see
`docs/runbooks/collections-editor-qa.md`). `npm run verify:release:local` runs
the built Worker and a database, but does not open the admin.

Run it after a change to the admin's screens, or to what the Worker reads and
stores for them. It needs the built Worker, so it is not part of `npm test` or
of CI.

## Run it

```bash
npm run qa:site-admin:local
```

```bash
npm run qa:site-admin:local -- --skip-build --width=390
```

```bash
npm run qa:site-admin:local -- --skip-build --width=360
```

```bash
npm run qa:site-admin:local -- --skip-build --dark
```

The first command builds the Worker with `npm run build:cf`, which takes some
minutes. `--skip-build` uses the last build, so the other three take about a
minute each and can run at the same time. The build rewrites
`content/generated/`; `git restore content/generated` puts the tracked files
back.

A run prints one line for each task and screen. Then it prints each fault once,
with the places that show it, and ends with a non-zero status if there is one.
Screenshots of every screen go to `output/site-admin-local/<width>/`, or to
`<width>-dark/` with `--dark`.

`--flows=post,course` and `--screens=settings,release` choose what to check, and
`--flows=none` or `--screens=none` leaves that half out.

## What it checks

Tasks, from the first click to the publishing window:

| Task | What has to hold |
| --- | --- |
| `post` | A new post takes its title, Enter, and its first words. After Create the typing goes on in the text. The publishing window names the post, and a hidden post can be made visible there. |
| `news` | A new line of news is saved, and the publishing window names News. |
| `course` | After Create, the focus is in the schedule of the new course. |
| `settings` | Settings are saved by hand, and the publishing window names them. |
| `release` | The Publish view lists what is waiting. Diagnostics names the running code and its branch. |

After `post` it reads the audit log from the database: creating the post has to
have left an event there.

Every screen is opened at the chosen width. The editors are also changed and
saved, because other words show up then. A screen fails for:

- words or controls outside the window, or cut off by their frame
- a page wider than the window
- the four tabs of the header having to scroll
- under Navigation in Settings, a link's name and its address on separate lines
- an error in the page's console, or a script that failed
- a request that the Worker answered with a status of 500 or more, or with 429

## What runs

- **Worker**: the bundle of the last build, in Miniflare, with the asset
  settings of `wrangler.toml`.
- **Database**: in memory. Every file of `migrations/` is applied, then the
  files of `content/` are loaded as the saved content, and one made-up course
  with a term of classes is added. Each run starts from there.
- **Publication**: what is saved is published once at the start. Its public
  pages are placeholders, because a run builds nothing. Pressing Publish queues
  a job that nothing runs.
- **Browser**: signed in as `editor@example.test`, with a session made for the
  run.

## Nothing reaches the real site

The admin offers to publish only at the site's own addresses, so its window is
told that it is at `https://jinkunchen.com`. No request for that address leaves
this computer:

- The browser is started so that it can find no host at all.
- The local Worker answers every request for the site's address. A request for
  another host is refused.
- The Worker has no network. Each request it makes gets a 502.
- The session and the Cloudflare settings it runs with are made up and work
  nowhere else.
