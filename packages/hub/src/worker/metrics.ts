import { db } from "./db.ts";
import { Hono } from "hono";
import { requireScope } from "./auth.ts";

// Generic time series for devices and services (migrations/0004_metrics.sql).
//
//   POST /api/metrics/:source/samples   { samples: [{ metric, value, ts?, unit?, tags? }] }
//        scope metrics:write:<source> (a token can only write as its own source) or metrics:admin
//   GET  /api/metrics/sources           every source with last_seen_at                 (metrics:read or metrics:admin)
//   GET  /api/metrics/:source           latest value of each metric                    (metrics:read or metrics:admin)
//   GET  /api/metrics/:source/series?metric=&from=&to=&bucket=raw|hour                (metrics:read or metrics:admin)
//   POST /api/metrics/compact           roll raw samples older than 7 days into hourly rows,
//                                       drop hourly rows older than a year             (metrics:admin)
//
// Timestamps are unix seconds. Raw samples are idempotent on (source, metric, ts), so a client that
// retries a batch never creates duplicates.

const RAW_KEEP_SECONDS = 7 * 24 * 3600;
const HOURLY_KEEP_SECONDS = 365 * 24 * 3600;
const MAX_SAMPLES = 500;
const MAX_PAST_SECONDS = 30 * 24 * 3600; // late-arriving spool is fine, but not older than this
const MAX_FUTURE_SECONDS = 10 * 60; // tolerate clock drift
const MAX_TAGS_BYTES = 512;
const METRIC = /^[a-z][a-z0-9_.]{0,63}$/;
const SERIES_MAX_ROWS = 20_000;

export const metrics = new Hono();

const now = () => Math.floor(Date.now() / 1000);
const toInt = (v: string | undefined, fallback: number) => (v === undefined || v === "" ? fallback : Number(v));

async function sourceExists(id: string): Promise<boolean> {
	if (!/^[a-z][a-z0-9-]*$/.test(id)) return false;
	return (await db().prepare("SELECT 1 AS x FROM sources WHERE id = ?").bind(id).first()) !== null;
}

metrics.get("/sources", requireScope(["metrics:read", "metrics:admin"]), async (c) => {
	const { results } = await db().prepare(
		"SELECT id, label, public_label, kind, public, last_seen_at FROM sources ORDER BY sort, id",
	).all();
	return c.json({ sources: results });
});

metrics.post("/compact", requireScope("metrics:admin"), async (c) => {
	const cutoff = Math.floor((now() - RAW_KEEP_SECONDS) / 3600) * 3600;
	const dropBefore = now() - HOURLY_KEEP_SECONDS;
	// One batch = one transaction, so a sample is never counted in both tables. Hours that already have a
	// rollup (a late sample arrived after compaction) are merged by weight.
	const [rolled, removed, expired] = await db().batch([
		db().prepare(
			`INSERT INTO metric_hourly (source, metric, hour_ts, avg, min, max, n)
			 SELECT source, metric, ts / 3600 * 3600, AVG(value), MIN(value), MAX(value), COUNT(*)
			 FROM metric_samples WHERE ts < ? GROUP BY source, metric, ts / 3600 * 3600
			 ON CONFLICT (source, metric, hour_ts) DO UPDATE SET
			   avg = (avg * n + excluded.avg * excluded.n) / (n + excluded.n),
			   min = MIN(min, excluded.min),
			   max = MAX(max, excluded.max),
			   n = n + excluded.n`,
		).bind(cutoff),
		db().prepare("DELETE FROM metric_samples WHERE ts < ?").bind(cutoff),
		db().prepare("DELETE FROM metric_hourly WHERE hour_ts < ?").bind(dropBefore),
	]);
	return c.json({
		hours_written: rolled.meta.changes,
		raw_deleted: removed.meta.changes,
		hourly_deleted: expired.meta.changes,
	});
});

