import { type ReactNode, useEffect, useState } from "react";
import { Line, LineChart, XAxis, YAxis } from "recharts";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { cn } from "@/lib/utils";
import type { ActivityItem, InterestItem, MoneyItem, Summary, SummaryItem } from "../shared/summary.ts";

// -123000 → "-123K"
function thousands(dollars: number): string {
	const k = Math.round(dollars / 1000);
	return `${k < 0 ? "-" : ""}${Math.abs(k).toLocaleString("en-US")}K`;
}

// -1000 → "−$1K", 2000 → "+$2K"
function signedDollars(dollars: number): string {
	const k = Math.round(dollars / 1000);
	if (k === 0) return "±$0K";
	return `${k > 0 ? "+" : "−"}$${Math.abs(k).toLocaleString("en-US")}K`;
}

// 1234 → "$1,234"; signed: -209 → "−$209", 12 → "+$12"
function dollars(n: number, signed = false): string {
	const abs = `$${Math.abs(n).toLocaleString("en-US", { maximumFractionDigits: 2 })}`;
	if (!signed) return n < 0 ? `−${abs}` : abs;
	return n > 0 ? `+${abs}` : n < 0 ? `−${abs}` : "±$0";
}

// "2026-11" → "Nov 2026"
function monthLabel(month: string): string {
	const [y, m] = month.split("-").map(Number);
	return new Date(Date.UTC(y, m - 1)).toLocaleString("en-US", {
		month: "short",
		year: "numeric",
		timeZone: "UTC",
	});
}

// 1794100000 → "Nov 7, 2026"
function dayLabel(seconds: number): string {
	return new Date(seconds * 1000).toLocaleDateString("en-US", {
		month: "short",
		day: "numeric",
		year: "numeric",
	});
}

type Direction = "up" | "down" | "flat";
const directionOf = (n: number): Direction => (n > 0 ? "up" : n < 0 ? "down" : "flat");
const directionClass: Record<Direction, string> = {
	up: "text-up",
	down: "text-down",
	flat: "",
};

// Every card shares this frame and ends with when its data last changed in the database.
function SummaryCard({ label, updatedAt, children }: { label: string; updatedAt?: number; children: ReactNode }) {
	return (
		<Card className="gap-3 py-5 shadow-none">
			<CardHeader className="px-5">
				<CardTitle className="text-xs font-normal uppercase text-muted-foreground">{label}</CardTitle>
			</CardHeader>
			<CardContent className="px-5">{children}</CardContent>
			{updatedAt ? (
				<CardFooter className="px-5 text-sm text-muted-foreground">Updated {dayLabel(updatedAt)}</CardFooter>
			) : null}
		</Card>
	);
}

function Headline({ children }: { children: ReactNode }) {
	return <p className="mb-3 text-5xl leading-none font-bold">{children}</p>;
}

function Stats({ children }: { children: ReactNode }) {
	return <dl className="mb-3 text-sm">{children}</dl>;
}

function Stat({ term, children, className }: { term: string; children: ReactNode; className?: string }) {
	return (
		<div className="flex justify-between gap-4 py-0.5">
			<dt className="text-muted-foreground">{term}</dt>
			<dd className={cn("text-right", className)}>{children}</dd>
		</div>
	);
}

function Item({ item }: { item: SummaryItem }) {
	if (item.kind === "activity") return <Activity item={item} />;
	if (item.kind === "interest") return <Interest item={item} />;
	return <Money item={item} />;
}

// Lower is better here, so a drop is green.
function Interest({ item }: { item: InterestItem }) {
	const better = (n: number) => directionClass[directionOf(-n)];
	return (
		<SummaryCard label={item.label} updatedAt={item.updated_at}>
			<Headline>{dollars(item.value)}</Headline>
			<Stats>
				<Stat term={monthLabel(item.month)}>{dollars(item.per_day)}/day</Stat>
				{item.change !== null && item.previous_month && (
					<Stat term={`vs ${monthLabel(item.previous_month)}`} className={better(item.change)}>
						{dollars(item.change, true)}
					</Stat>
				)}
				{item.so_far && <Stat term={`${monthLabel(item.so_far.month)} so far`}>{dollars(item.so_far.value)}</Stat>}
				{item.loans_estimated !== null && <Stat term="loans (est.)">{dollars(item.loans_estimated)}/mo</Stat>}
			</Stats>
			{item.history && <TrendLine points={item.history} goodWhen="down" format={(v) => dollars(v)} />}
		</SummaryCard>
	);
}

