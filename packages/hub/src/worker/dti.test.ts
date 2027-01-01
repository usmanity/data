import assert from "node:assert/strict";
import { test } from "node:test";
import { currentDti, ownerMonth } from "./dti.ts";

const row = (month: string, permille: number, updatedAt = 0) => ({ month, dti_permille: permille, income_basis: "net" as const, updated_at: updatedAt });

test("shows the newest month that has started, never a future month's projection", () => {
	const rows = [row("2026-10", 500), row("2026-11", 425, 20), row("2026-12", 300, 30)];
	const dti = currentDti(rows, "2026-11")!;
	assert.equal(dti.month, "2026-11");
	assert.equal(dti.permille, 425);
	assert.deepEqual(dti.previous, { month: "2026-10", permille: 500 });
	assert.equal(dti.updated_at, 20);
});

test("the current month itself counts; the month before it on record is the comparison, gaps and all", () => {
	const dti = currentDti([row("2026-08", 450), row("2026-11", 425)], "2026-11")!;
	assert.equal(dti.month, "2026-11");
	assert.equal(dti.previous?.month, "2026-08");
});

test("one month on record has no change; only future rows, or none, give nothing", () => {
	assert.equal(currentDti([row("2026-11", 425)], "2026-12")?.previous, null);
	assert.equal(currentDti([row("2027-01", 425)], "2026-12"), null);
	assert.equal(currentDti([], "2026-12"), null);
});

test("the month is the owner's (Pacific): New Year's Eve evening is still December", () => {
	assert.equal(ownerMonth(new Date("2027-01-01T04:00:00Z")), "2026-12");
	assert.equal(ownerMonth(new Date("2027-01-01T09:00:00Z")), "2027-01");
});

test("history: started months oldest first, then up to 3 projections marked as such", () => {
	const rows = [row("2026-11", 500), row("2026-12", 425), row("2027-01", 300), row("2027-02", 290), row("2027-03", 280), row("2027-04", 270)];
	const dti = currentDti(rows, "2026-12")!;
	assert.deepEqual(
		dti.history.map((h) => [h.month, h.permille, h.projected]),
		[["2026-11", 500, false], ["2026-12", 425, false], ["2027-01", 300, true], ["2027-02", 290, true], ["2027-03", 280, true]],
	);
});

test("history keeps the newest 12 started months", () => {
	const months = [...Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}`), "2027-01", "2027-02", "2027-03"];
	const dti = currentDti(months.map((m) => row(m, 400)), "2027-03")!;
	assert.equal(dti.history.length, 12);
	assert.equal(dti.history[0].month, "2026-04");
	assert.equal(dti.history.at(-1)?.month, "2027-03");
});
