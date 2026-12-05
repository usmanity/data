import { db } from "./db.ts";
import { Hono } from "hono";
import { requireScope } from "./auth.ts";

// The support level: 0 (stressed, lonely, unsupported) to 100 (happy, content, healthy).
//
//   GET   /api/support        { level, updated_at, note, history }   scope support:read or support:write
//                             history: the last 50 updates, newest first, each { id, level, at, note }
//   POST  /api/support        { level: 0..100, note?: string }       scope support:write
//   PATCH /api/support/latest { note: string }                       scope support:write (note on the newest update)
//   PATCH /api/support/:id    { note: string }                       scope support:write (note on any update; "" clears it)
//
// Notes are private. The public GET /api/summary carries only the current level and daily averages.
export const support = new Hono();

const MAX_NOTE = 500;

export async function currentSupport(): Promise<{ level: number; updated_at: number } | null> {
	return await db().prepare("SELECT level, created_at AS updated_at FROM support_log ORDER BY id DESC LIMIT 1")
		.first<{ level: number; updated_at: number }>();
}

// Daily averages (UTC days) over the last `days` days, oldest first, for the public trend line.
export async function supportDaily(days: number): Promise<{ day: string; value: number }[]> {
	const { results } = await db().prepare(
		`SELECT date(created_at, 'unixepoch') AS day, CAST(ROUND(AVG(level)) AS INTEGER) AS value
		 FROM support_log WHERE created_at >= unixepoch() - ? GROUP BY day ORDER BY day`,
	).bind(days * 86400).all<{ day: string; value: number }>();
	return results;
}

const cleanNote = (v: unknown): string | null | undefined => {
	if (v === undefined || v === null) return null;
	if (typeof v !== "string") return undefined;
	const t = v.trim();
	return t.length > MAX_NOTE ? undefined : t || null;
};

support.get("/", requireScope(["support:read", "support:write"]), async (c) => {
	const { results } = await db().prepare(
		"SELECT id, level, created_at AS at, note FROM support_log ORDER BY id DESC LIMIT 50",
	).all<{ id: number; level: number; at: number; note: string | null }>();
	const latest = results[0];
	return c.json({
		level: latest?.level ?? null,
		updated_at: latest?.at ?? null,
		note: latest?.note ?? null,
		history: results,
	});
});

support.post("/", requireScope("support:write"), async (c) => {
	const body = await c.req.json<{ level?: unknown; note?: unknown }>().catch(() => null);
	const level = body?.level;
	if (typeof level !== "number" || !Number.isInteger(level) || level < 0 || level > 100) {
		return c.json({ error: "level must be a whole number from 0 to 100" }, 400);
	}
	const note = cleanNote(body?.note);
	if (note === undefined) return c.json({ error: `note must be text up to ${MAX_NOTE} characters` }, 400);
	await db().prepare("INSERT INTO support_log (level, note) VALUES (?, ?)").bind(level, note).run();
	return c.json({ ...(await currentSupport()), note });
});

support.patch("/latest", requireScope("support:write"), async (c) => {
	const body = await c.req.json<{ note?: unknown }>().catch(() => null);
	const note = cleanNote(body?.note);
	if (note === undefined) return c.json({ error: `note must be text up to ${MAX_NOTE} characters` }, 400);
	const res = await db().prepare("UPDATE support_log SET note = ? WHERE id = (SELECT MAX(id) FROM support_log)")
		.bind(note).run();
	if (!res.meta.changes) return c.json({ error: "nothing to attach a note to yet" }, 409);
	return c.json({ note });
});

support.patch("/:id{[0-9]+}", requireScope("support:write"), async (c) => {
	const body = await c.req.json<{ note?: unknown }>().catch(() => null);
	const note = cleanNote(body?.note);
	if (note === undefined) return c.json({ error: `note must be text up to ${MAX_NOTE} characters` }, 400);
	const res = await db().prepare("UPDATE support_log SET note = ? WHERE id = ?").bind(note, Number(c.req.param("id"))).run();
	if (!res.meta.changes) return c.json({ error: "not_found" }, 404);
	return c.json({ note });
});
