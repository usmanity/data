import { db } from "./db.ts";
import { Hono } from "hono";
import { hashToken } from "./auth.ts";

// Feeds: a remote computer writes readings to a named data type with a key.
//
//   POST /api/in/<feed>?key=<key>      JSON body (an object, or an array of objects), or a form-encoded body
//   GET  /api/in/<feed>?key=<key>&cycles=312&host=macbook       the same thing as query-string fields
//
// The key can instead come in the X-Data-Key header or as a Bearer token (better than the URL for anything but quick
// jobs: URLs end up in logs). A key is an api_tokens row whose single scope is feed:<feed>:<device>. The DEVICE is
// therefore decided by the key, never by the payload: a reading can't claim to be from another computer. A string
// field called "host" (or anything else that isn't a number) is stored as a tag, so a key that ends up on two
// machines shows up as two hosts in `data list`.
//
// Each numeric field becomes the metric <prefix>.<field> for that device (so retention, series and the catalog all
// work), private until someone marks it public. Reading `ts` (unix seconds or ms, or an ISO date) is optional.
//
// Answers use 200 (stored), 400 (unreadable), 413 (too big) and 422 (readable but unusable: no such data type, no
// numbers). A missing, wrong or wrong-feed key is 401/403, which the Caddy gate turns into its bare 404.

const MAX_BODY_BYTES = 64 * 1024;
const MAX_RECORDS = 200;
const MAX_FIELDS_PER_RECORD = 40;
const MAX_FEED_FIELDS = 30; // a buggy client can't invent unlimited metrics
const MAX_TAG_VALUE = 120;
const MAX_TAGS_BYTES = 512;
const MAX_PAST_SECONDS = 30 * 24 * 3600;
const MAX_FUTURE_SECONDS = 10 * 60;
const RESERVED = new Set(["key", "ts", "time", "timestamp"]);
const FIELD = /^[a-z][a-z0-9_]{0,29}$/;
const SCOPE = /^feed:([a-z0-9-]+):([a-z][a-z0-9-]*)$/;

type Rejection = { field: string; reason: string };
type FeedRow = { slug: string; label: string; prefix: string; strict: number; fields: string; view: string | null; public_devices?: string };

export const ingest = new Hono();

const now = () => Math.floor(Date.now() / 1000);

function parseTs(v: unknown): number | null | undefined {
	if (v === undefined || v === null || v === "") return undefined;
	let n: number;
	if (typeof v === "number") n = v;
	else if (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim())) n = Number(v);
	else {
		const parsed = Date.parse(String(v));
		if (Number.isNaN(parsed)) return null;
		n = parsed / 1000;
	}
	if (!Number.isFinite(n)) return null;
	return Math.floor(n > 1e12 ? n / 1000 : n); // milliseconds are accepted too
}

