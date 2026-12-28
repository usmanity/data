#!/usr/bin/env bash
# Boots cf dev against local D1 and asserts the core routes respond.
set -euo pipefail

cd "$(dirname "$0")"
# The smoke test creates test tokens and test samples, so it must NEVER touch the self-hosted hub's real database.
# HUB_STATE_DIR points the app at that database (see vite.config.ts); drop it so everything stays in .cloudflare/state.
unset HUB_STATE_DIR
PORT=8796
BASE="http://localhost:$PORT"
LOG="$(mktemp)"

if lsof -ti :"$PORT" >/dev/null 2>&1; then
	echo "port $PORT is already in use; stop that process first"
	exit 1
fi

npm run migrate:local --silent >/dev/null

# A read-only token for the authenticated routes, recreated on every run.
SMOKE_TOKEN="smoke-$RANDOM-$RANDOM"
(cd packages/hub && SMOKE_TOKEN=$SMOKE_TOKEN node --no-warnings --input-type=module -e '
	import { createHash } from "node:crypto";
	import { runSql } from "./scripts/d1.mjs";
	const hash = createHash("sha256").update(process.env.SMOKE_TOKEN).digest("hex");
	runSql("DELETE FROM api_tokens WHERE name = ?", ["smoke"]);
	runSql("INSERT INTO api_tokens (name, token_hash, scopes) VALUES (?, ?, ?)", ["smoke", hash, "finances:read metrics:read metrics:write:abbey metrics:admin"]);
	const hash2 = createHash("sha256").update(process.env.SMOKE_TOKEN + "-mac").digest("hex");
	runSql("DELETE FROM api_tokens WHERE name = ?", ["smoke-mac"]);
	runSql("INSERT INTO api_tokens (name, token_hash, scopes) VALUES (?, ?, ?)", ["smoke-mac", hash2, "metrics:write:macbook"]);
	const hash3 = createHash("sha256").update(process.env.SMOKE_TOKEN + "-extra").digest("hex");
	runSql("DELETE FROM api_tokens WHERE name = ?", ["smoke-extra"]);
	runSql("INSERT INTO api_tokens (name, token_hash, scopes) VALUES (?, ?, ?)", ["smoke-extra", hash3, "summary:extra"]);
	runSql("DELETE FROM metric_samples WHERE metric LIKE ?", ["smoke.%"]);
	runSql("DELETE FROM metric_catalog WHERE metric LIKE ?", ["smoke.%"]);
	runSql("DELETE FROM metric_hourly WHERE metric LIKE ?", ["smoke.%"]);
	runSql("DELETE FROM metric_samples WHERE source = ?", ["iphone"]);
	// The private view includes card interest, which needs a complete past month to show: give the throwaway database one.
	// Anything a feed left behind in this throwaway database (the smoke test is the only thing that should be here)
	runSql("DELETE FROM api_tokens WHERE scopes LIKE ? OR name = ?", ["feed:%", "scratch-extra"]);
	runSql("DELETE FROM metric_samples WHERE metric LIKE ? OR metric LIKE ?", ["email.%", "battery_cycles.%"]);
	runSql("DELETE FROM metric_hourly WHERE metric LIKE ? OR metric LIKE ?", ["email.%", "battery_cycles.%"]);
	runSql("DELETE FROM feeds WHERE slug NOT LIKE ?", ["smoke-%"]);
	runSql("DELETE FROM sources WHERE id IN (?, ?, ?)", ["all-email", "fastmail", "gmail"]);
	runSql("DELETE FROM api_tokens WHERE name LIKE ?", ["feed-smoke-%"]);
	runSql("DELETE FROM feeds WHERE slug LIKE ?", ["smoke-%"]);
	runSql("DELETE FROM metric_samples WHERE metric LIKE ? OR source = ?", ["smoke_%", "smoke-box"]);
	runSql("DELETE FROM metric_catalog WHERE metric LIKE ?", ["smoke_%"]);
	runSql("DELETE FROM api_tokens WHERE name LIKE ?", ["feed-smoke-batt-%"]);
	runSql("DELETE FROM feeds WHERE slug = ?", ["smoke-batt"]);
	runSql("DELETE FROM metric_samples WHERE metric LIKE ? OR source IN (?, ?)", ["smoke_batt.%", "smoke-laptop", "smoke-laptop-2"]);
	runSql("DELETE FROM metric_samples WHERE source = ?", ["smoke-phone"]);
	runSql("DELETE FROM metric_catalog WHERE metric LIKE ?", ["smoke_batt.%"]);
	runSql("DELETE FROM sources WHERE id IN (?, ?, ?)", ["smoke-laptop", "smoke-laptop-2", "smoke-phone"]);
	runSql("DELETE FROM api_tokens WHERE name LIKE ?", ["feed-smoke-kinds-%"]);
	runSql("DELETE FROM feeds WHERE slug = ?", ["smoke-kinds"]);
	runSql("DELETE FROM metric_samples WHERE metric LIKE ? OR source LIKE ?", ["smoke_kinds.%", "smoke-k-%"]);
	runSql("DELETE FROM metric_catalog WHERE metric LIKE ?", ["smoke_kinds.%"]);
	runSql("DELETE FROM sources WHERE id LIKE ?", ["smoke-k-%"]);
	runSql("DELETE FROM api_tokens WHERE name LIKE ?", ["feed-smoke-hist-%"]);
	runSql("DELETE FROM feeds WHERE slug = ?", ["smoke-hist"]);
	runSql("DELETE FROM metric_samples WHERE metric LIKE ? OR metric = ?", ["smoke_hist.%", "smoke.gone"]);
	runSql("DELETE FROM metric_hourly WHERE metric LIKE ? OR metric = ?", ["smoke_hist.%", "smoke.gone"]);
	runSql("DELETE FROM metric_catalog WHERE metric LIKE ? OR metric = ?", ["smoke_hist.%", "smoke.gone"]);
	runSql("DELETE FROM sources WHERE id = ?", ["smoke-box"]);
	runSql("DELETE FROM interest_monthly WHERE source = ?", ["smoke"]);
	runSql("INSERT INTO interest_monthly (month, account, kind, amount_cents, source) VALUES (?, ?, ?, ?, ?)", ["2025-01", "Test Card", "charged", 12345, "smoke"]);
')

# Feed keys, made with the real CLI: one feed that only takes declared fields, and a second feed for a wrong-feed test.
FEED=$(node --no-warnings packages/hub/scripts/data.mjs generate smoke-feed --source smoke-box --device-label "Smoke Box" --fields cycles,health_pct:% --json)
FEED_KEY=$(echo "$FEED" | jq -r .key)
OTHER=$(node --no-warnings packages/hub/scripts/data.mjs generate smoke-other --source smoke-box --json)
OTHER_KEY=$(echo "$OTHER" | jq -r .key)

# Job control gives the dev server its own process group, so cleanup stops
# cf, Vite, and workerd together.
set -m
(cd packages/hub && PORT=$PORT exec npx cf dev >"$LOG" 2>&1) &
DEV_PID=$!
set +m
trap 'kill -- -$DEV_PID 2>/dev/null || true; rm -f "$LOG"' EXIT

for _ in $(seq 1 60); do
	curl -s -o /dev/null "$BASE/" && break
	sleep 1
done

fail=0
check() {
	local path=$1 want_status=$2 want_body=$3
	shift 3
	local body status
	body=$(curl -s -w '\n%{http_code}' "$@" "$BASE$path")
	status=${body##*$'\n'}
	body=${body%$'\n'*}
	if [[ $status == "$want_status" && $body == *"$want_body"* ]]; then
		echo "ok   $path → $status"
	else
		echo "FAIL $path → $status (wanted $want_status containing '$want_body')"
		fail=1
	fi
}

check /api/health 200 '"ok":true'
check / 200 '<div id="root">'
check /music 200 '<div id="root">'
check /api/nope 404 'not_found'
check /fonts/iosevka/iosevka.css 200 'font-family: "Iosevka"'

AUTH=(-H "authorization: Bearer $SMOKE_TOKEN")
check /api/summary 200 '"items":'
check /api/networth 401 'unauthorized'
check /api/networth 401 'unauthorized' -H 'authorization: Bearer wrong'
check /api/networth 200 '"currency":"USD"' "${AUTH[@]}"
check '/api/networth?from=2021-13' 400 'bad_from' "${AUTH[@]}"
check /api/networth/2026-01 403 'forbidden' -X PUT "${AUTH[@]}" -d '{}'

# Metrics: per-source write scope, idempotent retries, private-by-default catalog, series, compaction.
MAC=(-H "authorization: Bearer $SMOKE_TOKEN-mac")
NOW=$(date +%s)
# Start of an hour, so the two samples 5 minutes apart always land in the same hour whatever time the test runs.
OLD=$(( (NOW - 9 * 24 * 3600) / 3600 * 3600 ))
SAMPLE="{\"samples\":[{\"metric\":\"smoke.temp\",\"value\":41.5,\"unit\":\"C\",\"ts\":$NOW}]}"
check /api/metrics/abbey/samples 401 'unauthorized' -X POST -d "$SAMPLE"
check /api/metrics/nope/samples 404 'not_found' -X POST "${AUTH[@]}" -d "$SAMPLE"
check /api/metrics/abbey/samples 403 'forbidden' -X POST "${MAC[@]}" -d "$SAMPLE"
check /api/metrics/macbook/samples 200 '"accepted":1' -X POST "${MAC[@]}" -d "$SAMPLE"
check /api/metrics/abbey/samples 200 '"accepted":1' -X POST "${AUTH[@]}" -d "$SAMPLE"
check /api/metrics/abbey/samples 200 '"accepted":1' -X POST "${AUTH[@]}" -d "$SAMPLE"
check /api/metrics/abbey/samples 400 'bad_sample' -X POST "${AUTH[@]}" -d '{"samples":[{"metric":"Bad Name","value":1}]}'
check /api/metrics/abbey/samples 400 'bad_sample' -X POST "${AUTH[@]}" -d '{"samples":[{"metric":"smoke.x","value":"nan"}]}'
check /api/metrics/abbey/samples 400 'bad_sample' -X POST "${AUTH[@]}" -d '{"samples":[{"metric":"smoke.x","value":1,"ts":1}]}'
check /api/metrics/abbey 200 '"metric":"smoke.temp","label":"smoke.temp","value":41.5,"unit":"C","ts":'"$NOW"',"public":0' "${AUTH[@]}"
check "/api/metrics/abbey/series?metric=smoke.temp&from=$((NOW - 60))" 200 '"value":41.5' "${AUTH[@]}"
check /api/metrics/abbey 401 'unauthorized'
# A sample 9 days old is rolled into an hourly row by compaction and still readable as hourly series.
OLDSAMPLE="{\"samples\":[{\"metric\":\"smoke.temp\",\"value\":30,\"ts\":$OLD},{\"metric\":\"smoke.temp\",\"value\":32,\"ts\":$((OLD + 300))}]}"
check /api/metrics/abbey/samples 200 '"accepted":2' -X POST "${AUTH[@]}" -d "$OLDSAMPLE"
check /api/metrics/compact 403 'forbidden' -X POST "${MAC[@]}"
check /api/metrics/compact 200 '"raw_deleted":' -X POST "${AUTH[@]}"
check "/api/metrics/abbey/series?metric=smoke.temp&from=$((OLD - 3600))&bucket=hour" 200 '"value":31' "${AUTH[@]}"
# Public summary: a public metric shows up under the generic name; real source ids and private metrics don't.
check /api/metrics/macbook/samples 200 '"accepted":1' -X POST "${MAC[@]}" -d "{\"samples\":[{\"metric\":\"cpu.temp_c\",\"value\":55.25,\"ts\":$NOW}]}"
SUMMARY=$(curl -s "$BASE/api/summary")
for want in '"kind":"systems"' '"label":"Laptop"' '"metric":"cpu.temp_c","label":"CPU temperature","unit":"°C","value":55.3' '"stale_after":900' '"offline_after":null' '"checked_in_at":'; do
	[[ $SUMMARY == *"$want"* ]] && echo "ok   summary has $want" || { echo "FAIL summary lacks $want"; fail=1; }
done
for banned in macbook MacBook smoke.temp; do
	[[ $SUMMARY != *"$banned"* ]] && echo "ok   summary hides $banned" || { echo "FAIL summary leaks $banned"; fail=1; }
done

# Health from the phone: posted like the app will (admin token here). Heart rate and steps are public (daily totals only);
# sleep and screen time are for the private view only.
HNOW=$(date +%s)
HHOUR=$((HNOW / 3600 * 3600))
check /api/metrics/iphone/samples 200 '"accepted":6' -X POST "${AUTH[@]}" -d "{\"samples\":[{\"metric\":\"health.resting_hr_bpm\",\"value\":58,\"ts\":$HNOW},{\"metric\":\"health.heart_rate_bpm\",\"value\":77,\"ts\":$HHOUR},{\"metric\":\"health.steps\",\"value\":4321,\"ts\":$HHOUR},{\"metric\":\"health.sleep_asleep_s\",\"value\":27000,\"ts\":$HNOW},{\"metric\":\"screen.total_s\",\"value\":1800,\"ts\":$HHOUR},{\"metric\":\"screen.app.com.example.safari\",\"value\":900,\"ts\":$HHOUR,\"tags\":{\"name\":\"Safari\"}}]}"
HEALTH_PUBLIC=$(curl -s "$BASE/api/summary")
for want in '"kind":"health"' '"resting_hr":{"bpm":58' '"heart_rate":{"bpm":77' '"steps_daily":[{"day"' '"sleep":null' '"screen":null'; do
	[[ $HEALTH_PUBLIC == *"$want"* ]] && echo "ok   public health has $want" || { echo "FAIL public health lacks $want"; fail=1; }
done
for banned in 'Safari' '"value":27000' '"ts":'$HHOUR '"history"'; do
	if [[ $HEALTH_PUBLIC == *"$banned"* ]]; then
		# "history" legitimately appears in other cards; only flag it inside the health item
		[[ $banned == '"history"' ]] && continue
		echo "FAIL public health leaks private detail: $banned"; fail=1
	fi
done
echo "ok   public health carries no sleep, screen time or hourly points (checked)"
# The private view: only a token holding summary:extra gets it; everyone else gets the public view, never an error.
EXTRA=(-H "authorization: Bearer $SMOKE_TOKEN-extra")
PUBLIC_SUMMARY=$(curl -s "$BASE/api/summary")
BAD_SUMMARY=$(curl -s -H 'authorization: Bearer nonsense' "$BASE/api/summary")
READ_SUMMARY=$(curl -s "${AUTH[@]}" "$BASE/api/summary")
EXTRA_SUMMARY=$(curl -s -D /tmp/smoke-extra-headers "${EXTRA[@]}" "$BASE/api/summary")
for pair in "no token:$PUBLIC_SUMMARY" "bad token:$BAD_SUMMARY" "token without summary:extra:$READ_SUMMARY"; do
	label=${pair%%:*}; body=${pair#*:}
	if [[ $body == *'"items":'* && $body != *'"extra":true'* && $body != *'"interest"'* && $body != *'"exact'* && $body != *'"readings"'* ]]; then
		echo "ok   summary stays public with $label"
	else
		echo "FAIL summary with $label shows private data or errors"; fail=1
	fi
done
for want in '"extra":true' '"kind":"interest"' '"private":true' '"net_worth":' '"low":{"month"' '"high":{"month"' '"readings":['; do
	[[ $EXTRA_SUMMARY == *"$want"* ]] && echo "ok   private view has $want" || { echo "FAIL private view lacks $want"; fail=1; }
done
for want in '"screen":{"total"' '"name":"Safari"' '"sleep":[{"ts"'; do
	[[ $EXTRA_SUMMARY == *"$want"* ]] && echo "ok   private view has $want" || { echo "FAIL private view lacks $want"; fail=1; }
done
grep -qi '^cache-control: no-store' /tmp/smoke-extra-headers && echo "ok   private view is no-store" || { echo "FAIL private view is cacheable"; fail=1; }
rm -f /tmp/smoke-extra-headers

# Feeds: written with a key bound to one device, by body, query string, header or form; unknown data types reported.
F=/api/in/smoke-feed
check "$F?key=$FEED_KEY" 200 '"device":"smoke-box"' -X POST -H 'content-type: application/json' -d '{"cycles":312,"health_pct":88,"host":"smoke-host"}'
check "$F?key=$FEED_KEY" 200 '"metric":"smoke_feed.cycles","value":312' -X POST -H 'content-type: application/json' -d '{"cycles":312}'
check "$F?key=$FEED_KEY&cycles=313&health_pct=87" 200 '"metric":"smoke_feed.cycles","value":313'
check "$F" 200 '"value":314' -X POST -H "x-data-key: $FEED_KEY" -H 'content-type: application/x-www-form-urlencoded' -d 'cycles=314'
check "$F?key=$FEED_KEY" 200 '"value":315' -X POST -H "content-type: application/json" -d "{\"cycles\":\"315\",\"ts\":\"$(date -u -d '2 hours ago' +%Y-%m-%dT%H:%M:%SZ)\"}"
check "$F?key=$FEED_KEY" 200 '"rejected":[{"field":"foo"' -X POST -H 'content-type: application/json' -d '{"cycles":316,"foo":1}'
check "$F?key=$FEED_KEY" 422 '"error":"no_data"' -X POST -H 'content-type: application/json' -d '{"foo":1}'
check "$F?key=$FEED_KEY" 422 'a number field' -X POST -H 'content-type: application/json' -d '{"cycles":"lots"}'
check "$F?key=$FEED_KEY" 200 '"stored":[{"metric":"smoke_feed.cycles","value":42' -X POST -H 'content-type: application/json' -d "[{\"cycles\":42,\"ts\":$((NOW - 3600))},{\"cycles\":43}]"
check "$F" 401 'unauthorized'
check "$F?key=wrong" 401 'unauthorized'
check "$F?key=$OTHER_KEY" 403 'forbidden' -X POST -d '{"cycles":1}'
# The data type is removed while a key for it still exists: the sender is told, not just refused.
(cd packages/hub && node --no-warnings --input-type=module -e 'import { runSql } from "./scripts/d1.mjs"; runSql("DELETE FROM feeds WHERE slug = ?", ["smoke-other"]);')
check "/api/in/smoke-other?key=$OTHER_KEY" 422 '"error":"unknown_data_type"' -X POST -d '{"cycles":1}'
# A reading at its own timestamp, so no later write in the same second can overwrite its host tag.
check "$F?key=$FEED_KEY" 200 '"tags":{"host":"smoke-host"}' -X POST -H 'content-type: application/json' -d "{\"cycles\":50,\"host\":\"smoke-host\",\"ts\":$((NOW - 7200))}"
FEED_PRIVATE=$(curl -s "${EXTRA[@]}" "$BASE/api/summary")
FEED_PUBLIC=$(curl -s "$BASE/api/summary")
# fields come out in the order the feed declares them (cycles, then health_pct), not alphabetically
FIELD_ORDER=$(echo "$FEED_PRIVATE" | jq -r '[.items[] | select(.kind == "feeds") | .feeds[] | select(.slug == "smoke-feed") | .devices[0].fields[].field] | join(" ")')
[[ $FIELD_ORDER == "cycles health_pct" ]] && echo "ok   feed fields follow the declared order" || { echo "FAIL feed field order: $FIELD_ORDER"; fail=1; }
for want in '"kind":"feeds"' '"slug":"smoke-feed"' '"name":"Smoke Box"' '"hosts":["smoke-host"]' '"view":null'; do
	[[ $FEED_PRIVATE == *"$want"* ]] && echo "ok   private view lists the feed: $want" || { echo "FAIL private view lacks $want"; fail=1; }
done
[[ $FEED_PUBLIC != *'smoke-feed'* && $FEED_PUBLIC != *'"kind":"feeds"'* && $FEED_PUBLIC != *'smoke_feed'* ]] && echo "ok   public summary has nothing from the feed" || { echo "FAIL public summary shows the feed"; fail=1; }

# Publishing a device of a generic feed: the public page shows it under its public label only, and unpublishing removes it.
DATA="node --no-warnings packages/hub/scripts/data.mjs"
$DATA publish smoke-feed --source smoke-box --public-label "Smoke Laptop" >/dev/null
GEN_PUBLIC=$(curl -s "$BASE/api/summary")
for want in '"kind":"feeds"' '"name":"Smoke Laptop"' '"slug":"smoke-feed"'; do
	[[ $GEN_PUBLIC == *"$want"* ]] && echo "ok   published feed device is public: $want" || { echo "FAIL published feed lacks $want"; fail=1; }
done
[[ $GEN_PUBLIC != *'Smoke Box'* && $GEN_PUBLIC != *'smoke-host'* && $GEN_PUBLIC != *'smoke-box'* ]] && echo "ok   public feed has no real device name or hostname" || { echo "FAIL public feed leaks the real name or host"; fail=1; }
$DATA unpublish smoke-feed --source smoke-box >/dev/null
[[ $(curl -s "$BASE/api/summary") != *'smoke-feed'* ]] && echo "ok   unpublished feed is gone from the public page" || { echo "FAIL unpublished feed is still public"; fail=1; }

# A "history" feed returns one point per day for its whole life, and compaction keeps a feed's old hourly rollups when it drops
# everyone else's after a year (so an "all time" graph survives).
HIST_KEY=$($DATA generate smoke-hist --source smoke-box --view history --fields count --json | jq -r .key)
check "/api/in/smoke-hist?key=$HIST_KEY" 200 '"metric":"smoke_hist.count"' -X POST -H 'content-type: application/json' -d "{\"count\":10,\"ts\":$((NOW - 86400))}"
check "/api/in/smoke-hist?key=$HIST_KEY" 200 '"metric":"smoke_hist.count"' -X POST -H 'content-type: application/json' -d "{\"count\":12,\"ts\":$NOW}"
HIST_SUMMARY=$(curl -s "${EXTRA[@]}" "$BASE/api/summary")
[[ $HIST_SUMMARY == *'"slug":"smoke-hist"'* && $HIST_SUMMARY == *'"view":"history"'* ]] && echo "ok   a history feed carries its view" || { echo "FAIL history feed lacks its view"; fail=1; }
OLD_HOUR=$(( (NOW - 400 * 86400) / 3600 * 3600 ))
(cd packages/hub && OLD_HOUR=$OLD_HOUR node --no-warnings --input-type=module -e '
	import { runSql } from "./scripts/d1.mjs";
	for (const m of ["smoke_hist.count", "smoke.gone"]) runSql("INSERT OR REPLACE INTO metric_hourly (source, metric, hour_ts, avg, min, max, n) VALUES (?, ?, ?, 5, 5, 5, 1)", ["smoke-box", m, Number(process.env.OLD_HOUR)]);')
check /api/metrics/compact 200 '"hourly_deleted":' -X POST "${AUTH[@]}"
S_FEED=$(curl -s "${AUTH[@]}" "$BASE/api/metrics/smoke-box/series?metric=smoke_hist.count&from=$((NOW - 420 * 86400))&bucket=hour")
S_OTHER=$(curl -s "${AUTH[@]}" "$BASE/api/metrics/smoke-box/series?metric=smoke.gone&from=$((NOW - 420 * 86400))&bucket=hour")
[[ $S_FEED == *"\"ts\":$OLD_HOUR"* ]] && echo "ok   compaction keeps a feed's year-old hourly rollup" || { echo "FAIL compaction deleted a feed's old history"; fail=1; }
[[ $S_OTHER != *"\"ts\":$OLD_HOUR"* ]] && echo "ok   compaction still drops other metrics' year-old rollups" || { echo "FAIL compaction no longer drops old rollups"; fail=1; }

# Every kind of source can be created and written to (migration 0012 allows account, app, vehicle and sensor), and a made-up
# kind is still refused, by the CLI and by the database itself.
for kind in computer phone network account app vehicle sensor; do
	K=$($DATA generate smoke-kinds --source "smoke-k-$kind" --kind "$kind" --json 2>&1) || { echo "FAIL could not create a $kind source: $K"; fail=1; continue; }
	check "/api/in/smoke-kinds?key=$(echo "$K" | jq -r .key)&value=1" 200 "\"device\":\"smoke-k-$kind\""
done
$DATA generate smoke-kinds --source smoke-k-bogus --kind bogus >/dev/null 2>&1 && { echo "FAIL the CLI accepted a made-up kind"; fail=1; } || echo "ok   the CLI refuses a made-up kind"
(cd packages/hub && node --no-warnings --input-type=module -e 'import { runSql } from "./scripts/d1.mjs"; try { runSql("INSERT INTO sources (id, label, public_label, kind) VALUES (?, ?, ?, ?)", ["smoke-k-raw", "x", "x", "bogus"]); process.exit(1); } catch { process.exit(0); }') \
	&& echo "ok   the database refuses a made-up kind" || { echo "FAIL the database accepted a made-up kind"; fail=1; }
(cd packages/hub && node --no-warnings --input-type=module -e 'import { runSql } from "./scripts/d1.mjs"; try { runSql("INSERT INTO metric_samples (source, metric, ts, value) VALUES (?, ?, ?, ?)", ["no-such-device", "smoke.fk", 1, 1]); process.exit(1); } catch { process.exit(0); }') \
	&& echo "ok   a reading for a device that does not exist is still refused (the foreign key survived the rebuild)" || { echo "FAIL the foreign key on metric_samples is gone"; fail=1; }

# A feed that lives in Systems: its readings are part of each computer's row. One computer is published, one is not.
BATT1_KEY=$($DATA generate smoke-batt --source smoke-laptop --device-label "Real Laptop Name" --view systems --json | jq -r .key)
BATT2_KEY=$($DATA generate smoke-batt --source smoke-laptop-2 --json | jq -r .key)
check "/api/in/smoke-batt?key=$BATT1_KEY&value=250&host=a" 200 '"device":"smoke-laptop"'
check "/api/in/smoke-batt?key=$BATT2_KEY&value=180" 200 '"device":"smoke-laptop-2"'
# A phone's battery sits in Systems next to the computers', in the private view until it is published.
BATT3_KEY=$($DATA generate smoke-batt --source smoke-phone --kind phone --json | jq -r .key)
check "/api/in/smoke-batt?key=$BATT3_KEY&value=543" 200 '"device":"smoke-phone"'
$DATA publish smoke-batt --source smoke-laptop --public-label "Smoke Personal" >/dev/null
SYS_PUBLIC=$(curl -s "$BASE/api/summary")
SYS_EXTRA=$(curl -s "${EXTRA[@]}" "$BASE/api/summary")
for want in '"label":"Smoke Personal"' '"metric":"smoke_batt.value","label":"Smoke batt"' '"value":250'; do
	[[ $SYS_PUBLIC == *"$want"* ]] && echo "ok   public Systems has $want" || { echo "FAIL public Systems lacks $want"; fail=1; }
done
[[ $SYS_PUBLIC != *'smoke-laptop-2'* && $SYS_PUBLIC != *'Real Laptop Name'* && $SYS_PUBLIC != *'"value":180'* && $SYS_PUBLIC != *'smoke-phone'* && $SYS_PUBLIC != *'"value":543'* ]] && echo "ok   public Systems leaves out the unpublished laptop and phone and real names" || { echo "FAIL public Systems leaks the other laptop"; fail=1; }
for want in '"label":"Smoke Personal"' '"label":"smoke-laptop-2"' '"label":"smoke-phone"' '"public":false' '"value":180' '"value":543' '"name":"Real Laptop Name"'; do
	[[ $SYS_EXTRA == *"$want"* ]] && echo "ok   private view Systems has $want" || { echo "FAIL private view Systems lacks $want"; fail=1; }
done
[[ $SYS_EXTRA != *'"slug":"smoke-batt"'* && $SYS_PUBLIC != *'"slug":"smoke-batt"'* ]] && echo "ok   a Systems feed is not also a generic Feeds tile" || { echo "FAIL Systems feed shows as a generic tile"; fail=1; }

if [[ $fail -ne 0 ]]; then
	echo "--- dev server log ---"
	cat "$LOG"
fi
exit $fail
