#!/usr/bin/env node
// `data`: manage feeds, the named data types a remote computer writes to with a key. Runs on abbey against the hub's
// database (the `data` wrapper in ~/.local/bin points HUB_STATE_DIR at it).
//
//   data generate <feed> --source <device> [--label "Battery cycles"] [--fields cycles,health_pct:%] [--kind computer]
//                        [--device-label "Work MacBook"] [--rotate] [--out file] [--json]
//   data list
//   data revoke <feed> [--source <device>]
//   data view <feed> <systems|history|none>               where the data type shows: systems = as readings in each computer's
//                                                 Systems row; none = the generic Feeds tile
//   data publish <feed> --source <device> [--public-label "Personal laptop"]
//   data unpublish <feed> [--source <device>]
//
// Everything is private until a device is published. The public page shows only published devices, under their public
// label (never the real name or hostname); the private view (?extra) shows every device.
//
// A key is bound to ONE device: whatever a key writes is stored as that device, so you can tell for sure which computer
// a reading came from. Make one key per computer. Without --fields the feed learns its numeric fields from what the
// first writes send; with --fields only those are stored.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { localDatabaseFile } from "./d1.mjs";

// What a source (device) can be; the same list is the CHECK on sources.kind (migration 0012).
const KINDS = ["computer", "phone", "network", "account", "app", "vehicle", "sensor"];
const BASE = (process.env.DATA_INGEST_BASE ?? "https://abbey.usmanity.com/data/api/in").replace(/\/$/, "");
const [command, ...rest] = process.argv.slice(2);
const flags = {};
const positional = [];
for (let i = 0; i < rest.length; i++) {
	if (rest[i].startsWith("--")) {
		const name = rest[i].slice(2);
		const next = rest[i + 1];
		if (next === undefined || next.startsWith("--")) flags[name] = true;
		else { flags[name] = next; i++; }
	} else positional.push(rest[i]);
}

const die = (msg) => { console.error(`data: ${msg}`); process.exit(1); };
const slugOf = (s) => String(s).trim().toLowerCase().replace(/[\s_]+/g, "-");
const SLUG = /^[a-z][a-z0-9-]{1,31}$/;
const DEVICE = /^[a-z][a-z0-9-]{0,29}$/;
const FIELD = /^[a-z][a-z0-9_]{0,29}$/;
const titleCase = (slug) => slug.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase());
const mask = (key) => `${key.slice(0, 7)}…${key.slice(-3)}`;

const help = () => console.log(`usage:
  data generate <feed> --source <device> [--label TEXT] [--fields a,b:unit] [--kind computer|phone|network|account|app|vehicle|sensor]
                       [--device-label TEXT] [--view systems] [--rotate] [--out FILE] [--json]
  data list
  data revoke <feed> [--source <device>]
  data view <feed> <systems|history|none>
  data publish <feed> --source <device> [--public-label TEXT]
  data unpublish <feed> [--source <device>]
  data limits
  data stale <metric> <15m|36h|2d|never>      how long a reading stays known (never: always shows its last value)
  data offline <source> <15m|36h|2d|never>    how long a device may stay silent before it shows as offline`);

if (!command || command === "help" || flags.help) { help(); process.exit(command ? 0 : 1); }
const db = new DatabaseSync(localDatabaseFile());
db.exec("PRAGMA foreign_keys = ON");

