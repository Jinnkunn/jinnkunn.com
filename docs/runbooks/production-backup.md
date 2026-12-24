# Production Backup

Content is written in production, so production's D1 and the media bucket hold the
only complete copy of the site. D1 can go back 30 days at most. A file deleted
from the bucket is gone at once.

Once a week the Mac mini copies both to a private folder and keeps the newest
twelve copies. The job only reads from production. In December 2026 a backup had
171 files and 48 MB, and took half a minute.

| Goal | Command |
| --- | --- |
| Back up now | `npm run backup:prod -- --dir=<folder>` |
| Prove that the newest backup can be restored | `npm run backup:prod:drill -- --dir=<folder>` |
| See how old the newest backup is | `npm run release:status`, line `backup=` |

Leave out `--dir` where `SITE_BACKUP_DIR` is set. It must be an absolute path.

**A backup contains protected pages and password data.** The folder is readable by
its owner only, and the script refuses a folder inside a git checkout. Never put a
backup into this repository or the bucket `jinnkunn`: both are public.

## What a backup holds

```text
<folder>/
  status.json                    when the last run was, and the step it failed at
  production-20261221T083000Z/   one backup, named after its start time in UTC
    manifest.json                what is in it, with a checksum for every file
    manifest.json.sha256
    database.sql                 rebuilds the database
    content/                     the saved content again, as plain files
    images/                      every file in the media bucket
```

`database.sql` holds the saved content, all its earlier versions, the calendar,
and the pages, access rules and search index that production serves at that moment.

Not in a backup:

- older publications, which production keeps only for rollbacks;
- `release_*` tables, which belong to the release queue;
- staging's content, and secrets such as tokens
  ([runner-secrets.md](./runner-secrets.md) says where to get those again).

## How a run works

1. It reads the database until two complete reads in a row are equal, so a backup
   never mixes two states of the site.
2. It gets the list of files from the bucket itself, downloads the new and changed
   ones, and copies the rest from the previous backup. Each download must match
   the bucket's own checksum.
3. It rebuilds the database from `database.sql` and compares every table.
4. Only then does the folder get its final name. After that, backups beyond the
   newest twelve are deleted.

A run that fails leaves the earlier backups alone and no new folder. The clean-up
deletes a folder only if its name and its manifest both match and it holds nothing
else. A damaged backup therefore stays until you look at it and remove it by hand.

The list of files comes from Site Admin
(`GET /api/site-admin/assets?scope=bucket`), so the deploy token needs no R2
permission. If the deployed Site Admin does not offer that list yet, the script
asks the Cloudflare API instead, which works only with a token that can read R2.

## Set up the weekly job

On the Mac mini, after this code has been released to staging and production:

1. Add the folder to the runner's env file. macOS blocks background jobs from
   Desktop, Documents and Downloads, so choose another place:

   ```bash
   SITE_BACKUP_DIR=/Users/<user>/Backups/jinkunchen.com
   ```

