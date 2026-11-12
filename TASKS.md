# Tasks

Phase 0 (repo setup). Plan: `~/ai/plans/active/data-usmanity.md`.

## Next: data.usmanity.com as a consumer of the abbey API (morning of 2026-11-08)

How it fits together:

```
browser → data.usmanity.com (Cloudflare Worker: React SPA + /api/*)
            └─ server-side fetch, Authorization: Bearer $HUB_TOKEN (never sent to the browser)
               → abbey.usmanity.com/data/api/* → Caddy → data-hub.service (D1 on abbey)
```

The same Worker code runs in both places. On abbey it answers from its local D1; on Cloudflare an
"edge mode" (on when `HUB_URL` is set) answers `/api/*` by forwarding an allowlist of GET routes to
abbey with the `data-site` token. It caches the responses, so the site keeps working, slightly stale,
when abbey is down. Anything edge mode forwards becomes public, so the allowlist is the privacy line.
Already in place: `cf` is logged in, `usmanity.com` is an active zone on the account, the `data-site`
token (`finances:read`) exists on abbey, and the `/data/api` route works through the tunnel.

- [x] Decided: the homepage shows each data item rounded to thousands (net worth "-123K") plus the month-over-month change (`/api/summary`)
- [x] Edge mode built and tested locally against the real abbey URL (cache, stale fallback, allowlist); merged to `main`
- [x] Edge Worker token `data-edge-worker` (`summary:read`) created on abbey and saved in `packages/hub/.dev.vars` (gitignored)
- [x] **Deploy** (done 2026-11-08), from `packages/hub`:
  `npx cf deploy --mode edge --secrets-file .dev.vars` (uploads HUB_TOKEN, creates the data.usmanity.com custom domain)
- [x] Verify (2026-11-08: summary 200 miss→fresh, networth 404, /cdn-cgi/ 404): `curl -i https://data.usmanity.com/api/summary` (200, `x-cache: miss`, then `fresh`),
  `curl -i https://data.usmanity.com/api/networth` (404), and open https://data.usmanity.com in a browser
- [ ] The `data-site` token (`finances:read`) isn't used by edge mode; revoke it unless you want it for something else
- [x] October 2026 refilled from Monarch's Oct 31 balances (sheet and hub), 2026-11-08

## Music syncing (Last.fm): your to-dos

Spotify already scrobbles to Last.fm, so Last.fm alone captures Spotify listening. Plan: copy the
whole scrobble history into the hub once, then a systemd timer on abbey pulls new scrobbles every
15-30 minutes; `/api/music/*` routes and a "last played" homepage card come after.

- [ ] Create a Last.fm API key at https://www.last.fm/api/account/create (any app name; leave the
  callback URL blank). Only the **API key** is needed, not the shared secret.
- [ ] Put it on abbey in `~/.config/data-usmanity/lastfm.env` (outside every repo), then
  `chmod 600 ~/.config/data-usmanity/lastfm.env`:
  ```
  LASTFM_USER=<your username>
  LASTFM_API_KEY=<the key>
  ```
  (The key only reads public scrobbles, so pasting it to Claude in chat is also fine if ssh isn't handy.)
- [ ] Tell Claude it's there; Claude builds the importer, backfills history, and sets up the timer.
- [ ] Optional, only if you want skips / listening time / podcasts (Last.fm doesn't track those): request
  "Extended streaming history" at https://www.spotify.com/account/privacy/ (Download your data). It can
  take up to 30 days; drop the zip into `~/github/usmanity-data/private/` when it arrives.

## Now (works offline)

- [ ] Try the local app: `npm run dev`, open http://localhost:8795, confirm "API ok · 1 migration applied"
- [ ] Review the scaffold diff, then commit it (or ask Claude to "ready to commit")
- [ ] Answer plan decisions 1-4: repo visibility, bikes stays separate, raw D1 SQL, NAS as always-on server
- [ ] Decide schema A / B / C before Phase 1
  - Context: `docs/architecture.md` (Option A/B) and the plan doc (Option C)
- [ ] Pick the next data API after music
  - Context: `~/ai/plans/active/data-usmanity-api-ideas.md`

- [ ] Net worth: decide whether `/api/networth` stays token-only or goes public (the site is meant as a public showcase; it's private for now)
- [ ] Net worth: check 2026-04 (2026-10 fixed from Monarch), which repeats the previous month's figures in the sheet, then fix them with `PUT /api/networth/:month`
- [ ] Net worth: Dec 2021 - Feb 2022 liabilities jump to ~$1.38M and drop back in March 2022 (two mortgages overlapping?); add a note with `PUT` if that's right
- [ ] Net worth: `networth_snapshots` is its own table, ahead of the schema A/B/C decision. Revisit once that's decided

- [x] Self-hosting on abbey: install the Caddy route for `/data/api/*` (done 2026-11-08; works through the tunnel)
- [ ] Self-hosting: nightly `sqlite3 .backup` of the hub database
- [ ] Self-hosting: `vite preview` doesn't fire cron triggers; add a systemd timer that POSTs to the local scheduled endpoint once fetchers exist

## When back online

- [x] Log in: `cf auth login` (logged in as of 2026-11-08)
- [ ] Create the remote database: `cf d1 create --name data-usmanity --primary-location-hint wnam`
  - Done when: the new UUID replaces the placeholder in `packages/hub/cloudflare.config.ts` and in the `migrate:local` script, then `npm run migrate:local && npm run smoke` still passes
- [ ] Apply migrations remotely: `cd packages/hub && npx cf d1 migrations apply <uuid>`
- [ ] Load net worth history remotely: `npm run import:networth -w hub -- ../../private/networth-road-to-10.csv --remote` (copy `private/` over from abbey first), then `npm run token:create -w hub -- <name> "finances:read finances:write" --remote`
- [ ] Deploy: `npm run deploy -w hub`, then `curl https://<worker>.workers.dev/api/health`
- [ ] Add the custom domain: `domains: ["data.usmanity.com"]` in `cloudflare.config.ts`, redeploy, `curl https://data.usmanity.com/api/health`
- [ ] Create the GitHub repo `usmanity/data-usmanity` and push `main`
- [ ] Archive `data-api` and `data-ui` on GitHub and `data` on GitLab
- [ ] Check the font headers after deploy: `curl -sI https://<worker>/fonts/iosevka/iosevka.css` shows `access-control-allow-origin: *` and `cache-control: public, max-age=31536000, immutable`

## Later

- [ ] Move Iosevka to fonts.usmanity.com once it exists
  - Context: regenerate with `~/ai/scripts/bin/subset-iosevka.py` (runbook in `~/ai/scripts/docs/`)
  - Done when: the two URLs in `packages/hub/index.html` point at fonts.usmanity.com and `packages/hub/public/fonts/` is deleted