metrics.post(
	"/:source/samples",
	async (c, next) => {
		// Unknown sources 404 before auth, like any other bad path.
		if (!(await sourceExists(c.req.param("source")))) return c.json({ error: "not_found" }, 404);
		await next();
	},
	requireScope((c) => [`metrics:write:${c.req.param("source")}`, "metrics:admin"]),
	async (c) => {
		const source = c.req.param("source");
		const body = await c.req.json<{ samples?: unknown }>().catch(() => null);
		const samples = body?.samples;
		if (!Array.isArray(samples) || samples.length === 0 || samples.length > MAX_SAMPLES) {
			return c.json({ error: "bad_request", message: `expected { samples: [1..${MAX_SAMPLES}] }` }, 400);
		}

		const t = now();
		const rows: { metric: string; ts: number; value: number; unit: string | null; tags: string | null }[] = [];
		for (const [i, raw] of samples.entries()) {
			const s = raw as Record<string, unknown> | null;
			const ts = s?.ts === undefined ? t : s.ts;
			const tags = s?.tags === undefined || s.tags === null ? null : JSON.stringify(s.tags);
			const problem = typeof s?.metric !== "string" || !METRIC.test(s.metric)
				? "metric must match [a-z][a-z0-9_.]{0,63}"
				: typeof s.value !== "number" || !Number.isFinite(s.value)
				? "value must be a finite number"
				: typeof ts !== "number" || !Number.isInteger(ts) || ts < t - MAX_PAST_SECONDS || ts > t + MAX_FUTURE_SECONDS
				? "ts must be integer unix seconds within the last 30 days"
				: s.unit !== undefined && s.unit !== null && (typeof s.unit !== "string" || s.unit.length > 16)
				? "unit must be a short string"
				: tags !== null && (typeof s.tags !== "object" || new TextEncoder().encode(tags).length > MAX_TAGS_BYTES)
				? `tags must be an object under ${MAX_TAGS_BYTES} bytes`
				: null;
			if (problem) return c.json({ error: "bad_sample", index: i, message: problem }, 400);
			rows.push({
				metric: s!.metric as string,
				ts: ts as number,
				value: s!.value as number,
				unit: (s!.unit as string | null | undefined) ?? null,
				tags,
			});
		}

		const d = db();
		await d.batch([
			// New metrics start out private; making one public is a deliberate edit to metric_catalog.
			...[...new Map(rows.map((r) => [r.metric, r])).values()].map((r) =>
				d.prepare("INSERT OR IGNORE INTO metric_catalog (metric, label, unit) VALUES (?, ?, ?)")
					.bind(r.metric, r.metric, r.unit)
			),
			...rows.map((r) =>
				d.prepare(
					`INSERT INTO metric_samples (source, metric, ts, value, unit, tags) VALUES (?, ?, ?, ?, ?, ?)
					 ON CONFLICT (source, metric, ts) DO UPDATE SET value = excluded.value, unit = excluded.unit, tags = excluded.tags`,
				).bind(source, r.metric, r.ts, r.value, r.unit, r.tags)
			),
			d.prepare("UPDATE sources SET last_seen_at = MAX(COALESCE(last_seen_at, 0), ?) WHERE id = ?")
				.bind(Math.min(t, Math.max(...rows.map((r) => r.ts))), source),
		]);
		return c.json({ accepted: rows.length });
	},
);

metrics.get("/:source", requireScope(["metrics:read", "metrics:admin"]), async (c) => {
	const source = c.req.param("source");
	const info = await db().prepare("SELECT id, label, public_label, kind, last_seen_at FROM sources WHERE id = ?")
		.bind(source).first();
	if (!info) return c.json({ error: "not_found" }, 404);
	const { results } = await db().prepare(
		`SELECT s.metric, COALESCE(c.label, s.metric) AS label, s.value, s.unit, s.ts, COALESCE(c.public, 0) AS public
		 FROM metric_samples s LEFT JOIN metric_catalog c ON c.metric = s.metric
		 WHERE s.source = ? AND s.ts = (SELECT MAX(ts) FROM metric_samples WHERE source = s.source AND metric = s.metric)
		 ORDER BY COALESCE(c.sort, 100), s.metric`,
	).bind(source).all();
	return c.json({ source: info, metrics: results });
});