2. Update the control checkout. While the runner is idle, run `setup-runner.mjs`
   with the same options as before
   ([runner-secrets.md](./runner-secrets.md#runner-env--envlocal-keys)). It
   installs the LaunchAgent `com.jinnkunn.production-backup` and starts it, which
   makes the first backup.

3. Run the drill once.

The LaunchAgent starts every morning at 04:30 and after a restart. The script then
makes a new backup only if the newest intact one is about a week old. A week that
failed is tried again the next morning.

To stop the job, remove `SITE_BACKUP_DIR` from the env file and run:

```bash
launchctl bootout gui/$(id -u)/com.jinnkunn.production-backup
rm ~/Library/LaunchAgents/com.jinnkunn.production-backup.plist
```

## When a backup fails or is late

The release agent sends a short report to Site Admin whenever it asks for work:
times, sizes, counts, and the step that failed. Its age is judged when somebody
looks, so a Mac mini that is switched off shows up as well.

- **Site Admin** shows a warning after a failed run, or when the newest backup is
  more than 8 days old. It stays out of the way while you edit a page. **Publish →
  Publishing history** always shows the state.
- **An email** goes out as well ([Alert Emails](./owner-alerts.md)).
- **`npm run release:status`** prints `backup=ok`, `failed`, `overdue`,
  `not-set-up` (nothing reported yet) or `unknown` (could not be read).

The logs on the Mac mini say why. They hold counts, sizes and file names, never
content:

```bash
tail -n 20 ~/Services/jinnkunn-release-runner/logs/production-backup.err.log
tail -n 20 ~/Services/jinnkunn-release-runner/logs/production-backup.out.log
```

After fixing the cause, try again:

```bash
launchctl kickstart gui/$(id -u)/com.jinnkunn.production-backup
```

## Restore

First run the drill on the backup you want to use. It builds a local SQLite
database and compares every table, content file and image with the manifest. It
does not touch anything online. `--backup=<name>` picks an older backup, and
`--keep=<new-file>` keeps the database so you can look something up:

```bash
npm run backup:prod:drill -- --dir=<folder> --keep=/private/tmp/restored.sqlite
sqlite3 -readonly /private/tmp/restored.sqlite "
  SELECT id, datetime(updated_at / 1000, 'unixepoch') AS saved_utc, size
    FROM content_files_history WHERE rel_path = 'posts/<slug>.mdx' ORDER BY id DESC"
```

Delete the files you made this way when you are done. They hold the same private
data as the backup.

### One page or setting

If production still has an earlier version, use that. Site Admin restores most
content itself, deleted posts and pages included; see
[D1 Bindings](./d1-bindings.md#copying-saved-content-between-environments). For a
few lost paragraphs, open the file under `content/` in the newest backup that has
them, and copy the text back in Site Admin.

To put back a whole saved file, such as `posts/<slug>.mdx` or `home.json`, take its
row from the database you kept:

```bash
umask 077
sqlite3 -readonly /private/tmp/restored.sqlite "
  SELECT 'INSERT OR REPLACE INTO content_files (rel_path, body, is_binary, sha, size, updated_at, updated_by) VALUES ('
      || quote(rel_path) || ', CAST(X''' || hex(body) || ''' AS ' || typeof(body) || '), ' || is_binary || ', '
      || quote(sha) || ', ' || size || ', ' || updated_at || ', ' || quote(updated_by) || ');'
    FROM content_files WHERE rel_path = '<file>'" > /private/tmp/one-file.sql
```

The next command writes to production. If the file still exists there, it is
replaced:

```bash
npx wrangler d1 execute SITE_ADMIN_DB --env=production --remote --file=/private/tmp/one-file.sql
```

Visitors see it after the next publication. If the page was protected, check its
access in **Inspector → Access** before you publish.

### One image

`manifest.json` lists every image with its `key` in the bucket, its `path` in the
backup, and its headers. Upload it under the same key, so that pages find it at the
old address:

```bash
npx wrangler r2 object put "jinnkunn/<key>" --remote --file="<backup>/<path>" \
  --content-type="<httpMetadata.contentType>" --cache-control="<httpMetadata.cacheControl>"
```

The deploy token is not meant to write to R2, so this needs another token.
Uploading the file in the Cloudflare dashboard works too. An upload in Site Admin
gets a new address, so the pages would have to be changed.

### The whole database

If the damage is less than 30 days old, D1 Time Travel is simpler. It puts the
whole database back to one moment and undoes everything saved since then. `info`
only looks the moment up; `restore` changes production:

```bash
npx wrangler d1 time-travel info SITE_ADMIN_DB --env=production --timestamp=<time>
npx wrangler d1 time-travel restore SITE_ADMIN_DB --env=production --timestamp=<time>
```

Otherwise build a new database. Leave the old one as it is. The drill proves the
data, but the switch below has never been done in production, so read each step
before you run it. Until step 5 is done, public pages answer `503`.

1. Create a database and fill it:

   ```bash
   npx wrangler d1 create <new-name>
   npx wrangler d1 execute <new-name> --remote --file=<backup>/database.sql
   ```

2. Compare the row counts with `database.tables` in `manifest.json`.
3. In `wrangler.toml`, replace the name and id of the old database in both places:
   `SITE_ADMIN_DB` of production and `SITE_ADMIN_DB_LIVE` of staging. Merge that
   into `main`.
4. A code release starts from what the active Worker version publishes. If that is
   not `database.workerVersionId` from `manifest.json`, activate that version first:

   ```bash
   npx wrangler rollback <workerVersionId> --env production
   ```

5. Release to staging, then to production; see
   [Production Promotion](./production-promotion.md).

## See also

- `scripts/content/backup-production.mjs` and `scripts/content/restore-drill.mjs`
- `scripts/_lib/backup-store.mjs`: folder names, manifests, clean-up
- [Remote Release Runner](./release-runner.md): the Mac mini and its LaunchAgents
- [Media Assets on R2](./media-assets-r2.md)
