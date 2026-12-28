// Net worth change per day, extrapolated from the monthly snapshots: how fast net worth is moving right now, as dollars per
// day. The goal it measures is the number itself: closer to zero, then positive.
//
// A snapshot is a month's closing net worth, so each one is dated at the end of its month. The newest snapshot is usually
// the month in progress, taken part-way through, so it is dated when it was taken. A rate is the change between two
// snapshots divided by the real days between their dates (not "3 months"), so a part-month never counts as a full one.
export type PaceRow = { month: string; net_worth_cents: number; updated_at: number };

const DAY = 86400;
// The window the headline and the history use. Three months smooths a month's market swing without hiding a turn.
export const PACE_MONTHS = 3;
// The result is rounded to $10: the public page already shows net worth to the thousand, so a rate this coarse reveals
// nothing the page doesn't.
const TO_TEN = (dollars: number) => Math.round(dollars / 10) * 10 || 0; // `|| 0` turns -0 into 0

// "2026-11" → noon UTC on its last day, unix seconds
export function monthEnd(month: string): number {
	const [y, m] = month.split("-").map(Number);
	return Date.UTC(y, m, 0, 12) / 1000;
}

// The date each snapshot stands for: its month's end, except the newest, which stands for when it was taken if that was
// during its own month.
export function snapshotDates(rows: PaceRow[]): number[] {
	const dates = rows.map((r) => monthEnd(r.month));
	const last = rows.at(-1);
	if (last) {
		const taken = new Date(last.updated_at * 1000);
		const takenMonth = `${taken.getUTCFullYear()}-${String(taken.getUTCMonth() + 1).padStart(2, "0")}`;
		if (takenMonth === last.month && last.updated_at < dates[dates.length - 1]) dates[dates.length - 1] = last.updated_at;
	}
	return dates;
}

// Dollars per day between snapshot `from` and snapshot `to`, or null when there is no such pair.
function rate(rows: PaceRow[], dates: number[], from: number, to: number): number | null {
	if (from < 0 || to >= rows.length || from >= to) return null;
	const days = (dates[to] - dates[from]) / DAY;
	return days > 0 ? (rows[to].net_worth_cents - rows[from].net_worth_cents) / 100 / days : null;
}

// ---- From daily readings (networth_daily) ---------------------------------------------------------------------------
// With a reading for every day the rate is exact: the change over exactly 90 days divided by 90, measured the same way
// every day, so it is not a window that grows and resets each month.
export type DailyRow = { day: string; net_worth_cents: number };
export const DAILY_WINDOW = 90;
export const DAILY_SERIES_DAYS = 30; // the "last 30 days" view: one point a day, each the 90-day rate as of that day

const dayNumber = (day: string) => Math.floor(Date.parse(`${day}T12:00:00Z`) / (DAY * 1000));
const dayOf = (n: number) => new Date(n * DAY * 1000).toISOString().slice(0, 10);

export type DailyPace = {
	as_of: number; // unix seconds (noon UTC) of the newest day
	per_day: number; // dollars per day over the last 90 days
	previous: number | null; // the same 30 days earlier
	avg_6m: number | null; // over the last 180 days, when that much is stored
	series: { day: string; value: number }[]; // the 90-day rate on each of the last 30 days, oldest first
};

