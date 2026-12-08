#!/usr/bin/env node
// `data`: manage feeds, the named data types a remote computer writes to with a key. Runs on abbey against the hub's
// database (the `data` wrapper in ~/.local/bin points HUB_STATE_DIR at it).
//
//   data generate <feed> --source <device> [--label "Battery cycles"] [--fields cycles,health_pct:%] [--kind computer]
//                        [--device-label "Work MacBook"] [--rotate] [--out file] [--json]
//   data list
//   data revoke <feed> [--source <device>]
//
// A key is bound to ONE device: whatever a key writes is stored as that device, so you can tell for sure which computer
// a reading came from. Make one key per computer. Without --fields the feed learns its numeric fields from what the
// first writes send; with --fields only those are stored.
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { localDatabaseFile } from "./d1.mjs";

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
  data generate <feed> --source <device> [--label TEXT] [--fields a,b:unit] [--kind computer|phone|network]
                       [--device-label TEXT] [--rotate] [--out FILE] [--json]
  data list
  data revoke <feed> [--source <device>]`);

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
			if (!["computer", "phone", "network"].includes(kind)) die(`--kind must be computer, phone or network`);
			// public_label stays generic: a device only ever appears publicly under it, and only if its metrics are made public.
			db.prepare("INSERT INTO sources (id, label, public_label, kind, public) VALUES (?, ?, ?, ?, 0)")
				.run(device, typeof flags["device-label"] === "string" ? flags["device-label"] : device, titleCase(kind), kind);
			notes.push(`created device "${device}" (${kind}), kept out of the public page`);
		}
		const existing = db.prepare("SELECT slug FROM feeds WHERE slug = ?").get(slug);
		if (!existing) {
			db.prepare("INSERT INTO feeds (slug, label, prefix, strict, fields) VALUES (?, ?, ?, ?, ?)")
				.run(slug, typeof flags.label === "string" ? flags.label : titleCase(slug), slug.replace(/-/g, "_"), declared ? 1 : 0, JSON.stringify(declared ?? {}));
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
		console.log(`  fields: ${Object.keys(JSON.parse(f.fields)).join(", ") || "(none yet)"}   view: ${f.view ?? "generic (private view only)"}`);
		const keys = db.prepare("SELECT name, scopes, last_used_at, revoked_at FROM api_tokens WHERE scopes LIKE ? AND name NOT LIKE '%.revoked.%' ORDER BY id").all(`feed:${f.slug}:%`);
		if (!keys.length) console.log("  (no keys)");
		for (const k of keys) {
			const device = k.scopes.split(":")[2];
			const hosts = db.prepare("SELECT json_extract(tags, '$.host') AS host, COUNT(*) AS n FROM metric_samples WHERE source = ? AND metric LIKE ? AND json_extract(tags, '$.host') IS NOT NULL GROUP BY host")
				.all(device, `${f.prefix}.%`);
			const warn = hosts.length > 1 ? `   !! reported from ${hosts.length} different hostnames: this key may be on more than one computer` : "";
			console.log(`  device ${device.padEnd(14)} key last used: ${when(k.last_used_at)}${k.revoked_at ? "  REVOKED" : ""}${hosts.length ? `   hosts seen: ${hosts.map((h) => h.host).join(", ")}` : ""}${warn}`);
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
} else {
	die(`unknown command "${command}". Try: data help`);
}