metrics.get("/:source/series", requireScope(["metrics:read", "metrics:admin"]), async (c) => {
	const source = c.req.param("source");
	const metric = c.req.query("metric") ?? "";
	if (!METRIC.test(metric)) return c.json({ error: "bad_metric" }, 400);
	if (!(await sourceExists(source))) return c.json({ error: "not_found" }, 404);

	const to = toInt(c.req.query("to"), now());
	const from = toInt(c.req.query("from"), to - 24 * 3600);
	if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) return c.json({ error: "bad_range" }, 400);
	const bucket = c.req.query("bucket") ?? (to - from > 2 * 24 * 3600 ? "hour" : "raw");
	if (bucket !== "raw" && bucket !== "hour") return c.json({ error: "bad_bucket" }, 400);

	let points;
	if (bucket === "raw") {
		({ results: points } = await db().prepare(
			"SELECT ts, value FROM metric_samples WHERE source = ? AND metric = ? AND ts BETWEEN ? AND ? ORDER BY ts LIMIT ?",
		).bind(source, metric, from, to, SERIES_MAX_ROWS).all());
	} else {
		// Rolled-up hours win; raw samples fill the recent hours that haven't been rolled up yet.
		({ results: points } = await db().prepare(
			`SELECT hour_ts AS ts, avg AS value, min, max FROM metric_hourly
			 WHERE source = ?1 AND metric = ?2 AND hour_ts BETWEEN ?3 AND ?4
			 UNION ALL
			 SELECT ts / 3600 * 3600, AVG(value), MIN(value), MAX(value) FROM metric_samples
			 WHERE source = ?1 AND metric = ?2 AND ts BETWEEN ?3 AND ?4
			   AND ts / 3600 * 3600 NOT IN (SELECT hour_ts FROM metric_hourly WHERE source = ?1 AND metric = ?2)
			 GROUP BY ts / 3600 * 3600
			 ORDER BY ts LIMIT ?5`,
		).bind(source, metric, from, to, SERIES_MAX_ROWS).all());
	}
	return c.json({ source, metric, bucket, from, to, points });
});

// For the homepage: the public metrics of each public source, plus the last 24 hours as hourly averages
// for a sparkline. Only metrics flagged public in metric_catalog appear, and sources go out under their
// public_label.
export type PublicSource = {
	public_label: string;
	kind: "computer" | "phone" | "network";
	seen_at: number | null;
	metrics: { metric: string; label: string; unit: string | null; value: number; ts: number; history: number[] }[];
	// With `extra`: the real name and every latest reading that is not public.
	extra?: { name: string; readings: { metric: string; label: string; unit: string | null; value: number; at: number }[] };
};

