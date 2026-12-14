import assert from "node:assert/strict";
import { test } from "node:test";
import { monthEnd, netWorthPace, snapshotDates } from "./pace.ts";

const row = (month: string, dollars: number, updatedAt = 0) => ({ month, net_worth_cents: dollars * 100, updated_at: updatedAt });
const at = (iso: string) => Date.parse(iso) / 1000;

test("a steady fall of $100 a day reads -100 a day", () => {
	// month ends are 30, 31 and 30 days apart; build values from the real day counts
	const ends = ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05"].map(monthEnd);
	const rows = ends.map((t, i) => row(["2026-01", "2026-02", "2026-03", "2026-04", "2026-05"][i], -((t - ends[0]) / 86400) * 100));
	assert.equal(netWorthPace(rows)?.per_day, -100);
});

test("the month in progress is dated when it was taken, not at the month's end", () => {
	const rows = [row("2026-08", 0), row("2026-09", 0), row("2026-10", 0), row("2026-11", 0), row("2026-12", -14000, at("2026-12-14T04:00:00Z"))];
	assert.equal(snapshotDates(rows).at(-1), at("2026-12-14T04:00:00Z"));
	// Sep 30 noon → Dec 14 04:00 is 74.7 days: $14,000 over that is about -$190 a day, not -$14,000/92 days
	assert.equal(netWorthPace(rows.slice(1))?.per_day, -190);
});

test("a past month's snapshot keeps its month-end date even if it was edited later", () => {
	const rows = [row("2026-09", 0, at("2026-11-08T00:00:00Z")), row("2026-10", 0)];
	assert.equal(snapshotDates(rows)[0], monthEnd("2026-09"));
});

test("too little history gives nothing", () => {
	assert.equal(netWorthPace([row("2026-10", 0), row("2026-11", 0)]), null);
});

test("history has one rate per month, rounded to $10, newest last", () => {
	const rows = Array.from({ length: 10 }, (_, i) => row(`2026-${String(i + 1).padStart(2, "0")}`, -i * 3000));
	const pace = netWorthPace(rows)!;
	assert.equal(pace.history.length, 7);
	assert.equal(pace.history.at(-1)?.month, "2026-10");
	assert.ok(pace.history.every((h) => h.value % 10 === 0));
	assert.ok(pace.avg_6m !== null && pace.avg_12m === null);
});
