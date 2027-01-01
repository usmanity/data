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
	// Only in the private view (a token with summary:extra): exact figures and the all-time extremes, in dollars.
	extra?: {
		net_worth: number;
		assets: number;
		liabilities: number;
		low: { month: string; value: number };
		high: { month: string; value: number };
		months: number; // how many monthly snapshots the extremes are taken over
	};
};

// How fast net worth is moving right now, in dollars per day (negative: falling), extrapolated from the monthly
// snapshots. The aim is the number itself: closer to zero, then above it.
export type PaceItem = {
	kind: "pace";
	updated_at: number;
	id: string;
	label: string;
	unit: "USD/day";
	as_of: number; // unix seconds the newest snapshot stands for
	window_days: number; // real days `per_day` is measured over
	per_day: number; // whole dollars, rounded to $10
	previous: number | null; // the same rate a month earlier
	avg_6m: number | null; // over the last 6 months
	avg_12m: number | null; // over the last 12 months
	history: { month: string; value: number }[]; // the rate at each month, newest last
	daily: { day: string; value: number }[] | null; // the rate on each of the last 30 days; null until daily readings reach 90 days back
};

// The latest change to something (e.g. a bike): what it was and when.
export type ActivityEntry = {
	title: string; // e.g. the bike's name
	subtitle: string | null; // e.g. "Specialized Sirrus X 2019"
	kind: string | null; // e.g. "e-bike", "road", "motorcycle"
	detail: string | null; // e.g. "1,234 mi", the latest odometer reading
	logged_at: number | null; // unix seconds of that reading
	since: number | null; // unix seconds when it was acquired
};

export type ActivityItem = {
	kind: "activity";
	id: string;
	label: string;
	title: string; // the most recently logged entry's name; the fields below describe it
	detail: string; // e.g. "1,234 mi"
	updated_at: number;
	// Everything that is active, newest first. Optional: older summaries (and cached copies) only carry the above.
	entries?: ActivityEntry[];
};

// Interest actually charged on cards, in whole dollars (not rounded to thousands), by the month it
// posted. "month" is the latest complete month; the month in progress is shown separately.
export type InterestItem = {
	kind: "interest";
	private?: boolean; // true while card interest is not public: it is only here for the private view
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

// Debt-to-income ratio: required monthly debt payments as a share of monthly income (take-home pay when income_basis
// is "net"). Only in the private view (a summary:extra token); the public summary never carries it. Lower is better.
export type DtiItem = {
	kind: "dti";
	private: true;
	id: string;
	label: string;
	updated_at: number;
	month: string; // "YYYY-MM": the newest month that has started, never a future month's projection
	permille: number; // tenths of a percent: 425 is 42.5%
	income_basis: "net" | "gross";
	previous: { month: string; permille: number } | null; // the month before it on record, for the change
	// Oldest first: up to 12 months that have started, then up to 3 projected (entered ahead) months.
	history?: { month: string; permille: number; projected: boolean }[];
};

// Public metrics (temperature, memory, disk) per device, under generic names. No hostnames, no alert
// state: a card just shows the latest values and when the device last reported.
export type SystemsItem = {
	kind: "systems";
	id: string;
	label: string;
	updated_at: number;
	machines: {
		id: string; // slug of the public label, e.g. "linux-workstation"
		public: boolean; // false: a computer only the private view lists (its label is then its real name)
		label: string; // e.g. "Linux workstation"
		kind: "computer" | "phone" | "network" | "account" | "app" | "vehicle" | "sensor";
		seen_at: number | null; // unix seconds of the newest reading shown on the card
		checked_in_at: number | null; // unix seconds the device last reported anything (its heartbeat)
		offline_after: number | null; // seconds without a check-in after which the device is offline; null = never
		// Only in the private view: the device's real name and every reading that is not public.
		extra?: {
			name: string;
			readings: { metric: string; label: string; unit: string | null; value: number; at: number }[];
		};
		metrics: {
			metric: string; // e.g. "cpu.temp_c"
			label: string;
			unit: string | null;
			value: number; // one decimal
			at: number; // unix seconds when the reading was taken (lets the page count uptime forward)
			stale_after: number | null; // seconds after which this reading is no longer known; null = always shows the last value
			history: number[]; // last 24 hours, hourly averages, oldest first
		}[];
	}[];
};

// How supported I feel right now: 0 = stressed, lonely, unsupported; 100 = happy, content, healthy.
export type SupportItem = {
	kind: "support";
	id: string;
	label: string;
	updated_at: number;
	value: number; // whole number, 0-100
	history?: { day: string; value: number }[]; // daily averages (UTC days), last 90 days, oldest first
};

// Health from the phone. Public: the latest heart rate (and resting rate once sent) and daily step totals, as the
// metric catalog allows. The private view (a summary:extra token) also carries sleep and screen time; those fields
// are null for everyone else. Sleep and screen time points are summed into the viewer's own local days by the page.
export type HealthItem = {
	kind: "health";
	id: string;
	label: string;
	updated_at: number;
	resting_hr: { bpm: number; at: number } | null; // the latest resting heart rate, and when it was measured
	heart_rate: { bpm: number; at: number } | null; // the latest hourly average heart rate (shown until resting arrives)
	steps_daily: { day: string; value: number }[] | null; // 14 days of totals, oldest first, today (partial) last; days in the owner's timezone
	sleep: { ts: number; value: number }[] | null; // private view: seconds asleep per night, ts = when the night ended, last 30 days
	screen: {
		total: { ts: number; value: number }[]; // seconds of screen time per hour, last 30 days
		apps: { name: string; points: { ts: number; value: number }[] }[]; // the same per app, last 48 hours
	} | null; // private view
};

// Feeds: data types a computer writes to with a key (`data generate <feed> --source <device>`). Everything is private
// until a device is published (`data publish <feed> --source <device>`); the public summary carries only published
// devices, each under its public label with one point per day and no hostnames. Each device is tracked on its own, so
// readings follow one computer; the private view shows all of them.
export type FeedsItem = {
	kind: "feeds";
	id: string;
	label: string;
	updated_at: number;
	feeds: {
		slug: string;
		label: string;
		public: boolean; // at least one device is published, so the feed is on the public page
		view: string | null; // a dedicated view for this data type, or null: the page shows its generic tile and says so
		last_write_at: number | null;
		devices: {
			id: string;
			public: boolean; // this device is published (the public page carries only published devices)
			name: string; // the real name in the private view; the public label on the public page
			seen_at: number | null;
			hosts: string[]; // hostnames the device has reported alongside its readings; private view only
			fields: { field: string; unit: string | null; latest: { value: number; at: number }; points: { ts: number; value: number }[] }[];
		}[];
	}[];
};

export type SummaryItem = MoneyItem | PaceItem | ActivityItem | InterestItem | DtiItem | SystemsItem | SupportItem | HealthItem | FeedsItem;

// `extra: true` means the caller held a summary:extra token and this is the private view. It is never cached.
export type Summary = { items: SummaryItem[]; generated_at: string; extra?: boolean };