if (command === "generate") {
	const slug = slugOf(positional[0] ?? "");
	if (!SLUG.test(slug)) die(`feed name must be 2-32 lowercase letters, digits or dashes, starting with a letter (got "${positional[0] ?? ""}")`);
	if (!flags.source || flags.source === true) {
		const known = db.prepare("SELECT id FROM sources ORDER BY id").all().map((r) => r.id).join(", ");
		die(`--source <device> is required, so every reading is tied to a computer. Existing devices: ${known || "(none)"}. A new name creates a device.`);
	}
	const device = slugOf(flags.source);
	if (!DEVICE.test(device)) die(`device must be lowercase letters, digits or dashes, starting with a letter (got "${flags.source}")`);

	// declared fields: "cycles,health_pct:%"
	let declared = null;
	if (typeof flags.fields === "string") {
		declared = {};
		for (const part of flags.fields.split(",").map((p) => p.trim()).filter(Boolean)) {
			const [name, unit] = part.split(":");
			if (!FIELD.test(name)) die(`field "${name}": lowercase letters, digits and underscores, starting with a letter, up to 30 characters`);
			declared[name] = { unit: unit || null };
		}
	}

	db.exec("BEGIN");
	try {
		const notes = [];
		if (!db.prepare("SELECT 1 FROM sources WHERE id = ?").get(device)) {
			const kind = flags.kind ?? "computer";
			if (!KINDS.includes(kind)) die(`--kind must be one of: ${KINDS.join(", ")}`);
			// public_label stays generic: a device only ever appears publicly under it, and only if its metrics are made public.
			db.prepare("INSERT INTO sources (id, label, public_label, kind, public) VALUES (?, ?, ?, ?, 0)")
				.run(device, typeof flags["device-label"] === "string" ? flags["device-label"] : device, titleCase(kind), kind);
			notes.push(`created device "${device}" (${kind}), kept out of the public page`);
		}
		const existing = db.prepare("SELECT slug FROM feeds WHERE slug = ?").get(slug);
		if (!existing) {
			if (flags.view && !["systems", "history"].includes(flags.view)) die(`--view must be "systems" or "history" (or leave it out for the generic tile)`);
			db.prepare("INSERT INTO feeds (slug, label, prefix, strict, fields, view) VALUES (?, ?, ?, ?, ?, ?)")
				.run(slug, typeof flags.label === "string" ? flags.label : titleCase(slug), slug.replace(/-/g, "_"), declared ? 1 : 0, JSON.stringify(declared ?? {}), typeof flags.view === "string" ? flags.view : null);
			notes.push(`created data type "${slug}"${declared ? ` with fields: ${Object.keys(declared).join(", ")}` : " (it will learn its fields from the first writes)"}`);
		} else if (declared) {
			notes.push(`data type "${slug}" already exists; --fields ignored`);
		}

		const name = `feed-${slug}-${device}`;
		const live = db.prepare("SELECT id FROM api_tokens WHERE name = ? AND revoked_at IS NULL").get(name);
		if (live && !flags.rotate) die(`"${device}" already has a key for "${slug}". Use --rotate to replace it, or "data revoke ${slug} --source ${device}".`);
		if (live) {
			db.prepare("UPDATE api_tokens SET revoked_at = unixepoch(), name = name || '.revoked.' || unixepoch() WHERE id = ?").run(live.id);
			notes.push("the previous key for this device is revoked");
		}
		const key = `dk_${randomBytes(24).toString("base64url")}`;
		db.prepare("INSERT INTO api_tokens (name, token_hash, scopes) VALUES (?, ?, ?)")
			.run(name, createHash("sha256").update(key).digest("hex"), `feed:${slug}:${device}`);
		db.exec("COMMIT");

		const url = `${BASE}/${slug}?key=${key}`;
		const body = `${JSON.stringify({ [Object.keys(declared ?? {})[0] ?? "value"]: 123, host: "HOSTNAME" })}`;
		const text = (k) => `Feed "${slug}", device "${device}"
Every reading sent with this key is stored as device "${device}". Use a separate key for each computer.

From that computer (POST, JSON body):
  curl -fsS -X POST '${BASE}/${slug}?key=${k}' -H 'content-type: application/json' -d '${body.replace("HOSTNAME", "'\"$(hostname)\"'")}'

As a link, fields in the query string:
  ${BASE}/${slug}?key=${k}&${Object.keys(declared ?? {})[0] ?? "value"}=123&host=${device}

Key in a header instead of the URL (URLs end up in logs):
  curl -fsS -X POST '${BASE}/${slug}' -H 'x-data-key: ${k}' -d '${JSON.stringify({ [Object.keys(declared ?? {})[0] ?? "value"]: 123 })}'
`;
		if (flags.json) {
			console.log(JSON.stringify({ feed: slug, device, key, url, notes }));
		} else {
			for (const n of notes) console.log(`- ${n}`);
			if (typeof flags.out === "string") {
				mkdirSync(dirname(flags.out), { recursive: true });
				writeFileSync(flags.out, text(key), { mode: 0o600 });
				console.log(`\n${text(mask(key))}\nThe full URL and key are in ${flags.out} (readable only by you).`);
			} else {
				console.log(`\n${text(key)}\nThe key is shown only now. Lose it and you make a new one with --rotate.`);
			}
		}
	} catch (err) {
		try { db.exec("ROLLBACK"); } catch {}
		throw err;
	}
} else if (command === "list") {
	const feeds = db.prepare("SELECT slug, label, prefix, strict, fields, view, created_at, last_write_at FROM feeds ORDER BY created_at").all();
	if (!feeds.length) { console.log('No feeds yet. Make one with: data generate battery-cycles --source <device>'); process.exit(0); }
	const when = (t) => (t ? new Date(t * 1000).toLocaleString() : "never");
	for (const f of feeds) {
		console.log(`${f.slug}  "${f.label}"  ${f.strict ? "declared fields only" : "learns fields"}  last write: ${when(f.last_write_at)}`);
		const pub = JSON.parse(db.prepare("SELECT public_devices FROM feeds WHERE slug = ?").get(f.slug).public_devices || "[]");
		console.log(`  fields: ${Object.keys(JSON.parse(f.fields)).join(", ") || "(none yet)"}   view: ${f.view ?? "generic Feeds tile"}   published devices: ${pub.join(", ") || "none (private)"}`);
		const keys = db.prepare("SELECT name, scopes, last_used_at, revoked_at FROM api_tokens WHERE scopes LIKE ? AND name NOT LIKE '%.revoked.%' ORDER BY id").all(`feed:${f.slug}:%`);
		if (!keys.length) console.log("  (no keys)");
		for (const k of keys) {
			const device = k.scopes.split(":")[2];
			const hosts = db.prepare("SELECT json_extract(tags, '$.host') AS host, COUNT(*) AS n FROM metric_samples WHERE source = ? AND metric LIKE ? AND json_extract(tags, '$.host') IS NOT NULL GROUP BY host")
				.all(device, `${f.prefix}.%`);
			const warn = hosts.length > 1 ? `   !! reported from ${hosts.length} different hostnames: this key may be on more than one computer` : "";
			console.log(`  device ${device.padEnd(14)} ${pub.includes(device) ? "PUBLIC " : "private"}  key last used: ${when(k.last_used_at)}${k.revoked_at ? "  REVOKED" : ""}${hosts.length ? `   hosts seen: ${hosts.map((h) => h.host).join(", ")}` : ""}${warn}`);
		}
	}
} else if (command === "revoke") {
	const slug = slugOf(positional[0] ?? "");
	if (!slug) die("usage: data revoke <feed> [--source <device>]");
	const rows = db.prepare("SELECT id, scopes FROM api_tokens WHERE scopes LIKE ? AND revoked_at IS NULL").all(
		`feed:${slug}:${flags.source && flags.source !== true ? slugOf(flags.source) : "%"}`,
	);
	if (!rows.length) die(`no live keys for "${slug}"${flags.source ? ` on "${flags.source}"` : ""}`);
	for (const r of rows) db.prepare("UPDATE api_tokens SET revoked_at = unixepoch(), name = name || '.revoked.' || unixepoch() WHERE id = ?").run(r.id);
	console.log(`revoked ${rows.length} key(s) for "${slug}". The data already stored is kept.`);
} else if (command === "view") {
	const slug = slugOf(positional[0] ?? "");
	const view = positional[1];
	if (!slug || !["systems", "history", "none"].includes(view ?? "")) die("usage: data view <feed> <systems|history|none>");
	if (!db.prepare("SELECT 1 FROM feeds WHERE slug = ?").get(slug)) die(`no data type "${slug}"`);
	db.prepare("UPDATE feeds SET view = ? WHERE slug = ?").run(view === "none" ? null : view, slug);
	console.log(view === "systems"
		? `"${slug}" now shows as readings in each computer's Systems row (no generic Feeds tile).`
		: view === "history"
		? `"${slug}" now shows as a headline per device with a range graph (7 days, 3 months, all time); its history is kept forever.`
		: `"${slug}" now shows as the generic Feeds tile.`);
} else if (command === "publish" || command === "unpublish") {
	const slug = slugOf(positional[0] ?? "");
	const feed = slug && db.prepare("SELECT slug, label, prefix, fields, view, public_devices FROM feeds WHERE slug = ?").get(slug);
	if (!feed) die(`no data type "${slug}"`);
	const device = flags.source && flags.source !== true ? slugOf(flags.source) : null;
	let list = JSON.parse(feed.public_devices || "[]");
	if (command === "publish") {
		if (!device) die("usage: data publish <feed> --source <device> [--public-label TEXT]");
		if (!db.prepare("SELECT 1 FROM sources WHERE id = ?").get(device)) die(`no device "${device}"`);
		if (!list.includes(device)) list.push(device);
	} else {
		list = device ? list.filter((d) => d !== device) : [];
	}
	db.exec("BEGIN");
	db.prepare("UPDATE feeds SET public_devices = ? WHERE slug = ?").run(JSON.stringify(list), slug);
	const fields = Object.keys(JSON.parse(feed.fields));
	if (feed.view === "systems") {
		// In Systems the readings are ordinary public metrics of a public device: the metric's catalog row says which
		// readings show, and the device must be public. (The catalog flag is per metric, so a device that is NOT public
		// stays out of the public page whatever the metric says.)
		const anyPublic = list.length > 0;
		for (const f of fields) {
			const metric = `${feed.prefix}.${f}`;
			const label = f === "value" ? feed.label : `${feed.label} · ${f.replace(/_/g, " ")}`;
			db.prepare("INSERT INTO metric_catalog (metric, label, unit, public) VALUES (?, ?, ?, ?) ON CONFLICT (metric) DO UPDATE SET label = excluded.label, public = excluded.public")
				.run(metric, label, JSON.parse(feed.fields)[f]?.unit ?? null, anyPublic ? 1 : 0);
		}
		if (command === "publish") {
			db.prepare("UPDATE sources SET public = 1 WHERE id = ?").run(device);
			if (typeof flags["public-label"] === "string") db.prepare("UPDATE sources SET public_label = ? WHERE id = ?").run(flags["public-label"], device);
		}
	} else if (command === "publish" && typeof flags["public-label"] === "string") {
		db.prepare("UPDATE sources SET public_label = ? WHERE id = ?").run(flags["public-label"], device);
	}
	db.exec("COMMIT");
	const where = feed.view === "systems" ? "in the public Systems card" : "as a public Feeds tile";
	const pl = db.prepare("SELECT public_label FROM sources WHERE id = ?").get(device ?? "");
	console.log(command === "publish"
		? `"${slug}" from device "${device}" is public ${where}, shown as "${pl?.public_label}". The page lists a device once it has a reading.`
		: `${device ? `device "${device}"` : "all devices"} of "${slug}" ${device ? "is" : "are"} private again.`);
	if (command === "publish" && fields.length === 0) console.log("(The feed has no fields yet: a reading sent later is made public automatically for a published device.)");
} else if (command === "limits") {
	const fmt = (s) => (s === null ? "never" : s % 86400 === 0 ? `${s / 86400}d` : s % 3600 === 0 ? `${s / 3600}h` : s % 60 === 0 ? `${s / 60}m` : `${s}s`);
	console.log("devices (offline after silence of):");
	for (const s of db.prepare("SELECT id, kind, offline_after_s FROM sources ORDER BY sort, id").all()) console.log(`  ${s.id.padEnd(16)} ${s.kind.padEnd(9)} ${fmt(s.offline_after_s)}`);
	console.log("readings (unknown after):");
	for (const m of db.prepare("SELECT metric, stale_after_s FROM metric_catalog WHERE stale_after_s IS NOT NULL ORDER BY metric").all()) console.log(`  ${m.metric.padEnd(28)} ${fmt(m.stale_after_s)}`);
	console.log("(every other reading never goes unknown)");
} else if (command === "stale" || command === "offline") {
	const [name, span] = positional;
	const usage = `usage: data ${command} <${command === "stale" ? "metric" : "source"}> <15m|36h|2d|never>`;
	if (!name || !span) die(usage);
	const m = /^(\d+)([smhd])$/.exec(span);
	const seconds = span === "never" ? null : m ? Number(m[1]) * { s: 1, m: 60, h: 3600, d: 86400 }[m[2]] : die(usage);
	if (seconds !== null && seconds < 60) die("the shortest limit is 1m");
	const table = command === "stale" ? "metric_catalog" : "sources";
	const key = command === "stale" ? "metric" : "id";
	const column = command === "stale" ? "stale_after_s" : "offline_after_s";
	const result = db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${key} = ?`).run(seconds, name);
	if (!result.changes) die(`no ${command === "stale" ? "metric" : "device"} "${name}"`);
	console.log(seconds === null
		? `${name}: ${command === "stale" ? "always shows its last value" : "is never shown as offline"}.`
		: `${name}: ${command === "stale" ? "unknown after" : "offline after"} ${span} of silence.`);
} else {
	die(`unknown command "${command}". Try: data help`);
}
