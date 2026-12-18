# Putting Atlas & Ink on a server

Written for whoever sets up the first real install. It assumes you can use a terminal and have a
Linux server with Docker, and a domain name pointed at it. The accounts and decisions that have to
come first are listed in [USER_TASKS.md](USER_TASKS.md).

## What runs

One container holds the whole app: the API, which also serves the built web pages. Beside it runs
PostgreSQL 17. Maps and pictures are files on a volume. Nothing else is needed for one machine.

```
browser ──https──▶ your reverse proxy ──▶ app :3000 ──▶ postgres
                                            │
                                            └─▶ /data/storage (maps, tiles, pictures)
```

## First install

```bash
git clone https://github.com/ved-jadhav-10/world-builder.git && cd world-builder
cp .env.production.example .env.production
# Edit .env.production: your address, two fresh secrets (openssl rand -base64 32), email settings.
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
```

The app listens on `127.0.0.1:3000`. Each start first brings the database up to date
(`node dist/migrate.js`), then serves.

Put a reverse proxy with HTTPS in front. With Caddy it is three lines:

```
atlas.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Live co-editing of scenes and entries uses a websocket at `/api/collab`. Caddy forwards
websocket upgrades without any extra setting. With nginx, add these lines to the location that
proxies the app, and keep the read timeout well above a minute (the app pings every 20 seconds):

```
proxy_http_version 1.1;
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection "upgrade";
proxy_read_timeout 300s;
```

The websocket must arrive on the same address as `PUBLIC_URL` (the app refuses a different
Origin). If the proxy blocks upgrades, nothing breaks: editors fall back to the older autosave
and see "Live editing paused".

### Working offline (the service worker)

The built app installs a small service worker, `/sw.js`, so the app opens with no network and the
map tiles a person has looked at still show. The app serves it for you (the same container that
serves the pages), and nothing needs setting up, but the proxy must not get in its way:

- **Same address, root scope.** `/sw.js` must be reachable at the top of the site (it controls
  everything below it). A proxy that serves the site under a prefix would need
  `Service-Worker-Allowed` and a different registration; do not do that, serve the app at the root.
- **Never cache `/sw.js` or the front page.** The app already sends `Cache-Control: no-cache` for
  both, so a new version is noticed at the next visit. If your proxy adds its own caching (a CDN,
  nginx `proxy_cache`), exclude `/sw.js` and `/index.html`; keep the hashed files under `/assets/`
  cacheable as usual.
- **HTTPS.** Browsers only run service workers on HTTPS (and on `localhost`). Behind the proxy
  from the first section this is already the case.
- **What it keeps.** The app's own files (scripts, styles, fonts: about 5 MB) and, per signed-in
  person, up to 4,000 map tiles or 200 MB, least recently used first. The cache is named after the
  person's id, and is deleted when they sign out or someone else signs in on that browser. It
  never keeps anything under `/api/` except map tiles: no pages of data, no sign-in answers, nothing
  that sets a cookie. Writing is kept separately, in the browser's own database (IndexedDB), also
  per person and also cleared on sign-out.
- **Updating.** A new version waits until every tab of the old one is closed, then takes over.
  To see it at once, close all tabs of the site and open it again.
- **Switching it off** for everyone: serve a `/sw.js` that unregisters itself, or remove the file
  from the web directory (browsers drop a worker whose script is gone, after their next check).

**Installing the phone companion.** The site also has a web app manifest (`/manifest.webmanifest`, icons under `/icons/`), so a phone can add "At the table" to its home screen and open it full screen. It needs the same HTTPS as the worker. The manifest and icons are plain files in the build; serve them as they are (`application/manifest+json` for the manifest is what the app sends).

In the dev server the worker is off, and one left over from trying it is removed. To try it there,
start the web server with `VITE_ENABLE_SW=true`; or build (`pnpm --filter @atlas/web build`) and
serve the build from the API with `WEB_DIST` set, as in production.

Check it: `curl https://atlas.example.com/api/health` should answer `{"ok":true}`, and the address
in a browser should show the front page.

## Settings

| Setting                                          | What it does                                                                                                                        |
| ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| `PUBLIC_URL`                                     | The address people use. Sign-in cookies and email links are built from it, so it must be exact                                      |
| `BETTER_AUTH_SECRET`                             | Signs sessions and wiki passes. Changing it signs everyone out                                                                      |
| `POSTGRES_PASSWORD`                              | The database password. Set once, before the first start                                                                             |
| `EMAIL_PROVIDER`, `RESEND_API_KEY`, `EMAIL_FROM` | `console` prints emails to the log; `resend` sends them. With real email, new accounts must confirm their address before signing in |
| `PUBLIC_WIKIS`                                   | `true` lets world owners open public reader wikis. Leave `false` until your terms and takedown process exist                        |
| `ABUSE_EMAIL`                                    | Adds "Report this wiki" to wiki pages                                                                                               |
| `ADMIN_EMAILS`                                   | Comma-separated emails of site administrators (confirmed accounts only). See below                                                  |

`ADMIN_EMAILS` names who may feature worlds on the discover page and set up writing prompts and
challenges. It is read when the server starts, so restart after changing it. An address counts only
once the account has confirmed it (so turn on real email first); everyone else, signed in or not,
gets "not found" from the admin routes. There is no other admin page: the buttons appear on
/discover, /prompts and /challenges when an administrator is signed in.

The app trusts the proxy's `X-Forwarded-For` header for rate limits (`TRUST_PROXY=true` in the
compose file), so do not expose port 3000 to the internet directly.

## Updating

```bash
git pull
docker compose -f docker-compose.prod.yml --env-file .env.production up -d --build
```

Migrations run by themselves on start. Take a backup first.

## Backups

Two things hold everything: the database and the storage volume.

```bash
# Database
docker compose -f docker-compose.prod.yml exec -T postgres pg_dump -U atlas atlas | gzip > atlas-$(date +%F).sql.gz
# Files
docker run --rm -v world-builder_storage:/data -v "$PWD":/backup alpine tar czf /backup/storage-$(date +%F).tgz -C /data .
```

Run both on a schedule, copy the results off the machine, and practise a restore once:

```bash
gunzip -c atlas-2026-11-14.sql.gz | docker compose -f docker-compose.prod.yml exec -T postgres psql -U atlas atlas
```

## Known limits of this setup

- **One app container.** Map tiling runs inside it, one map at a time, and rate-limit counters
  live in its memory. Running several copies needs a shared job queue and a shared counter store
  first (see "Known limits" in [plan.md](plan.md)).
- **Live co-editing lives in one process.** Open documents are held in the app's memory, so
  several app copies would split the people editing one scene into separate rooms. There is no
  offline editing: a dropped connection pauses typing, then falls back to autosave.
- **Files on local disk.** Fine for one machine with backups. Object storage (Cloudflare R2 or S3)
  is the next step and is not built yet.
- **Search engines read public wikis, not the rest.** A wiki whose owner ticked "Let search engines
  find this wiki" is served with its text in the page (no scripts needed), and `/sitemap.xml` (linked
  from `/robots.txt`) lists those wikis. Pages are kept for a minute by caches. The front page and
  the signed-in app are still an empty shell until scripts run.
- **This image has been built and started on a development machine, not run in production.** Treat the first
  deployment as a test: watch the logs (`docker compose ... logs -f app`) through sign-up, an
  upload and an export.
