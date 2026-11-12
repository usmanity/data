// GET /api/summary: the public homepage data, one entry per data item. Shared by the worker and the client.
// Every item carries updated_at: unix seconds of the newest change to its data in the database,
// shown on each card as "Updated <date>".
export type MoneyItem = {
	kind: "money";
	updated_at: number;
	id: string;
	label: string;
	unit: "USD";
	month: string; // "YYYY-MM" of the latest snapshot
	value: number; // whole dollars, truncated toward zero to thousands: -123,456 → -123,000
	previous_month: string | null;
	change: number | null; // month-over-month, whole dollars rounded to the nearest thousand
	first_month: string; // when tracking began
	change_since_first_pct: number | null; // whole percent, measured against |first month's value|
	avg_change_3m: number | null; // average monthly change over the last 3 months, rounded to thousands
	avg_change_6m: number | null; // same over the last 6 months
	history: { month: string; value: number }[]; // last 13 snapshots (a year of change) for the trend line, rounded to thousands
};

// The latest change to something (e.g. a bike): what it was and when.
export type ActivityItem = {
	kind: "activity";
	id: string;
	label: string;
	title: string; // e.g. the bike's name
	detail: string; // e.g. "1,234 mi"
	updated_at: number;
};

// Interest actually charged on cards, in whole dollars (not rounded to thousands), by the month it
// posted. "month" is the latest complete month; the month in progress is shown separately.
export type InterestItem = {
	kind: "interest";
	id: string;
	label: string;
	updated_at: number;
	month: string;
	value: number; // whole dollars charged that month
	per_day: number; // value / days in that month, cents precision
	previous_month: string | null;
	change: number | null; // whole dollars vs the previous month
	so_far: { month: string; value: number } | null; // the month in progress, if it has charges yet
	loans_estimated: number | null; // whole dollars per month: loan balance x APR / 12
	history: { month: string; value: number }[]; // up to 12 complete months
};

export type SummaryItem = MoneyItem | ActivityItem | InterestItem;

export type Summary = { items: SummaryItem[]; generated_at: string };
