import assert from "node:assert/strict";
import { test } from "node:test";
import { dailyPace, monthEnd, netWorthPace, snapshotDates } from "./pace.ts";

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

// ---- daily readings

const days = (n: number, lastDay: string, perDay: number) =>
	Array.from({ length: n }, (_, i) => {
		const d = new Date(Date.parse(`${lastDay}T12:00:00Z`) - (n - 1 - i) * 86400_000).toISOString().slice(0, 10);
		return { day: d, net_worth_cents: Math.round(-500_000_00 + perDay * 100 * i) };
	});

test("daily: a steady -$100 a day is exactly -100 over 90 days, on every day of the 30-day series", () => {
	const pace = dailyPace(days(210, "2026-12-13", -100))!;
	assert.equal(pace.per_day, -100);
	assert.equal(pace.previous, -100);
	assert.equal(pace.avg_6m, -100);
	assert.equal(pace.series.length, 30);
	assert.equal(pace.series.at(-1)?.day, "2026-12-13");
	assert.ok(pace.series.every((p) => p.value === -100));
});

test("daily: nothing until the readings reach 90 days back", () => {
	assert.equal(dailyPace(days(60, "2026-12-13", -100)), null);
	assert.equal(dailyPace(days(91, "2026-12-13", -100))?.per_day, -100);
	assert.equal(dailyPace([]), null);
});

test("daily: a rate that is improving shows up in the 30-day series", () => {
	// 120 days falling $200 a day, then 30 days rising $100 a day: the 90-day rate climbs toward zero
	const rows = days(150, "2026-12-13", 0).map((r, i) => ({ ...r, net_worth_cents: Math.round(-500_000_00 + (i < 120 ? -200 * i : -200 * 120 + 100 * (i - 120)) * 100) }));
	const pace = dailyPace(rows)!;
	assert.ok(pace.series.at(-1)!.value > pace.series[0].value);
});

test("daily readings replace the headline; the monthly history stays and ends at the headline", () => {
	const rows = Array.from({ length: 10 }, (_, i) => row(`2026-${String(i + 1).padStart(2, "0")}`, -i * 3000));
	const pace = netWorthPace(rows, days(210, "2026-10-20", -100))!;
	assert.equal(pace.per_day, -100);
	assert.equal(pace.window_days, 90);
	assert.equal(pace.history.at(-1)?.value, -100);
	assert.equal(pace.history.length, 7);
	assert.equal(pace.daily?.length, 30);
	assert.equal(netWorthPace(rows, days(30, "2026-10-20", -100))?.daily, null);
});
