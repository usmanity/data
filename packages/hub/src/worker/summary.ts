import { db } from "./db.ts";
import { Hono } from "hono";
import type { Summary, SummaryItem } from "../shared/summary.ts";
import { latestBikeMileage } from "./bikes.ts";
import { interestByMonth } from "./interest.ts";

// GET /api/summary: values are rounded to thousands so the exact figures never leave the hub.
// No token needed: this is exactly what data.usmanity.com shows publicly.
const toThousands = (cents: number, round: (n: number) => number) =>
	round(cents / 100_000) * 1000 || 0; // `|| 0` turns -0 into 0

export const summary = new Hono();

summary.get("/", async (c) => {
	// Oldest first. One row per month, so this stays small (~12 rows a year).
	const { results: rows } = await db().prepare(
		"SELECT month, net_worth_cents, updated_at FROM networth_snapshots ORDER BY month",
	).all<{ month: string; net_worth_cents: number; updated_at: number }>();
	const latest = rows.at(-1);
	const previous = rows.at(-2);
	const first = rows[0];

	const items: SummaryItem[] = [];
	if (latest && first) {
		// Average month-over-month change across the last n months (needs n+1 snapshots).
		const avgChange = (n: number) => {
			const start = rows.at(-1 - n);
			return start ? toThousands((latest.net_worth_cents - start.net_worth_cents) / n, Math.round) : null;
		};
		items.push({
			kind: "money",
			// Any month may be revised (October was), so the newest edit anywhere counts.
			updated_at: Math.max(...rows.map((r) => r.updated_at)),
			id: "networth",
			label: "Net worth",
			unit: "USD",
			month: latest.month,
			value: toThousands(latest.net_worth_cents, Math.trunc),
			previous_month: previous?.month ?? null,
			change: previous
				? toThousands(latest.net_worth_cents - previous.net_worth_cents, Math.round)
				: null,
			first_month: first.month,
			// Against the size of the starting figure, so a negative net worth moving toward zero reads
			// as a positive change. Whole percent, so it can't be worked back to exact figures.
			change_since_first_pct: first.net_worth_cents && latest !== first
				? Math.round(((latest.net_worth_cents - first.net_worth_cents) / Math.abs(first.net_worth_cents)) * 100)
				: null,
			avg_change_3m: avgChange(3),
			avg_change_6m: avgChange(6),
			history: rows.slice(-13).map((r) => ({ month: r.month, value: toThousands(r.net_worth_cents, Math.trunc) })),
		});
	}

	// Card interest by month. A month counts as complete once the calendar has moved past it.
	const interestMonths = await interestByMonth().catch(() => []);
	const thisMonth = new Date().toISOString().slice(0, 7);
	const complete = interestMonths.filter((m) => m.month < thisMonth && m.charged_cents > 0);
	const lastComplete = complete.at(-1);
	if (lastComplete) {
		const prior = complete.at(-2);
		const current = interestMonths.find((m) => m.month === thisMonth);
		const latestEstimate = interestMonths.findLast((m) => m.estimated_cents > 0);
		const [y, mo] = lastComplete.month.split("-").map(Number);
		const days = new Date(Date.UTC(y, mo, 0)).getUTCDate();
		const dollars = (cents: number) => Math.round(cents / 100);
		items.push({
			kind: "interest",
			id: "interest",
			label: "Card interest",
			updated_at: Math.max(...interestMonths.map((m) => m.updated_at)),
			month: lastComplete.month,
			value: dollars(lastComplete.charged_cents),
			per_day: Math.round(lastComplete.charged_cents / days) / 100,
			previous_month: prior?.month ?? null,
			change: prior ? dollars(lastComplete.charged_cents - prior.charged_cents) : null,
			so_far: current && current.charged_cents > 0
				? { month: current.month, value: dollars(current.charged_cents) }
				: null,
			loans_estimated: latestEstimate ? dollars(latestEstimate.estimated_cents) : null,
			history: complete.slice(-12).map((m) => ({ month: m.month, value: dollars(m.charged_cents) })),
		});
	}

	// The latest odometer reading. A missing or empty bikes database just leaves the card out.
	const bike = await latestBikeMileage().catch(() => null);
	if (bike) {
		items.push({
			kind: "activity",
			id: "bikes",
			label: "Bikes",
			title: bike.bike,
			detail: `${Math.round(bike.miles).toLocaleString("en-US")} mi`,
			updated_at: bike.updated_at,
		});
	}
	return c.json({ items, generated_at: new Date().toISOString() } satisfies Summary);
});