ingest.all("/:feed", async (c) => {
	if (!["GET", "POST", "PUT"].includes(c.req.method)) return c.json({ error: "method_not_allowed" }, 405);
	const slug = c.req.param("feed");

	// 1. The key, and the device it is bound to.
	const key = c.req.query("key") ?? c.req.header("x-data-key") ??
		c.req.header("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
	if (!key) return c.json({ error: "unauthorized" }, 401);
	const token = await db().prepare("SELECT id, scopes FROM api_tokens WHERE token_hash = ? AND revoked_at IS NULL")
		.bind(await hashToken(key))
		.first<{ id: number; scopes: string }>();
	if (!token) return c.json({ error: "unauthorized" }, 401);
	const match = token.scopes.split(" ").map((s) => s.match(SCOPE)).find((m) => m && m[1] === slug);
	if (!match) return c.json({ error: "forbidden" }, 403);
	const device = match[2];

	// 2. The data type, and the device, must exist. The key is valid here, so a helpful answer is safe.
	const feed = await db().prepare("SELECT slug, label, prefix, strict, fields, view, public_devices FROM feeds WHERE slug = ?")
		.bind(slug)
		.first<FeedRow>();
	if (!feed) {
		return c.json({
			error: "unknown_data_type",
			message: `There is no data type "${slug}" (it was never created, or it was removed). Create it with: data generate ${slug} --source ${device}`,
		}, 422);
	}
	const known = await db().prepare("SELECT 1 AS x FROM sources WHERE id = ?").bind(device).first();
	if (!known) {
		return c.json({ error: "unknown_device", message: `This key is for device "${device}", which no longer exists.` }, 422);
	}

	// 3. Read the payload: query-string fields, then the body (JSON or form), body winning.
	const query: Record<string, string> = {};
	for (const [k, v] of new URL(c.req.url).searchParams) if (k !== "key") query[k] = v;
	let body: unknown;
	if (c.req.method !== "GET") {
		const text = await c.req.text().catch(() => null);
		if (text === null) return c.json({ error: "bad_body", message: "the body could not be read (too large, or the connection dropped)" }, 400);
		if (text.length > MAX_BODY_BYTES) return c.json({ error: "too_large", message: `body is over ${MAX_BODY_BYTES} bytes` }, 413);
		if (text.trim()) {
			if ((c.req.header("content-type") ?? "").includes("application/x-www-form-urlencoded")) {
				body = Object.fromEntries(new URLSearchParams(text));
			} else {
				try {
					body = JSON.parse(text);
				} catch {
					return c.json({ error: "bad_body", message: "the body must be JSON or form-encoded" }, 400);
				}
			}
		}
	}
	const asObject = (v: unknown) => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
	const raw: unknown[] = Array.isArray(body)
		? body
		: asObject(body)?.records && Array.isArray(asObject(body)!.records)
		? (asObject(body)!.records as unknown[])
		: body === undefined
		? [{}]
		: [body];
	if (raw.length === 0 || raw.length > MAX_RECORDS) {
		return c.json({ error: "bad_body", message: `send between 1 and ${MAX_RECORDS} records` }, 400);
	}

	// 4. Turn each record into readings (numeric fields) and tags (everything else that is a plain string).
	const declared: Record<string, { unit?: string | null }> = JSON.parse(feed.fields || "{}");
	const fields = { ...declared };
	const newFields: string[] = [];
	const rejected: Rejection[] = [];
	const reject = (field: string, reason: string) => {
		if (!rejected.some((r) => r.field === field && r.reason === reason)) rejected.push({ field, reason });
	};
	const readings: { metric: string; field: string; value: number; ts: number; tags: string | null }[] = [];
	const lastTags: Record<string, string> = {};
	const t = now();

	for (const item of raw) {
		const rec = { ...query, ...(asObject(item) ?? {}) };
		const ts = parseTs(rec.ts ?? rec.time ?? rec.timestamp);
		if (ts === null || (ts !== undefined && (ts < t - MAX_PAST_SECONDS || ts > t + MAX_FUTURE_SECONDS))) {
			reject("ts", "not a usable time (unix seconds or ms, or an ISO date, within the last 30 days)");
			continue;
		}
		const at = ts ?? t;
		const entries = Object.entries(rec).filter(([k]) => !RESERVED.has(k));
		if (entries.length > MAX_FIELDS_PER_RECORD) {
			reject("*", `a record can have at most ${MAX_FIELDS_PER_RECORD} fields`);
			continue;
		}
		const tags: Record<string, string> = {};
		const numbers: { field: string; value: number }[] = [];
		for (const [rawName, v] of entries) {
			const field = rawName.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
			if (!FIELD.test(field)) {
				reject(rawName, "field names are lowercase letters, digits and underscores, starting with a letter, up to 30 characters");
				continue;
			}
			if (v === null || v === undefined || v === "") continue;
			const number = typeof v === "number"
				? v
				: typeof v === "boolean"
				? (v ? 1 : 0)
				: typeof v === "string" && Number.isFinite(Number(v)) && v.trim() !== ""
				? Number(v)
				: null;
			if (number !== null && Number.isFinite(number)) {
				if (fields[field]) numbers.push({ field, value: number });
				else if (feed.strict) reject(rawName, `not a field of "${slug}" (it only takes: ${Object.keys(declared).join(", ")})`);
				else if (Object.keys(fields).length >= MAX_FEED_FIELDS) reject(rawName, `"${slug}" already has ${MAX_FEED_FIELDS} fields`);
				else {
					fields[field] = { unit: null };
					newFields.push(field);
					numbers.push({ field, value: number });
				}
			} else if (typeof v === "string") {
				if (declared[field]) reject(rawName, `"${field}" is a number field, got text`);
				else if (v.length > MAX_TAG_VALUE) reject(rawName, `text values are limited to ${MAX_TAG_VALUE} characters`);
				else tags[field] = v;
			} else {
				reject(rawName, "only numbers, true/false and short text are accepted (no nested values)");
			}
		}
		const tagJson = Object.keys(tags).length ? JSON.stringify(tags) : null;
		if (tagJson && new TextEncoder().encode(tagJson).length > MAX_TAGS_BYTES) {
			reject("*", `the text fields of one record are limited to ${MAX_TAGS_BYTES} bytes together`);
			continue;
		}
		Object.assign(lastTags, tags);
		for (const n of numbers) readings.push({ metric: `${feed.prefix}.${n.field}`, field: n.field, value: n.value, ts: at, tags: tagJson });
	}

	if (readings.length === 0) {
		return c.json({
			error: "no_data",
			message: `Nothing numeric to store for "${slug}". Send fields like {"${Object.keys(declared)[0] ?? "value"}": 123}.`,
			rejected,
		}, 422);
	}
	const tooLong = readings.find((r) => r.metric.length > 64);
	if (tooLong) return c.json({ error: "no_data", message: `"${tooLong.metric}" is longer than 64 characters`, rejected }, 422);

	// 5. Store. Same (device, metric, ts) overwrites, so a retried request never duplicates.
	const d = db();
	// A feed shown in Systems makes a new metric public from the start when this device is published, so a field the
	// feed learns later doesn't need a second step. Otherwise it is private until someone publishes it.
	const publishedHere = feed.view === "systems" && (JSON.parse(feed.public_devices || "[]") as string[]).includes(device);
	await d.batch([
		...[...new Map(readings.map((r) => [r.metric, r])).values()].map((r) =>
			d.prepare("INSERT OR IGNORE INTO metric_catalog (metric, label, unit, public) VALUES (?, ?, ?, ?)")
				.bind(r.metric, r.field === "value" ? feed.label : `${feed.label} · ${r.field.replace(/_/g, " ")}`, fields[r.field]?.unit ?? null, publishedHere ? 1 : 0)
		),
		...readings.map((r) =>
			d.prepare(
				`INSERT INTO metric_samples (source, metric, ts, value, unit, tags) VALUES (?, ?, ?, ?, ?, ?)
				 ON CONFLICT (source, metric, ts) DO UPDATE SET value = excluded.value, unit = excluded.unit, tags = excluded.tags`,
			).bind(device, r.metric, r.ts, r.value, fields[r.field]?.unit ?? null, r.tags)
		),
		d.prepare("UPDATE sources SET last_seen_at = MAX(COALESCE(last_seen_at, 0), ?) WHERE id = ?")
			.bind(Math.min(t, Math.max(...readings.map((r) => r.ts))), device),
		d.prepare("UPDATE feeds SET last_write_at = ?, fields = ? WHERE slug = ?").bind(t, JSON.stringify(fields), slug),
		d.prepare("UPDATE api_tokens SET last_used_at = unixepoch() WHERE id = ?").bind(token.id),
	]);

	return c.json({
		ok: true,
		feed: slug,
		device, // decided by the key
		stored: readings.map(({ metric, value, ts }) => ({ metric, value, ts })),
		tags: lastTags,
		new_fields: newFields,
		rejected,
		// Where it shows: a dedicated view if the page has one for this data type, otherwise the generic feed tile in
		// the private view. Nothing from a feed is public unless its metrics are marked public.
		view: feed.view ?? "generic (private view only)",
	});
});

export type FeedSummary = {
	slug: string;
	label: string;
	public: boolean; // at least one device is published, so the feed is on the public page
	view: string | null;
	last_write_at: number | null;
	devices: {
		id: string;
		public: boolean; // this device is published
		name: string; // the device's real name in the private view, its public_label on the public page
		seen_at: number | null; // when this device last wrote to the feed
		hosts: string[]; // hostnames reported alongside readings; private view only
		fields: { field: string; unit: string | null; latest: { value: number; at: number }; points: { ts: number; value: number }[] }[];
	}[];
};

// Days for the public daily line are the owner's, like step totals.
const FEED_TZ = "America/Los_Angeles";
const feedDay = new Intl.DateTimeFormat("en-CA", { timeZone: FEED_TZ, year: "numeric", month: "2-digit", day: "2-digit" });

// Feeds for the page. Public (extra = false): only the published devices of each feed, under their public_label, with no
// hostnames, and the line is one point per day (the day's last value) over 90 days, never hourly detail; a device with no
// readings yet and a feed with no published devices are left out. Private view (extra = true): every feed and every
// device (published or not), real names, hostnames, and 30 days of every point.
export async function feedsSummary(extra: boolean): Promise<FeedSummary[]> {
	const d = db();
	const { results: feeds } = await d.prepare(
		`SELECT slug, label, prefix, fields, view, public_devices, last_write_at FROM feeds
		 WHERE COALESCE(view, '') != 'systems' ${extra ? "" : "AND public_devices != '[]'"} ORDER BY created_at`,
	).all<FeedRow & { public_devices: string; last_write_at: number | null }>();
	if (feeds.length === 0) return [];
	const defaultSince = now() - (extra ? 30 : 90) * 24 * 3600;
	const { results: names } = await d.prepare("SELECT id, label, public_label FROM sources").all<{ id: string; label: string; public_label: string }>();
	const nameOf = new Map(names.map((n) => [n.id, extra ? n.label : n.public_label]));
	const out: FeedSummary[] = [];
	for (const f of feeds) {
		const like = `${f.prefix}.%`;
		// A "history" feed (a daily count you want to watch over years) returns its whole life, one point per day.
		const isHistory = f.view === "history";
		const since = isHistory ? 0 : defaultSince;
		const [pts, keys, hosts] = await d.batch<Record<string, unknown>>([
			d.prepare(
				`SELECT source, metric, ts, value FROM (
				   SELECT source, metric, ts, value FROM metric_samples WHERE metric LIKE ?1 AND ts >= ?2
				   UNION ALL SELECT source, metric, hour_ts, avg FROM metric_hourly WHERE metric LIKE ?1 AND hour_ts >= ?2
				 ) ORDER BY ts`,
			).bind(like, since),
			d.prepare("SELECT scopes FROM api_tokens WHERE revoked_at IS NULL AND scopes LIKE ?").bind(`feed:${f.slug}:%`),
			d.prepare(
				`SELECT source, json_extract(tags, '$.host') AS host FROM metric_samples
				 WHERE metric LIKE ? AND json_extract(tags, '$.host') IS NOT NULL GROUP BY source, host`,
			).bind(like),
		]);
		const units: Record<string, { unit?: string | null }> = JSON.parse(f.fields || "{}");
		const byDevice = new Map<string, Map<string, { ts: number; value: number }[]>>();
		for (const r of pts.results as { source: string; metric: string; ts: number; value: number }[]) {
			const fieldName = r.metric.slice(f.prefix.length + 1);
			const dev = byDevice.get(r.source) ?? new Map();
			dev.set(fieldName, [...(dev.get(fieldName) ?? []), { ts: r.ts, value: r.value }]);
			byDevice.set(r.source, dev);
		}
		// Devices that hold a live key appear even before their first reading.
		for (const k of keys.results as { scopes: string }[]) {
			const m = k.scopes.split(" ").map((s) => s.match(SCOPE)).find((x) => x && x[1] === f.slug);
			if (m && !byDevice.has(m[2])) byDevice.set(m[2], new Map());
		}
		const hostsOf = new Map<string, string[]>();
		if (extra) for (const h of hosts.results as { source: string; host: string }[]) hostsOf.set(h.source, [...(hostsOf.get(h.source) ?? []), h.host]);
		const published = new Set<string>(JSON.parse(f.public_devices || "[]"));
		let publicIndex = 0;
		const devices = [...byDevice.entries()]
			.filter(([id, fieldMap]) => extra || (published.has(id) && fieldMap.size > 0))
			.map(([id, fieldMap]) => {
				// the page gets a stable but meaningless id for a public device, never the real internal one
				const outId = extra ? id : `device-${++publicIndex}`;
				const fieldList = [...fieldMap.entries()].map(([field, points]) => {
					let line = points;
					if (!extra || isHistory) {
						// the day's last value: a public line has no more detail than one point a day, and a history feed IS one a day
						const perDay = new Map<string, { ts: number; value: number }>();
						for (const p of points) perDay.set(feedDay.format(new Date(p.ts * 1000)), p);
						line = [...perDay.values()].slice(-4000); // about eleven years of days
					} else if (points.length > 300) {
						line = points.filter((_, i) => i % Math.ceil(points.length / 300) === 0);
					}
					return { field, unit: units[field]?.unit ?? null, latest: { value: points.at(-1)!.value, at: points.at(-1)!.ts }, points: line };
				});
				// fields appear in the order the feed declares them (total before inbox, say); any learned later come after
				const declaredOrder = Object.keys(units);
				const rank = (f: string) => (declaredOrder.includes(f) ? declaredOrder.indexOf(f) : declaredOrder.length);
				fieldList.sort((a, b) => rank(a.field) - rank(b.field) || a.field.localeCompare(b.field));
				return {
					id: outId,
					public: published.has(id),
					name: nameOf.get(id) ?? id,
					seen_at: fieldList.length ? Math.max(...fieldList.map((x) => x.latest.at)) : null,
					hosts: hostsOf.get(id) ?? [],
					fields: fieldList,
				};
			});
		if (devices.length === 0) continue;
		devices.sort((a, b) => a.name.localeCompare(b.name)); // a stable order: "All accounts" comes before "Fastmail"
		out.push({
			slug: f.slug,
			label: f.label,
			public: devices.some((dev) => dev.public),
			view: f.view,
			last_write_at: f.last_write_at,
			devices,
		});
	}
	return out;
}