// `rows` oldest first. A day without a reading carries the one before it. Null until the table reaches 90 days back.
export function dailyPace(rows: DailyRow[]): DailyPace | null {
	if (rows.length === 0) return null;
	const days = rows.map((r) => dayNumber(r.day));
	const last = days.at(-1)!;
	// Value on `n`, or the nearest earlier day; null before the first reading.
	const valueOn = (n: number): number | null => {
		if (n < days[0]) return null;
		let lo = 0;
		let hi = days.length - 1;
		while (lo < hi) {
			const mid = (lo + hi + 1) >> 1;
			if (days[mid] <= n) lo = mid;
			else hi = mid - 1;
		}
		return rows[lo].net_worth_cents;
	};
	const rateOn = (n: number, window: number): number | null => {
		const to = valueOn(n);
		const from = valueOn(n - window);
		return to === null || from === null ? null : (to - from) / 100 / window;
	};
	const now = rateOn(last, DAILY_WINDOW);
	if (now === null) return null;
	const series: DailyPace["series"] = [];
	for (let n = last - DAILY_SERIES_DAYS + 1; n <= last; n++) {
		const r = rateOn(n, DAILY_WINDOW);
		if (r !== null) series.push({ day: dayOf(n), value: TO_TEN(r) });
	}
	const orNull = (r: number | null) => (r === null ? null : TO_TEN(r));
	return {
		as_of: last * DAY + DAY / 2,
		per_day: TO_TEN(now),
		previous: orNull(rateOn(last - 30, DAILY_WINDOW)),
		avg_6m: orNull(rateOn(last, 180)),
		series,
	};
}

export type Pace = {
	as_of: number; // unix seconds the newest snapshot stands for
	window_days: number; // real days the headline rate is measured over
	per_day: number; // dollars per day over the last PACE_MONTHS months (negative: net worth is falling)
	previous: number | null; // the same rate a month earlier
	avg_6m: number | null; // dollars per day over the last 6 months
	avg_12m: number | null; // over the last 12 months
	history: { month: string; value: number }[]; // the PACE_MONTHS-month rate at each month, newest last (up to 24)
	// The 90-day rate on each of the last 30 days, when daily readings reach back far enough; otherwise null.
	daily: { day: string; value: number }[] | null;
};

export function netWorthPace(rows: PaceRow[], daily: DailyRow[] = [], months = PACE_MONTHS): Pace | null {
	const monthly = monthlyPace(rows, months);
	const exact = dailyPace(daily);
	if (!exact) return monthly && { ...monthly, daily: null };
	const base: Pace = monthly ? { ...monthly, daily: null } : { as_of: exact.as_of, window_days: DAILY_WINDOW, per_day: 0, previous: null, avg_6m: null, avg_12m: null, history: [], daily: null };
	// The headline and its comparisons come from the daily readings; the long monthly history stays for context, and its
	// newest month is the headline so the graph and the number agree.
	const history = base.history.slice();
	const asOfMonth = new Date(exact.as_of * 1000).toISOString().slice(0, 7);
	if (history.at(-1)?.month === asOfMonth) history[history.length - 1] = { month: asOfMonth, value: exact.per_day };
	return {
		...base,
		as_of: exact.as_of,
		window_days: DAILY_WINDOW,
		per_day: exact.per_day,
		previous: exact.previous,
		avg_6m: exact.avg_6m ?? base.avg_6m,
		history,
		daily: exact.series.length >= 2 ? exact.series : null,
	};
}

function monthlyPace(rows: PaceRow[], months: number): Omit<Pace, "daily"> | null {
	const last = rows.length - 1;
	if (last < months) return null;
	const dates = snapshotDates(rows);
	const now = rate(rows, dates, last - months, last);
	if (now === null) return null;
	const history: Pace["history"] = [];
	for (let i = Math.max(months, rows.length - 24); i <= last; i++) {
		const r = rate(rows, dates, i - months, i);
		if (r !== null) history.push({ month: rows[i].month, value: TO_TEN(r) });
	}
	const orNull = (r: number | null) => (r === null ? null : TO_TEN(r));
	return {
		as_of: dates[last],
		window_days: Math.round((dates[last] - dates[last - months]) / DAY),
		per_day: TO_TEN(now),
		previous: orNull(rate(rows, dates, last - 1 - months, last - 1)),
		avg_6m: orNull(rate(rows, dates, last - 6, last)),
		avg_12m: orNull(rate(rows, dates, last - 12, last)),
		history,
	};
}
