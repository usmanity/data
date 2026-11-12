import { db } from "./db.ts";
import { Hono } from "hono";
import { requireScope } from "./auth.ts";

export type InterestRow = {
	month: string;
	account: string;
	kind: "charged" | "estimated";
	amount_cents: number;
	apr: number | null;
	balance_cents: number | null;
	source: string;
	note: string | null;
	updated_at: number;
};

export const interest = new Hono();

// GET /api/interest → every row, oldest month first, plus per-month totals by kind.
interest.get("/", requireScope("finances:read"), async (c) => {
	const { results } = await db().prepare(
		`SELECT month, account, kind, amount_cents, apr, balance_cents, source, note, updated_at
		 FROM interest_monthly ORDER BY month, account`,
	).all<InterestRow>();
	const months = new Map<string, { month: string; charged_cents: number; estimated_cents: number }>();
	for (const r of results) {
		const m = months.get(r.month) ?? { month: r.month, charged_cents: 0, estimated_cents: 0 };
		m[r.kind === "charged" ? "charged_cents" : "estimated_cents"] += r.amount_cents;
		months.set(r.month, m);
	}
	return c.json({ currency: "USD", months: [...months.values()], rows: results });
});

// For the homepage: card interest actually charged per month, and the latest loan estimate.
export async function interestByMonth() {
	const { results } = await db().prepare(
		`SELECT month,
			SUM(CASE WHEN kind = 'charged' THEN amount_cents ELSE 0 END) AS charged_cents,
			SUM(CASE WHEN kind = 'estimated' THEN amount_cents ELSE 0 END) AS estimated_cents,
			MAX(updated_at) AS updated_at
		 FROM interest_monthly GROUP BY month ORDER BY month`,
	).all<{ month: string; charged_cents: number; estimated_cents: number; updated_at: number }>();
	return results;
}
