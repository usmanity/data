// Debt-to-income ratio (dti_monthly): required monthly debt payments as a share of monthly income. Private view only.
// Rows can be entered ahead of time as projections, so the figure shown is the newest month that has started, never a
// future month's projection.
export type DtiRow = { month: string; dti_permille: number; income_basis: "net" | "gross"; updated_at: number };

export type Dti = {
	month: string; // "YYYY-MM" the ratio is for
	permille: number; // tenths of a percent: 425 is 42.5%
	income_basis: "net" | "gross";
	previous: { month: string; permille: number } | null; // the month before it on record
	updated_at: number; // newest edit to either of those rows
	// For the chart, oldest first: up to 12 months that have started, then up to 3 projected months after them.
	history: { month: string; permille: number; projected: boolean }[];
};

const HISTORY_MONTHS = 12;
const PROJECTED_MONTHS = 3;

// Months are the owner's, since the hub can't know a viewer's timezone (so late on the 31st, Pacific, is still that month).
const DTI_TZ = "America/Los_Angeles";
const dayFormat = new Intl.DateTimeFormat("en-CA", { timeZone: DTI_TZ, year: "numeric", month: "2-digit", day: "2-digit" });
export const ownerMonth = (at: Date) => dayFormat.format(at).slice(0, 7);

// `rows` oldest first. Null when no month on or before `thisMonth` has a row.
export function currentDti(rows: DtiRow[], thisMonth: string): Dti | null {
	const started = rows.filter((r) => r.month <= thisMonth);
	const latest = started.at(-1);
	if (!latest) return null;
	const prior = started.at(-2);
	const ahead = rows.filter((r) => r.month > thisMonth).slice(0, PROJECTED_MONTHS);
	const history = [
		...started.slice(-HISTORY_MONTHS).map((r) => ({ month: r.month, permille: r.dti_permille, projected: false })),
		...ahead.map((r) => ({ month: r.month, permille: r.dti_permille, projected: true })),
	];
	return {
		month: latest.month,
		permille: latest.dti_permille,
		income_basis: latest.income_basis,
		previous: prior ? { month: prior.month, permille: prior.dti_permille } : null,
		updated_at: Math.max(latest.updated_at, prior?.updated_at ?? 0),
		history,
	};
}