export async function publicSources(extra = false): Promise<PublicSource[]> {
	const d = db();
	const dayAgo = now() - 24 * 3600;
	const [latest, history, srcs] = await d.batch<Record<string, unknown>>([
		d.prepare(
			`SELECT s.source, s.metric, c.label, c.unit, s.value, s.ts
			 FROM metric_samples s
			 JOIN metric_catalog c ON c.metric = s.metric AND c.public = 1
			 JOIN sources r ON r.id = s.source AND r.public = 1
			 WHERE s.ts = (SELECT MAX(ts) FROM metric_samples WHERE source = s.source AND metric = s.metric)
			 ORDER BY c.sort, s.metric`,
		),
		d.prepare(
			`SELECT s.source, s.metric, s.ts / 3600 * 3600 AS hour, AVG(s.value) AS value
			 FROM metric_samples s
			 JOIN metric_catalog c ON c.metric = s.metric AND c.public = 1
			 JOIN sources r ON r.id = s.source AND r.public = 1
			 WHERE s.ts >= ? GROUP BY s.source, s.metric, hour ORDER BY hour`,
		).bind(dayAgo),
		d.prepare("SELECT id, label, public_label, kind, last_seen_at FROM sources WHERE public = 1 ORDER BY sort, id"),
	]);

	const hist = new Map<string, number[]>();
	for (const h of history.results as { source: string; metric: string; value: number }[]) {
		const key = `${h.source}\0${h.metric}`;
		hist.set(key, [...(hist.get(key) ?? []), Math.round(h.value * 10) / 10]);
	}
	const bySource = new Map<string, PublicSource["metrics"]>();
	for (const r of latest.results as { source: string; metric: string; label: string; unit: string | null; value: number; ts: number }[]) {
		bySource.set(r.source, [
			...(bySource.get(r.source) ?? []),
			{
				metric: r.metric,
				label: r.label,
				unit: r.unit,
				value: Math.round(r.value * 10) / 10,
				ts: r.ts,
				history: hist.get(`${r.source}\0${r.metric}`) ?? [],
			},
		]);
	}
	// The private view also gets each device's real name and every latest reading that is not public.
	const privateBySource = new Map<string, NonNullable<PublicSource["extra"]>["readings"]>();
	if (extra) {
		const { results } = await d.prepare(
			`SELECT s.source, s.metric, COALESCE(c.label, s.metric) AS label, s.unit, s.value, s.ts AS at
			 FROM metric_samples s LEFT JOIN metric_catalog c ON c.metric = s.metric
			 WHERE COALESCE(c.public, 0) = 0
			   AND s.ts = (SELECT MAX(ts) FROM metric_samples WHERE source = s.source AND metric = s.metric)
			 ORDER BY s.source, COALESCE(c.sort, 100), s.metric`,
		).all<{ source: string; metric: string; label: string; unit: string | null; value: number; at: number }>();
		for (const r of results) {
			privateBySource.set(r.source, [
				...(privateBySource.get(r.source) ?? []),
				{ metric: r.metric, label: r.label, unit: r.unit, value: Math.round(r.value * 100) / 100, at: r.at },
			]);
		}
	}
	return (srcs.results as { id: string; label: string; public_label: string; kind: PublicSource["kind"]; last_seen_at: number | null }[])
		.filter((s) => bySource.has(s.id))
		.map((s) => {
			const shown = bySource.get(s.id)!;
			// When the newest reading on the card was taken, not when the device last checked in: the home
			// network checks in every 5 minutes but its speed test only runs daily.
			return {
				public_label: s.public_label,
				kind: s.kind,
				seen_at: Math.max(...shown.map((m) => m.ts)),
				metrics: shown,
				...(extra ? { extra: { name: s.label, readings: privateBySource.get(s.id) ?? [] } } : {}),
			};
		});
}

type Pt = { ts: number; value: number };
export type HealthSummary = {
	updated_at: number;
	resting_hr: { bpm: number; at: number } | null; // health.resting_hr_bpm, once the phone sends it
	heart_rate: { bpm: number; at: number } | null; // the latest hourly average heart rate
	steps: Pt[] | null; // per hour, last 30 days
	active_kcal: Pt[] | null; // per hour, last 30 days
	sleep: Pt[] | null; // seconds asleep per night, ts = when the night ended, last 30 days
	screen: {
		total: Pt[];
		apps: { name: string; points: Pt[] }[];
	} | null;
};

