# Feeds: letting a computer write data to the hub

A **feed** is a named data type (say `battery-cycles`) that a remote computer writes to with a **key**. The key decides
which **device** the data is from, so a reading can't claim to be from a different computer.

## Make a key (on abbey)

```
data generate battery-cycles --source macbook
data generate battery-cycles --source work-laptop        # a second computer gets its own key
```

- `--source <device>` is required. A new name creates the device (kept off the public page); an existing one is reused.
- `--fields cycles,health_pct:%` declares the numeric fields (and an optional unit). Then only those are stored.
  Without `--fields`, the feed **learns** its numeric fields from what is sent (up to 30).
- `--label "Battery cycles"` names it on the page. `--device-label "Work MacBook"` names a new device.
  `--kind computer|phone|network|account|app|vehicle|sensor` sets what a new device is (an email account is an `account`, a
  bikes tracker an `app`, a car a `vehicle`).
- `--out FILE` writes the full URL and key to a private file (mode 600) and prints the key masked.
  Without it the key is printed **once**. `--rotate` replaces a device's key; `--json` prints machine-readable output.
- `data list` shows feeds, fields, keys, when each key was last used, and the hostnames each has reported.
  `data revoke battery-cycles [--source macbook]` revokes keys. Data already stored is kept.

One key per computer. If one key is copied to a second machine, its readings are still stored under the first
computer's device, so send `host` too (below): `data list` and the page warn when one key reports two hostnames.

## Send data

Base URL: `https://abbey.usmanity.com/data/api/in/<feed>`

```
# JSON body (an object, or an array of objects for several readings)
curl -fsS -X POST 'https://abbey.usmanity.com/data/api/in/battery-cycles?key=KEY' \
  -H 'content-type: application/json' -d "{\"cycles\":312,\"health_pct\":88,\"host\":\"$(hostname)\"}"

# Or fields in the query string (GET works too, handy for Shortcuts and bookmarks)
https://abbey.usmanity.com/data/api/in/battery-cycles?key=KEY&cycles=312&host=macbook

# The key can be a header instead of part of the URL (URLs end up in logs, so prefer this for real clients)
curl -fsS -X POST 'https://abbey.usmanity.com/data/api/in/battery-cycles' -H 'x-data-key: KEY' -d '{"cycles":312}'
```

Also accepted: `Authorization: Bearer KEY`, and a form-encoded body (`cycles=312&host=macbook`).

### How the payload is read

- Numbers (also numeric strings like `"312"`, and `true`/`false` as 1/0) are **readings**. Each numeric field `cycles`
  becomes the metric `battery_cycles.cycles` for that device, so the usual retention, series and private-by-default
  rules apply.
- Other short text (`host`, `model`, ...) is stored as **tags** on the reading (up to 120 characters each).
- `ts` (or `time`/`timestamp`) is the reading's time: unix seconds or milliseconds, or an ISO date, within the last
  30 days. Without it, now. A second reading in the same second with the same field overwrites the first.
- Field names are lowercased and cleaned (`Health %` becomes `health`); a name that still isn't valid is reported in
  `rejected`. Limits: 40 fields per record, 200 records and 64 KB per request.

### Answers

`200` with `{ok, feed, device, stored:[{metric,value,ts}], tags, new_fields, rejected, view}`. `device` is the one the
key is bound to. `rejected` lists anything not stored and why. `view` says where it shows: a dedicated view if the page
has one for this data type, otherwise `generic (private view only)`.

- `422 unknown_data_type`: the key is fine but the feed doesn't exist (never made, or removed).
  The message says how to create it.
- `422 no_data`: nothing numeric to store (the reasons are in `rejected`).
- `400 bad_body`, `413 too_large`.
- A missing, wrong, revoked or wrong-feed key is `401`/`403` at the hub, which the Caddy gate turns into its bare `404`
  like everything else, so nothing says whether a feed exists to someone without a valid key.

## Where it shows

Nothing from a feed is public. In the private view (`?extra` with a `summary:extra` token) every feed gets a generic
tile: one block per computer with each field's latest value and a line over the last 30 days. The tile says so when the
data type has no dedicated view yet. To show a feed publicly or give it a dedicated view, it needs a change in the
page; ask for it.

## Notes

- The Caddy gate has one extra opening for this, `/data/api/in/*` (see `moonshadow/deploy/Caddyfile`), so a key in the
  URL works without the abbey cookie. Request bodies there are capped at 128 KB.
- A key in a URL can be recorded by Cloudflare, proxies or a shell history. Keys are write-only and scoped to one feed
  and one computer, and `data revoke` ends one at once. Use the header form for anything long-lived.

## When a reading is unknown, when a device is offline

Two limits, both optional (`never` is the default for anything new), set from abbey:

```
data limits                      # what is set now
data stale net.down_mbps 36h     # a reading is Unknown once it is older than this (battery cycles: leave it unset, it always shows the last count)
data offline abbey 15m           # a device is Offline when it has not reported anything for this long
data offline macbook never
```

An Unknown reading shows as a dithered bar. An Offline device shows all its readings that way. A device's check-in is
its newest report of any kind, so the home network (daily speed test, but a report every 5 minutes) is judged on the
report. When the public site cannot reach the hub at all, it serves its last copy and marks every device that has an
offline limit "Can't reach home".
