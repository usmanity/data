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