// What the iPhone app reports (source "iphone"): health.resting_hr_bpm, health.heart_rate_bpm (hourly average),
// health.steps and health.active_energy_kcal (per hour), health.sleep_asleep_s (per night), screen.total_s as seconds
// per hour, and one metric per app, screen.app.<id>, also seconds per hour, with the display name in the sample's
// tags ({"name":"Safari"}). Returns null until the phone has reported any of it.
export async function healthSummary(): Promise<HealthSummary | null> {
	const d = db();
	const since30 = now() - 30 * 24 * 3600;
	const since48 = now() - 48 * 3600;
	// Rolled-up hours (after a week) and raw samples read the same way; ts is a point's time.
	const both = (metric: string) =>
		`SELECT ts, value FROM metric_samples WHERE source = 'iphone' AND metric = '${metric}' AND ts >= ?1
		 UNION ALL SELECT hour_ts, avg FROM metric_hourly WHERE source = 'iphone' AND metric = '${metric}' AND hour_ts >= ?1`;
	const latest = (metric: string) => d.prepare(`SELECT ts, value FROM (${both(metric)}) ORDER BY ts DESC LIMIT 1`).bind(0);
	const series = (metric: string) => d.prepare(`SELECT ts, value FROM (${both(metric)}) ORDER BY ts`).bind(since30);
	const [resting, heart, steps, kcal, sleep, total, apps] = await d.batch<Record<string, unknown>>([
		latest("health.resting_hr_bpm"),
		latest("health.heart_rate_bpm"),
		series("health.steps"),
		series("health.active_energy_kcal"),
		series("health.sleep_asleep_s"),
		series("screen.total_s"),
		d.prepare(
			`SELECT metric, ts, value, json_extract(tags, '$.name') AS name FROM metric_samples
			 WHERE source = 'iphone' AND metric LIKE 'screen.app.%' AND ts >= ? ORDER BY ts`,
		).bind(since48),
	]);

	const one = (r: D1Result<Record<string, unknown>>) => (r.results as Pt[])[0];
	const pts = (r: D1Result<Record<string, unknown>>) => {
		const rows = r.results as Pt[];
		return rows.length ? rows : null;
	};
	const restingRow = one(resting);
	const heartRow = one(heart);
	const totalPoints = (total.results as Pt[]) ?? [];
	const byApp = new Map<string, { name: string; points: Pt[] }>();
	for (const r of apps.results as { metric: string; ts: number; value: number; name: string | null }[]) {
		const entry = byApp.get(r.metric) ?? {
			// Without a name tag, make one from the metric: screen.app.com.burbn.instagram -> "Instagram"
			name: r.metric.split(".").at(-1)!.replace(/[_-]+/g, " ").replace(/^./, (c) => c.toUpperCase()),
			points: [],
		};
		if (r.name) entry.name = r.name;
		entry.points.push({ ts: r.ts, value: r.value });
		byApp.set(r.metric, entry);
	}
	// Bound the payload: the heaviest 40 apps are plenty for a top 3.
	const appList = [...byApp.values()]
		.sort((a, b) => b.points.reduce((x, p) => x + p.value, 0) - a.points.reduce((x, p) => x + p.value, 0))
		.slice(0, 40);

	const result: HealthSummary = {
		updated_at: 0,
		resting_hr: restingRow ? { bpm: Math.round(restingRow.value * 10) / 10, at: restingRow.ts } : null,
		heart_rate: heartRow ? { bpm: Math.round(heartRow.value * 10) / 10, at: heartRow.ts } : null,
		steps: pts(steps),
		active_kcal: pts(kcal),
		sleep: pts(sleep),
		screen: totalPoints.length || appList.length ? { total: totalPoints, apps: appList } : null,
	};
	const newest = [
		result.resting_hr?.at, result.heart_rate?.at, result.steps?.at(-1)?.ts, result.active_kcal?.at(-1)?.ts,
		result.sleep?.at(-1)?.ts, totalPoints.at(-1)?.ts, ...appList.map((a) => a.points.at(-1)?.ts),
	].filter((t): t is number => typeof t === "number");
	if (newest.length === 0) return null;
	result.updated_at = Math.max(...newest);
	return result;
}