function Activity({ item }: { item: ActivityItem }) {
	return (
		<SummaryCard label={item.label} updatedAt={item.updated_at}>
			<Headline>{item.title}</Headline>
			<Stats>
				<Stat term="last miles">{item.detail}</Stat>
			</Stats>
		</SummaryCard>
	);
}

// A year of months as a line, green when it moved the good way (goodWhen). Hovering (or arrow
// keys once focused) snaps a hairline to the nearest month and shows its value, value first. Older cached summaries may not carry
// history, hence the guards.
function TrendLine({
	points,
	goodWhen = "up",
	format = thousands,
}: {
	points: { month: string; value: number }[];
	goodWhen?: "up" | "down";
	format?: (value: number) => string;
}) {
	if (points.length < 2) return null;
	const delta = points.at(-1)!.value - points[0].value;
	const trend = directionOf(goodWhen === "up" ? delta : -delta);
	const config = {
		value: {
			label: "Value",
			color: trend === "up" ? "var(--up)" : trend === "down" ? "var(--down)" : "var(--muted-foreground)",
		},
	} satisfies ChartConfig;
	return (
		<ChartContainer config={config} className="mb-1 aspect-auto h-16 w-full">
			<LineChart data={points} margin={{ top: 6, right: 6, bottom: 6, left: 6 }} accessibilityLayer>
				<XAxis dataKey="month" hide />
				<YAxis domain={["dataMin", "dataMax"]} hide />
				<ChartTooltip
					cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1 }}
					isAnimationActive={false}
					content={
						<ChartTooltipContent
							indicator="line"
							labelFormatter={(_, payload) => monthLabel(String(payload?.[0]?.payload?.month ?? ""))}
							formatter={(value) => <span className="font-semibold text-foreground">{format(Number(value))}</span>}
						/>
					}
				/>
				<Line
					type="linear"
					dataKey="value"
					stroke="var(--color-value)"
					strokeWidth={2}
					dot={false}
					activeDot={{ r: 4, fill: "var(--color-value)", stroke: "var(--background)", strokeWidth: 2 }}
					isAnimationActive={false}
				/>
			</LineChart>
		</ChartContainer>
	);
}

function Money({ item }: { item: MoneyItem }) {
	const perMonth = (n: number | null | undefined, months: number) =>
		n === null || n === undefined ? null : (
			<span className={directionClass[directionOf(n)]} key={months}>
				{signedDollars(n)}/mo <span className="text-muted-foreground">({months} mo)</span>
			</span>
		);
	const trend = [perMonth(item.avg_change_3m, 3), perMonth(item.avg_change_6m, 6)].filter(Boolean);
	return (
		<SummaryCard label={item.label} updatedAt={item.updated_at}>
			<Headline>{thousands(item.value)}</Headline>
			<Stats>
				{item.change !== null && item.previous_month && (
					<Stat term={`vs ${monthLabel(item.previous_month)}`} className={directionClass[directionOf(item.change)]}>
						{signedDollars(item.change)}
					</Stat>
				)}
				{item.change_since_first_pct != null && item.first_month && (
					<Stat
						term={`since ${monthLabel(item.first_month)}`}
						className={directionClass[directionOf(item.change_since_first_pct)]}
					>
						{item.change_since_first_pct > 0 ? "+" : ""}
						{item.change_since_first_pct}%
					</Stat>
				)}
				{trend.length > 0 && (
					<Stat term="trend">{trend.reduce<ReactNode[]>((acc, el, i) => (i ? [...acc, " · ", el] : [el]), [])}</Stat>
				)}
			</Stats>
			{item.history && <TrendLine points={item.history} />}
		</SummaryCard>
	);
}

export function App() {
	const [summary, setSummary] = useState<Summary | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		fetch("/api/summary")
			.then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
			.then((body: Summary) => setSummary(body))
			.catch((err: Error) => setError(err.message));
	}, []);

	const note = "text-sm text-muted-foreground";
	return (
		<main className="mx-auto max-w-[52rem] px-5 py-12">
			<h1 className="mb-10 text-base font-normal text-muted-foreground">data.usmanity.com</h1>
			{error && <p className={note}>Couldn't load the data ({error}).</p>}
			{!error && !summary && <p className={note}>Loading…</p>}
			{summary && summary.items.length === 0 && <p className={note}>Nothing here yet.</p>}
			{summary && summary.items.length > 0 && (
				<section className="grid grid-cols-[repeat(auto-fill,minmax(15rem,1fr))] gap-5">
					{summary.items.map((item) => (
						<Item key={item.id} item={item} />
					))}
				</section>
			)}
		</main>
	);
}
