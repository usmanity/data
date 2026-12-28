import { db } from "./db.ts";
import { Hono } from "hono";
import { hasScope } from "./auth.ts";
import type { Summary, SummaryItem } from "../shared/summary.ts";
import { activeBikes, latestBikeMileage } from "./bikes.ts";
import { interestByMonth } from "./interest.ts";
import { currentDti, type DtiRow, ownerMonth } from "./dti.ts";
import { feedsSummary } from "./ingest.ts";
import { netWorthPace } from "./pace.ts";
import { healthSummary, publicSources } from "./metrics.ts";
import { currentSupport, supportDaily } from "./support.ts";

// GET /api/summary: values are rounded to thousands so the exact figures never leave the hub.
// No token needed: this is exactly what data.usmanity.com shows publicly.
//
// The private view: a request whose Bearer token holds the `summary:extra` scope also gets the exact figures,
// the all-time low and high, card interest, debt-to-income, and every private reading of each device, with `extra: true` set and
// caching forbidden. Any other request (no token, a bad or revoked one, a token without that scope such as the
// edge Worker's) gets the public view, never an error, so nothing that works today can break.
const toThousands = (cents: number, round: (n: number) => number) =>
	round(cents / 100_000) * 1000 || 0; // `|| 0` turns -0 into 0

// Card interest is private for now: /api/interest still serves it (with a token), but the public summary
// leaves it out. Flip this to put the card back on data.usmanity.com.
const SHOW_INTEREST_PUBLICLY = false;

export const summary = new Hono();

summary.get("/", async (c) => {
	const extra = await hasScope(c, "summary:extra");
	// Oldest first. One row per month, so this stays small (~12 rows a year).
	const { results: rows } = await db().prepare(
		"SELECT month, net_worth_cents, assets_cents, liabilities_cents, updated_at FROM networth_snapshots ORDER BY month",
	).all<{ month: string; net_worth_cents: number; assets_cents: number; liabilities_cents: number; updated_at: number }>();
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
			...(extra
				? {
					extra: {
						net_worth: latest.net_worth_cents / 100,
						assets: latest.assets_cents / 100,
						liabilities: latest.liabilities_cents / 100,
						low: (([r]) => ({ month: r.month, value: r.net_worth_cents / 100 }))(
							[...rows].sort((a, b) => a.net_worth_cents - b.net_worth_cents),
						),
						high: (([r]) => ({ month: r.month, value: r.net_worth_cents / 100 }))(
							[...rows].sort((a, b) => b.net_worth_cents - a.net_worth_cents),
						),
						months: rows.length,
					},
				}
				: {}),
		});
	}

	// Net worth change per day, extrapolated from the snapshots (see pace.ts). Public: rounded to $10 a day.
	// With daily readings (the networth-daily job) the rate is exactly 90 days; without them it falls back to the monthly snapshots.
	const dailyRows = await db().prepare("SELECT day, net_worth_cents, updated_at FROM networth_daily ORDER BY day DESC LIMIT 400")
		.all<{ day: string; net_worth_cents: number; updated_at: number }>().then((r) => r.results.reverse()).catch(() => []);
	const pace = netWorthPace(rows, dailyRows);
	if (pace) {
		items.push({
			kind: "pace",
			id: "networth-pace",
			label: "Net worth per day",
			unit: "USD/day",
			updated_at: Math.max(...rows.map((r) => r.updated_at), ...dailyRows.map((r) => r.updated_at)),
			...pace,
		});
	}

	// Card interest by month. A month counts as complete once the calendar has moved past it.
	const interestMonths = SHOW_INTEREST_PUBLICLY || extra ? await interestByMonth().catch(() => []) : [];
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
			...(SHOW_INTEREST_PUBLICLY ? {} : { private: true }),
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

	// Debt-to-income ratio (see dti.ts). Private view only: it is never read without a summary:extra token, so neither the
	// public summary nor the edge's cached copy can carry it. Only the ratio leaves the hub, not the amounts behind it.
	const dtiRows = extra
		? await db().prepare("SELECT month, dti_permille, income_basis, updated_at FROM dti_monthly ORDER BY month")
			.all<DtiRow>().then((r) => r.results).catch(() => [])
		: [];
	const dti = currentDti(dtiRows, ownerMonth(new Date()));
	if (dti) {
		items.push({ kind: "dti", id: "dti", label: "Debt-to-income", private: true, ...dti });
	}

	// The latest odometer reading. A missing or empty bikes database just leaves the card out.
	const bike = await latestBikeMileage().catch(() => null);
	if (bike) {
		// Every active bike, not just the latest one. `title`/`detail` still describe the latest, for older clients.
		const active = await activeBikes().catch(() => []);
		const miles = (m: number | null) => (m === null ? null : `${Math.round(m).toLocaleString("en-US")} mi`);
		items.push({
			kind: "activity",
			id: "bikes",
			label: "Bikes",
			title: bike.bike,
			detail: miles(bike.miles)!,
			updated_at: bike.updated_at,
			entries: active.map((b) => ({
				title: b.name,
				subtitle: [b.brand, b.model].filter(Boolean).join(" ") || null,
				kind: b.bike_type,
				detail: miles(b.miles),
				logged_at: b.logged_at,
				since: b.acquire_date,
			})),
		});
	}
	// Systems: public metrics of each public source (temperatures, memory, disk). Sources go out under
	// their public label, never their real name; a source with no public samples is left out.
	const sources = await publicSources(extra).catch(() => []);
	if (sources.length) {
		items.push({
			kind: "systems",
			id: "systems",
			label: "Systems",
			updated_at: Math.max(0, ...sources.flatMap((s) => s.metrics.map((m) => m.ts))),
			machines: sources.map((s) => ({
				id: s.public_label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
				label: s.public_label,
				public: s.public,
				kind: s.kind,
				seen_at: s.seen_at,
				checked_in_at: s.checked_in_at,
				offline_after: s.offline_after,
				...(s.extra ? { extra: s.extra } : {}),
				metrics: s.metrics.map(({ metric, label, unit, value, ts, stale_after, history }) => ({ metric, label, unit, value, at: ts, stale_after, history })),
			})),
		});
	}
	// How supported I feel right now (0-100), set by hand from abbey's hidden /support page.
	const feeling = await currentSupport().catch(() => null);
	if (feeling) {
		items.push({ kind: "support", id: "support", label: "Support level", updated_at: feeling.updated_at, value: feeling.level,
			history: await supportDaily(90).catch(() => []) });
	}
	// Health from the phone. What is public (heart rate, steps as daily totals) follows the metric catalog; sleep and
	// screen time come only with the private view's token.
	const health = await healthSummary(extra).catch(() => null);
	if (health) {
		items.push({
			kind: "health",
			id: "health",
			label: "Health",
			updated_at: health.updated_at,
			resting_hr: health.resting_hr,
			heart_rate: health.heart_rate,
			steps_daily: health.steps_daily,
			sleep: health.sleep,
			screen: health.screen,
		});
	}
	// Feeds written by remote computers: the published ones for everyone (devices under their public labels, a daily line),
	// every feed with real names and hostnames for the private view.
	const feeds = await feedsSummary(extra).catch(() => []);
	if (feeds.length) {
		items.push({
			kind: "feeds",
			id: "feeds",
			label: "Feeds",
			updated_at: Math.max(0, ...feeds.map((f) => f.last_write_at ?? 0)),
			feeds,
		});
	}
	if (extra) c.header("cache-control", "no-store, private");
	return c.json({ items, generated_at: new Date().toISOString(), ...(extra ? { extra: true } : {}) } satisfies Summary);
});
