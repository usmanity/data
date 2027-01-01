import { type ReactNode, useEffect, useRef, useState } from "react";
import { Area, AreaChart, Bar, BarChart, Cell, LabelList, ReferenceLine, XAxis, YAxis } from "recharts";
import { type ChartConfig, ChartContainer, ChartTooltip, ChartTooltipContent } from "@/components/ui/chart";
import { cn } from "@/lib/utils";
import type { ActivityItem, DtiItem, FeedsItem, HealthItem, InterestItem, MoneyItem, PaceItem, Summary, SupportItem, SystemsItem } from "../shared/summary.ts";

// Type roles: labels and headings are Inter (the default sans); every figure, date and reading is Iosevka
// via `font-mono`, with `tracking-wide` because Iosevka is narrow.
const data = "font-mono tracking-wide";

// -123000 → "−$123K"
function thousands(dollars: number): string {
	const k = Math.round(dollars / 1000);
	return `${k < 0 ? "−" : ""}$${Math.abs(k).toLocaleString("en-US")}K`;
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

// One freshness scheme for the whole page: "Updated 3 min ago" while a reading is under two days old, then its date.
function stampText(seconds: number, now = Date.now() / 1000, word = "Updated"): string {
	const s = Math.max(0, Math.round(now - seconds));
	if (s < 90) return `${word} just now`;
	if (s < 5400) return `${word} ${Math.round(s / 60)} min ago`;
	if (s < 172800) return `${word} ${Math.round(s / 3600)} h ago`;
	return `${word} ${dayLabel(seconds)}`;
}
// A tile whose newest reading is older than this is drawn as an outline instead of a filled tile.
const STALE_SECONDS = 21 * 86400;

// The page keeps its own clock (every 30 s) so an "ago" never freezes while the tab stays open.
function useNow(everyMs = 30000): number {
	const [now, setNow] = useState(() => Date.now() / 1000);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now() / 1000), everyMs);
		return () => clearInterval(timer);
	}, [everyMs]);
	return now;
}
function Stamp({ at, word, className }: { at: number; word?: string; className?: string }) {
	const now = useNow();
	return <p className={cn(data, "text-xs text-muted-foreground", className)}>{stampText(at, now, word)}</p>;
}

type Direction = "up" | "down" | "flat";
const directionOf = (n: number): Direction => (n > 0 ? "up" : n < 0 ? "down" : "flat");
const directionText: Record<Direction, string> = { up: "text-up", down: "text-down", flat: "text-muted-foreground" };
const directionPill: Record<Direction, string> = {
	up: "bg-up/10 text-up",
	down: "bg-down/10 text-down",
	flat: "bg-foreground/5 text-muted-foreground",
};

// A page section: a heading over its content.
function Section({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section aria-label={title}>
<h2 className="mb-4 text-lg font-semibold tracking-tight">{title}</h2>
			{children}
		</section>
	);
}

// A tile in a section. Tiles share a row and wrap: `grow` sets how much of the row each prefers.
// `updated` (unix seconds) puts "Updated <date>" on the right of the header, so it takes no row of its own; `note`
// puts any text there instead. `dashed` marks a tile that is only in the private view.
function Tile({
	label,
	grow = 1,
	updated,
	note,
	dashed,
	hideLabel,
	className,
	children,
}: {
	label: string;
	grow?: number;
	updated?: number;
	// A timestamp (unix seconds) shows as a freshness stamp; text shows as it is.
	note?: number | string;
	dashed?: boolean;
	// Keep the label for screen readers but don't draw it (the section heading already says it).
	hideLabel?: boolean;
	className?: string;
	children: ReactNode;
}) {
	return (
		<article
			aria-label={label}
			style={{ flex: `${grow} 1 ${grow > 1 ? "30rem" : "17rem"}` }}
			className={cn(
				"flex min-w-0 flex-col rounded-2xl p-5 sm:rounded-3xl sm:p-7",
				// A reading weeks old stops posing as live: the fill goes, an outline stays.
				updated && Date.now() / 1000 - updated > STALE_SECONDS ? "border border-border" : "bg-muted",
				dashed && "border border-dashed border-border",
				className,
			)}
		>
			<div className={cn("flex flex-wrap items-baseline justify-between gap-x-4", hideLabel && "justify-end")}>
				<h3 className={cn("text-[0.9375rem] font-medium text-muted-foreground", hideLabel && "sr-only")}>{label}</h3>
{typeof note === "string" ? (
					<p className={cn(data, "text-xs text-muted-foreground")}>{note}</p>
				) : note ? (
					<Stamp at={note} />
				) : updated ? (
					<Stamp at={updated} />
				) : null}
			</div>
			{children}
		</article>
	);
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
	return (
		<button
			type="button"
			aria-pressed={active}
			onClick={onClick}
			className={cn(
				"min-h-9 rounded-full px-3.5 text-[0.8125rem] sm:min-h-8",
				active ? "bg-foreground font-medium text-background" : "bg-background text-muted-foreground hover:text-foreground",
			)}
		>
			{children}
		</button>
	);
}

function Pill({ direction, children }: { direction: Direction; children: ReactNode }) {
	return <span className={cn(data, "rounded-full px-3 py-1.5 text-[0.8125rem]", directionPill[direction])}>{children}</span>;
}

// A year of months as a line, green when it moved the good way (goodWhen). Hovering (or arrow keys once
// focused) snaps a hairline to the nearest month and shows its value. Older cached summaries may not carry
// history, hence the guards.
function TrendLine({
	points,
	goodWhen = "up",
	format = thousands,
	className = "h-16",
	zero = false,
	labelOf = monthLabel,
	domain,
	color,
	name = "Value",
	wrapClassName,
	edges = true,
	edgeOf,
}: {
	points: { month: string; value: number }[];
	goodWhen?: "up" | "down";
	format?: (value: number) => string;
	className?: string;
	// Include $0 in the range, draw a dashed line there, and fill between it and the line (net worth, which
	// sits below zero: the fill hangs down from the zero line).
	zero?: boolean;
	// How a point's `month` key reads in the tooltip (support passes days here).
	labelOf?: (key: string) => string;
	// A fixed colour, for a series where going up or down isn't good or bad (screen time, sleep).
	color?: string;
	// A fixed value range instead of fitting the data (support is always 0-100).
	domain?: [number, number];
	// What the chart plots: it names the series for screen readers and the tooltip.
	name?: string;
	// Layout classes for the chart's wrapper (the other classes size the chart itself).
	wrapClassName?: string;
	// Start and end of the span under the graph, so a reader knows what time it covers.
	edges?: boolean;
	edgeOf?: (key: string) => string;
}) {
	if (points.length < 2) return null;
	const first = points[0];
	const last = points.at(-1)!;
	const values = points.map((p) => p.value);
	const edgeLabel = edgeOf ?? labelOf;
	const delta = last.value - first.value;
	const trend = directionOf(goodWhen === "up" ? delta : -delta);
	const config = {
		value: {
			label: name,
			color: color ?? (trend === "up" ? "var(--up)" : trend === "down" ? "var(--down)" : "var(--muted-foreground)"),
		},
	} satisfies ChartConfig;
	return (
		<div role="group" aria-label={name} className={cn("min-w-0", wrapClassName)}>
		<p className="sr-only">
			{name}: {format(first.value)} on {labelOf(first.month)}, now {format(last.value)} on {labelOf(last.month)}; lowest{" "}
			{format(Math.min(...values))}, highest {format(Math.max(...values))}.
		</p>
		<ChartContainer config={config} className={cn("block aspect-auto w-full min-w-0", className)}>
			<AreaChart data={points} margin={{ top: zero ? 22 : 8, right: 0, bottom: 0, left: 0 }} accessibilityLayer>
				<XAxis dataKey="month" hide />
				<YAxis
						domain={domain ?? (zero ? [(min: number) => Math.min(min, 0), (max: number) => Math.max(max, 0)] : ["dataMin", "dataMax"])}
						hide
					/>
					{zero && (
						<ReferenceLine
							y={0}
							stroke="var(--muted-foreground)"
							strokeDasharray="4 4"
							strokeOpacity={0.7}
							label={{ value: "$0", position: "insideBottomRight", fill: "var(--muted-foreground)", fontSize: 11 }}
						/>
					)}
				<ChartTooltip
					cursor={{ stroke: "var(--muted-foreground)", strokeWidth: 1 }}
					isAnimationActive={false}
					content={
						<ChartTooltipContent
							indicator="line"
							hideLabel
							// A custom formatter replaces the whole row, including the date the tooltip would nest in it for a single
							// series, so the date is written here, beside the value.
							formatter={(value, _name, item) => (
								<span className="flex w-full items-baseline justify-between gap-5">
									<span className="text-muted-foreground">{labelOf(String(item?.payload?.month ?? ""))}</span>
									<span className={cn(data, "font-semibold text-foreground")}>{format(Number(value))}</span>
								</span>
							)}
						/>
					}
				/>
				<Area
					type="linear"
					dataKey="value"
					stroke="var(--color-value)"
					strokeWidth={2.5}
					fill="var(--color-value)"
					fillOpacity={0.1}
					baseValue={zero ? 0 : "dataMin"}
					dot={false}
					activeDot={{ r: 4, fill: "var(--color-value)", stroke: "var(--background)", strokeWidth: 2 }}
					isAnimationActive={false}
				/>
			</AreaChart>
		</ChartContainer>
		{edges && (
			<div className={cn(data, "mt-1.5 flex justify-between gap-3 text-xs text-muted-foreground")} aria-hidden>
				<span>{edgeLabel(first.month)}</span>
				<span>{edgeLabel(last.month)}</span>
			</div>
		)}
		</div>
	);
}

function ExtraRow({ term, children }: { term: string; children: ReactNode }) {
	return (
		<div className="flex justify-between gap-3">
			<dt className="text-muted-foreground">{term}</dt>
			<dd>{children}</dd>
		</div>
	);
}

function Money({ item }: { item: MoneyItem }) {
	const perMonth = (n: number | null | undefined, months: number) =>
		n === null || n === undefined ? null : (
			<Pill key={months} direction={directionOf(n)}>
				{signedDollars(n)}/mo · {months}-mo avg
			</Pill>
		);
	const averages = [perMonth(item.avg_change_3m, 3), perMonth(item.avg_change_6m, 6)].filter(Boolean);
	return (
		<Tile label={item.label} grow={2} updated={item.updated_at} className="@container">
			{/* Stacked while the tile is narrow; number and pills beside a big chart once it is wide (a container
			    query on the tile, so it also works when another tile shares the row). */}
			<div className="mt-4 flex flex-col gap-6 @2xl:flex-row @2xl:items-center @2xl:gap-12">
				<div className="@2xl:w-[19rem] @2xl:shrink-0">
					<p className={cn(data, "text-6xl leading-none font-bold sm:text-7xl")}>{thousands(item.value)}</p>
					{/* How it changed: against last month and against the start. */}
					<div className="mt-5 flex flex-wrap gap-2">
						{item.change !== null && item.previous_month && (
							<Pill direction={directionOf(item.change)}>
								{signedDollars(item.change)} vs {monthLabel(item.previous_month)}
							</Pill>
						)}
						{item.change_since_first_pct != null && item.first_month && (
							<Pill direction={directionOf(item.change_since_first_pct)}>
								{item.change_since_first_pct > 0 ? "+" : ""}
								{item.change_since_first_pct}% since {monthLabel(item.first_month)}
							</Pill>
						)}
					</div>
					{/* Its own area: the average monthly change. */}
					{averages.length > 0 && (
						<div className="mt-4 border-t border-border pt-4">
<p className="mb-2 text-xs text-muted-foreground">Average monthly change</p>
							<div className="flex flex-wrap gap-2">{averages}</div>
						</div>
					)}
					{item.extra && (
						<div className="mt-4 border-t border-dashed border-border pt-4">
							<p className="mb-2 text-xs text-muted-foreground">Private</p>
							<dl className={cn(data, "space-y-1 text-[0.8125rem]")}>
								<ExtraRow term="Exact">{dollars(item.extra.net_worth)}</ExtraRow>
								<ExtraRow term="Low">
									{dollars(Math.round(item.extra.low.value))} · {monthLabel(item.extra.low.month)}
								</ExtraRow>
								<ExtraRow term="High">
									{dollars(Math.round(item.extra.high.value))} · {monthLabel(item.extra.high.month)}
								</ExtraRow>
							</dl>
						</div>
					)}
				</div>
{item.history && <TrendLine points={item.history} zero name="Net worth" wrapClassName="@2xl:flex-1" className="h-44 @2xl:h-60" />}
			</div>
		</Tile>
	);
}

// -2290 → "−$2,290", 640 → "+$640"
const signedPerDay = (n: number) => (n === 0 ? "$0" : `${n < 0 ? "−" : "+"}$${Math.abs(n).toLocaleString("en-US")}`);

// Net worth change per day, extrapolated from the monthly snapshots. The aim is the number itself: closer to zero, then
// above it, so the graph is the rate at each month with a zero line to climb toward.
function Pace({ item }: { item: PaceItem }) {
	// Two views of the same rate: month by month (the long view) and day by day over the last 30 days (am I moving up or down
	// right now). The daily view is there once daily readings reach 90 days back.
	const [view, setView] = useState<"monthly" | "daily">("monthly");
	const showDaily = view === "daily" && item.daily !== null;
	const trendPill = (label: string, n: number | null) =>
		n === null ? null : (
			<Pill key={label} direction={directionOf(n)}>
				{signedPerDay(n)}/day · {label}
			</Pill>
		);
	// Against a month ago: moving toward zero (or above it) is the good direction, whichever side it is on.
	const better = item.previous === null ? null : item.per_day - item.previous;
	return (
		<Tile label={item.label} updated={item.updated_at}>
			<p className={cn(data, "mt-4 text-5xl leading-none font-bold")}>
				{signedPerDay(item.per_day)}
				<span className="ml-2 text-sm font-normal text-muted-foreground">/ day</span>
			</p>
			<p className="mt-2 text-xs text-muted-foreground">
				Over the last {item.window_days} days, to {dayLabel(item.as_of)}
			</p>
			<div className="mt-4 flex flex-wrap gap-2">
				{better !== null && <Pill direction={directionOf(better)}>{signedPerDay(better)}/day vs a month ago</Pill>}
				{trendPill("6 months", item.avg_6m)}
				{trendPill("12 months", item.avg_12m)}
			</div>
			{item.daily && (
				<div role="group" aria-label="Range" className="mt-5 flex gap-1">
					<Chip active={view === "monthly"} onClick={() => setView("monthly")}>
						Monthly
					</Chip>
					<Chip active={view === "daily"} onClick={() => setView("daily")}>
						Last 30 days
					</Chip>
				</div>
			)}
			<TrendLine
				points={showDaily ? item.daily!.map((d) => ({ month: d.day, value: d.value })) : item.history}
				labelOf={showDaily ? (day) => dayLabel(Date.parse(`${day}T12:00:00Z`) / 1000) : monthLabel}
				edgeOf={showDaily ? (day) => dayKeyLabel(day) : undefined}
				// The monthly view keeps a $0 line to climb toward; the 30-day view fits the data, so a small move up or down is visible.
				zero={!showDaily}
				format={signedPerDay}
				name={showDaily ? "Net worth change per day, last 30 days" : "Net worth change per day, by month"}
				className={cn("h-36", item.daily ? "mt-3" : "mt-6")}
			/>
		</Tile>
	);
}

// Lower is better here, so a drop is green.
function Interest({ item }: { item: InterestItem }) {
	return (
		<Tile label={`${item.label} · ${monthLabel(item.month)}${item.private ? " · private" : ""}`} updated={item.updated_at}>
			<p className={cn(data, "mt-4 text-6xl leading-none font-bold")}>{dollars(item.value)}</p>
			<dl className={cn(data, "mt-4 space-y-1 text-[0.8125rem] text-muted-foreground")}>
				<div>{dollars(item.per_day)}/day</div>
				{item.change !== null && item.previous_month && (
					<div>
						<span className={directionText[directionOf(-item.change)]}>{dollars(item.change, true)}</span> vs{" "}
						{monthLabel(item.previous_month)}
					</div>
				)}
				{item.so_far && (
					<div>
						{monthLabel(item.so_far.month)} so far {dollars(item.so_far.value)}
					</div>
				)}
				{item.loans_estimated !== null && <div>loans ~{dollars(item.loans_estimated)}/mo</div>}
			</dl>
{item.history && <TrendLine points={item.history} goodWhen="down" format={(v) => dollars(v)} name="Card interest" className="mt-6 h-20" />}
		</Tile>
	);
}

// 425 (tenths of a percent) → "42.5%"
const permillePct = (n: number) => `${(n / 10).toFixed(1)}%`;

// Debt-to-income, private view only. Lower is better, so a drop is green. It gets a row of its own: the figure on
// the left and a bar per month on the right (stacked while narrow).
function Dti({ item }: { item: DtiItem }) {
	const change = item.previous ? item.permille - item.previous.permille : null;
	const history = item.history ?? [];
	return (
		<Tile label={`${item.label} · ${monthLabel(item.month)}`} updated={item.updated_at} dashed className="@container">
			<div className="mt-4 flex flex-col gap-6 @2xl:flex-row @2xl:items-end @2xl:gap-12">
				<div className="@2xl:w-[19rem] @2xl:shrink-0">
					<p className={cn(data, "text-6xl leading-none font-bold sm:text-7xl")}>{permillePct(item.permille)}</p>
					<p className="mt-2 text-xs text-muted-foreground">
						Debt payments as a share of {item.income_basis === "net" ? "take-home" : "pre-tax"} pay · lower is better
					</p>
					{change !== null && item.previous && (
						<div className="mt-4 flex flex-wrap gap-2">
							<Pill direction={directionOf(-change)}>
								{change > 0 ? "+" : change < 0 ? "−" : "±"}
								{(Math.abs(change) / 10).toFixed(1)} pts vs {monthLabel(item.previous.month)}
							</Pill>
						</div>
					)}
					<p className="mt-4 text-xs text-muted-foreground">Private view only.</p>
				</div>
				{history.length > 0 && <DtiBars history={history} current={item.month} />}
			</div>
		</Tile>
	);
}

// One bar per month, its percentage on top. The month shown in the figure is solid, earlier months muted, and
// projected months (entered ahead) only outlined, so a plan never reads as a result.
function DtiBars({ history, current }: { history: NonNullable<DtiItem["history"]>; current: string }) {
	const points = history.map((h) => ({ month: h.month, value: h.permille / 10, projected: h.projected }));
	const config = { value: { label: "Debt-to-income", color: "var(--foreground)" } } satisfies ChartConfig;
	const shortMonth = (m: string) => {
		const [y, mo] = m.split("-").map(Number);
		return new Date(Date.UTC(y, mo - 1)).toLocaleString("en-US", { month: "short", timeZone: "UTC" }) + ` ’${String(y).slice(2)}`;
	};
	return (
		<div role="group" aria-label="Debt-to-income by month" className="min-w-0 @2xl:flex-1">
			<p className="sr-only">
				Debt-to-income by month: {points.map((p) => `${monthLabel(p.month)} ${p.value.toFixed(1)}%${p.projected ? " (projected)" : ""}`).join(", ")}.
			</p>
			<ChartContainer config={config} className="block aspect-auto h-44 w-full min-w-0 @2xl:h-56">
				<BarChart data={points} margin={{ top: 22, right: 0, bottom: 0, left: 0 }} accessibilityLayer>
					<XAxis
						dataKey="month"
						tickFormatter={shortMonth}
						tickLine={false}
						axisLine={false}
						interval="preserveStartEnd"
						tick={{ fill: "var(--muted-foreground)", fontSize: 11, fontFamily: "var(--font-mono)" }}
					/>
					<YAxis hide domain={[0, (max: number) => Math.max(max, 50)]} />
					<ChartTooltip
						cursor={{ fill: "var(--foreground)", fillOpacity: 0.06 }}
						isAnimationActive={false}
						content={
							<ChartTooltipContent
								hideIndicator
								labelFormatter={(_, payload) => {
									const p = payload?.[0]?.payload as { month?: string; projected?: boolean } | undefined;
									return `${monthLabel(String(p?.month ?? ""))}${p?.projected ? " · projected" : ""}`;
								}}
								formatter={(value) => <span className={cn(data, "font-semibold text-foreground")}>{Number(value).toFixed(1)}%</span>}
							/>
						}
					/>
					<Bar dataKey="value" radius={[3, 3, 0, 0]} maxBarSize={56} isAnimationActive={false}>
						<LabelList
							dataKey="value"
							position="top"
							formatter={(v: unknown) => `${Number(v).toFixed(1)}%`}
							fill="var(--muted-foreground)"
							fontSize={11}
							fontFamily="var(--font-mono)"
						/>
						{points.map((p) => (
							<Cell
								key={p.month}
								fill="var(--foreground)"
								fillOpacity={p.projected ? 0.08 : p.month === current ? 0.9 : 0.45}
								stroke={p.projected ? "var(--muted-foreground)" : "none"}
								strokeDasharray={p.projected ? "4 3" : undefined}
							/>
						))}
					</Bar>
				</BarChart>
			</ChartContainer>
			{points.some((p) => p.projected) && (
				<p className="mt-1.5 text-xs text-muted-foreground">Outlined bars are projections.</p>
			)}
		</div>
	);
}

// One tile per active bike: type on top, name, make and model, then the odometer.
function Activity({ item }: { item: ActivityItem }) {
	const entries = item.entries?.length
		? item.entries
		: [{ title: item.title, subtitle: null, kind: item.label, detail: item.detail, logged_at: item.updated_at, since: null }];
	return (
		<>
			{entries.map((e) => (
				<Tile
					key={e.title}
					label={e.kind ? e.kind.charAt(0).toUpperCase() + e.kind.slice(1) : item.label}
					updated={e.logged_at ?? undefined}
				>
					<div className="mt-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3 sm:mt-5 sm:block">
						<div>
							<p className="text-2xl leading-tight font-bold tracking-tight sm:text-3xl">{e.title}</p>
							{e.subtitle && <p className="mt-1 text-sm text-muted-foreground">{e.subtitle}</p>}
						</div>
						{e.detail && <p className={cn(data, "text-3xl leading-none font-medium sm:mt-6 sm:text-4xl")}>{e.detail}</p>}
					</div>
					{e.since && (
						<p className={cn(data, "mt-3 text-xs text-muted-foreground sm:mt-4")}>
							Tracked since {monthLabel(new Date(e.since * 1000).toISOString().slice(0, 7))}
						</p>
					)}
				</Tile>
			))}
		</>
	);
}

// Percent and temperature readings get a thin bar on a 0-100 scale; speeds and latencies have no natural
// scale, so they stay plain numbers.
const hasBar = (unit: string | null) => unit === "%" || unit === "°C";

// 41.04 → "41", 1.1 → "1.1": whole numbers from 10 up, one decimal below.
const rounded = (value: number) => (value < 10 ? String(Math.round(value * 10) / 10) : String(Math.round(value)));

// Uptime counts up on the page, once a second. The hub only reports every 5 minutes, so the page counts forward
// from the reading's own timestamp. If the reading is older than FRESH_SECONDS (the device went quiet), it stops
// and shows the last known value instead of counting for a machine that may be down.
const FRESH_SECONDS = 15 * 60;

function duration(total: number): string {
	const d = Math.floor(total / 86400);
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${d > 0 ? `${d}d ` : ""}${pad(Math.floor((total % 86400) / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(Math.floor(total % 60))}`;
}

function LiveUptime({ value, at }: { value: number; at: number }) {
	const [now, setNow] = useState(() => Date.now() / 1000);
	const live = now - at < FRESH_SECONDS;
	useEffect(() => {
		if (!live) return;
		const timer = setInterval(() => setNow(Date.now() / 1000), 1000);
		return () => clearInterval(timer);
	}, [live]);
	// role="timer" is not announced as it changes, so a screen reader isn't read the seconds.
	return <span role="timer">{duration(live ? value + Math.max(0, now - at) : value)}</span>;
}

// Systems: one hairline row per device, under a generic name. Readings sit across the middle and the
// newest one's age on the right. No status colours or alerts: a computer that has gone quiet is dimmed and
// marked "Offline", and every reading reads "Unknown" because the last values may no longer be true (no red,
// nothing flashing).
// `unreachable`: the edge could not reach the hub, so what is shown is the last copy it kept (`lastContact`, unix
// seconds). Nothing can be known about a device then, so every device that can go offline reads as offline.
function Systems({ item, unreachable, lastContact }: { item: SystemsItem; unreachable: boolean; lastContact: number | null }) {
	const now = useNow();
	return (
		<Section title={item.label}>
			<div className="border-t border-border">
				{[...item.machines].sort((a, b) => (b.seen_at ?? 0) - (a.seen_at ?? 0)).map((m) => {
					// A computer that is only in the private view has no public readings: its own readings are the row.
					const shown = m.metrics.length > 0 ? m.metrics : (m.extra?.readings ?? []);
					// The device's heartbeat is when it last reported anything, which can be far newer than its newest reading
					// (the home network checks in every 5 minutes but its speed test is daily). A device with no limit (a laptop
					// that sends battery cycles now and then) is never offline.
					const heartbeat = m.checked_in_at ?? m.seen_at;
					const silent = m.offline_after != null && heartbeat != null && now - heartbeat > m.offline_after;
					const offline = silent || (unreachable && m.offline_after != null);
					return (
					<div
						key={m.id}
						className={cn(
							"grid items-center gap-x-6 gap-y-4 border-b border-border py-6 md:grid-cols-[11rem_minmax(0,1fr)_10rem]",
							!m.public && "border-dashed",
						)}
					>
<h3 className="text-base font-semibold">
							{m.label}
							{offline && (
								<span className="mt-1 flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
									<span className="size-2 rounded-full border border-muted-foreground" aria-hidden />
									{unreachable && !silent ? "Can't reach home" : "Offline"}
								</span>
							)}
							{!m.public && <span className="block text-xs font-normal text-muted-foreground">private view only</span>}
						</h3>
<dl className="grid grid-cols-2 gap-x-6 gap-y-4 md:grid-cols-4">
							{shown.map((x, i) => {
								// A reading is unknown when its device is offline or it is older than its own limit (a speed test that has
								// not run for 36 hours). With no limit it always shows its last value.
								const limit = "stale_after" in x ? (x.stale_after as number | null) : null;
								const stale = limit != null && now - x.at > limit;
								const unknown = offline || stale;
								// A reading much older than its device's last check-in says how old it is.
								const age = !unknown && heartbeat != null && heartbeat - x.at > 3600 ? stampText(x.at, now, "").trim() : null;
								return (
								<div key={x.metric}>
									<dt className="text-xs text-muted-foreground">
										{x.label}
									</dt>
									<dd className={cn(data, "mt-0.5 text-xl font-bold", unknown && "font-normal text-muted-foreground")}>
										{unknown ? (
											// A reading that is no longer known: a dithered bar loads, flashes, and settles to gray (index.css).
											<span
												role="img"
												aria-label="Unknown"
												className="dither my-1 block h-5 w-[5.5rem]"
												style={{ animationDelay: `${i * 140}ms` }}
											/>
										) : x.metric === "uptime_s" ? (
											<LiveUptime value={x.value} at={x.at ?? 0} />
										) : (
											<>
												{rounded(x.value)}
												{x.unit &&
													(hasBar(x.unit) ? (
														x.unit
													) : (
														<span className="ml-1 text-xs font-normal text-muted-foreground">{x.unit}</span>
													))}
											</>
										)}
									</dd>
									{age && <p className={cn(data, "mt-1 text-xs text-muted-foreground")}>{age}</p>}
									{!unknown && hasBar(x.unit) && (
										<div className="mt-2 h-[3px] rounded-full bg-border" aria-hidden>
											<div
												className="h-full rounded-full bg-foreground/70"
												style={{ width: `${Math.min(100, Math.max(1, x.value))}%` }}
											/>
										</div>
									)}
								</div>
							);
							})}
						</dl>
							{unreachable && lastContact && m.offline_after != null ? (
								<Stamp at={lastContact} word="Last heard" className="md:text-right" />
							) : heartbeat ? (
								<Stamp at={heartbeat} className="md:text-right" />
							) : null}
						{m.extra && m.metrics.length > 0 && (
							<details className="md:col-span-3">
								<summary className="cursor-pointer text-xs text-muted-foreground">
									Private: {m.extra.name} · {m.extra.readings.length} more readings
								</summary>
								<dl
									className={cn(
										data,
										"mt-3 grid grid-cols-[repeat(auto-fill,minmax(18rem,1fr))] gap-x-8 text-xs",
									)}
								>
									{m.extra.readings.map((r) => (
										<div key={r.metric} className="flex justify-between gap-3 border-b border-dashed border-border py-1">
											<dt className="truncate text-muted-foreground">{r.label}</dt>
											<dd className="shrink-0">
												{r.unit === "s" ? duration(r.value) : rounded(r.value)}
												{r.unit && r.unit !== "s" && <span className="ml-1 text-muted-foreground">{r.unit}</span>}
											</dd>
										</div>
									))}
								</dl>
							</details>
						)}
					</div>
					);
				})}
			</div>
		</Section>
	);
}

// Support: a Tremor-style category bar, five segments from red (0, stressed, alone) to green (100, happy,
// content, healthy) with a marker at the current level. Small on purpose.
const SUPPORT_SEGMENTS = [
	"var(--down)",
	"color-mix(in oklab, var(--down) 45%, #e0a526)",
	"#e0a526",
	"color-mix(in oklab, var(--up) 45%, #e0a526)",
	"var(--up)",
];

function Support({ item }: { item: SupportItem }) {
	const value = Math.min(100, Math.max(0, item.value));
	return (
		<Section title={item.label}>
			<Tile label="How supported I feel" hideLabel updated={item.updated_at} className="@container">
				<div className="mt-4 flex flex-col gap-6 @2xl:flex-row @2xl:items-center @2xl:gap-12">
				<div className="@2xl:w-[19rem] @2xl:shrink-0">
				<div className="flex items-baseline">
					<p className={cn(data, "text-5xl leading-none font-bold")}>
						{value}
						<span className="ml-1.5 text-sm font-normal text-muted-foreground">/ 100</span>
					</p>
				</div>
				<div
					role="meter"
					aria-label="How supported I feel right now"
					aria-valuemin={0}
					aria-valuemax={100}
					aria-valuenow={value}
					aria-valuetext={`${value} out of 100, from stressed (0) to content (100)`}
					className="relative mt-5"
				>
					<div className="flex gap-1">
						{SUPPORT_SEGMENTS.map((color) => (
							<div key={color} className="h-2 flex-1 rounded-full" style={{ background: color }} />
						))}
					</div>
					{/* The marker: a ring that sits on the bar, kept inside the ends so it never overhangs. */}
					<div
						className="absolute top-1/2 size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-[3px] border-foreground bg-background shadow"
						style={{ left: `calc(0.5rem + (100% - 1rem) * ${value / 100})` }}
					/>
				</div>
				</div>
				{item.history && item.history.length > 1 && (
					<div className="min-w-0 flex-1">
						<TrendLine
							points={item.history.map((h) => ({ month: h.day, value: h.value }))}
							labelOf={(day) => dayLabel(Date.parse(`${day}T12:00:00Z`) / 1000)}
							edgeOf={(day) => dayKeyLabel(day)}
							domain={[0, 100]}
							format={(v) => String(Math.round(v))}
							name="Support level"
							className="h-24 @2xl:h-32"
						/>
					</div>
				)}
				</div>
			</Tile>
		</Section>
	);
}

// ---- Health and screen time (private view only) -------------------------------------------------------------
// The hub sends hourly points; they are summed here into the viewer's own local days.
const pad2 = (n: number) => String(n).padStart(2, "0");
const dayKeyOf = (d: Date) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
const localKey = (ts: number) => dayKeyOf(new Date(ts * 1000));
// The last n local days as "YYYY-MM-DD", oldest first, today last.
const lastDays = (n: number) =>
	Array.from({ length: n }, (_, i) => {
		const d = new Date();
		d.setDate(d.getDate() - (n - 1 - i));
		return dayKeyOf(d);
	});
// 3725 → "1h 02m"; 540 → "9m"
const hm = (seconds: number) => {
	const m = Math.round(seconds / 60);
	return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${pad2(m % 60)}m`;
};
const dayKeyLabel = (key: string) =>
	new Date(`${key}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });

// A heart that beats at the reported rate: one beat every 60/bpm seconds (kept to a sane 30-200 bpm so a bad
// reading can't make it strobe). Still when the viewer has asked their device for reduced motion (index.css).
function Heart({ bpm }: { bpm: number }) {
	const rate = Math.min(200, Math.max(30, bpm));
	return (
		<svg
			viewBox="0 0 24 24"
className="heartbeat size-12 shrink-0 text-down"
			style={{ animationDuration: `${60 / rate}s` }}
			aria-hidden
		>
			<path
				fill="currentColor"
				d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"
			/>
		</svg>
	);
}

function HeartRate({ resting, latest }: { resting: HealthItem["resting_hr"]; latest: HealthItem["heart_rate"] }) {
	const hr = resting ?? latest;
	if (!hr) return null;
	return (
<Tile label={resting ? "Resting heart rate" : "Heart rate"} note={hr.at}>
			<div className="my-auto flex flex-col gap-3">
				<div className="flex items-center gap-4">
					<Heart bpm={hr.bpm} />
					<p className={cn(data, "text-6xl leading-none font-bold")}>
						{Math.round(hr.bpm)}
						<span className="ml-2 text-sm font-normal text-muted-foreground">bpm</span>
					</p>
				</div>
				<p className="text-xs text-muted-foreground">
					{resting ? "Latest resting reading" : "Average over the latest hour"}
				</p>
			</div>
		</Tile>
	);
}

// Daily bars; the last (today) is solid, the rest muted. Hover for the day's value.
function DayBars({ points, format, name, className = "h-32" }: {
	points: { day: string; value: number }[];
	format: (value: number) => string;
	name: string;
	className?: string;
}) {
	const config = { value: { label: name, color: "var(--muted-foreground)" } } satisfies ChartConfig;
	const first = points[0];
	const last = points.at(-1);
	return (
		<div role="group" aria-label={name}>
		{first && last && (
			<p className="sr-only">
				{name}: {points.map((p) => `${dayKeyLabel(p.day)} ${format(p.value)}`).join(", ")}.
			</p>
		)}
		<ChartContainer config={config} className={cn("block aspect-auto w-full min-w-0", className)}>
			<BarChart data={points} margin={{ top: 4, right: 0, bottom: 0, left: 0 }} accessibilityLayer>
				<XAxis dataKey="day" hide />
				<YAxis hide domain={[0, "dataMax"]} />
				<ChartTooltip
					cursor={{ fill: "var(--foreground)", fillOpacity: 0.06 }}
					isAnimationActive={false}
					content={
						<ChartTooltipContent
							hideIndicator
							labelFormatter={(_, payload) => dayKeyLabel(String(payload?.[0]?.payload?.day ?? ""))}
							formatter={(value) => <span className={cn(data, "font-semibold text-foreground")}>{format(Number(value))}</span>}
						/>
					}
				/>
				<Bar dataKey="value" radius={[3, 3, 0, 0]} isAnimationActive={false}>
					{points.map((p, i) => (
						<Cell key={p.day} fill="var(--foreground)" fillOpacity={i === points.length - 1 ? 0.9 : 0.45} />
					))}
				</Bar>
			</BarChart>
		</ChartContainer>
		{first && last && (
			<div className={cn(data, "mt-1.5 flex justify-between gap-3 text-xs text-muted-foreground")} aria-hidden>
				<span>{dayKeyLabel(first.day)}</span>
				<span>{dayKeyLabel(last.day)}</span>
			</div>
		)}
		</div>
	);
}

// Adds hourly points into the viewer's local days. (Sleep is keyed by the day the night ended.)
function sumPerDay(points: { ts: number; value: number }[]) {
	const perDay = new Map<string, number>();
	for (const p of points) perDay.set(localKey(p.ts), (perDay.get(localKey(p.ts)) ?? 0) + p.value);
	return perDay;
}
const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

// Steps arrive as daily totals (days in the owner's timezone, today partial and last), so nothing here is hourly.
function Steps({ days, at }: { days: NonNullable<HealthItem["steps_daily"]>; at: number }) {
	const whole = (n: number) => Math.round(n).toLocaleString("en-US");
	const today = days.at(-1);
	const average = mean(days.slice(0, -1).filter((d) => d.value > 0).map((d) => d.value));
	return (
<Tile label="Steps" note={at}>
			<p className={cn(data, "mt-4 text-5xl leading-none font-bold")}>{whole(today?.value ?? 0)}</p>
			<p className="mt-2 text-xs text-muted-foreground">today so far</p>
			<p className="mt-6 text-xs text-muted-foreground">
				Daily, last {days.length} days{average !== null && <> · average <span className={data}>{whole(average)}</span></>}
			</p>
				<DayBars points={days} format={whole} name="Steps per day" className="mt-3 h-28" />
		</Tile>
	);
}

function Sleep({ sleep }: { sleep: NonNullable<HealthItem["sleep"]> }) {
	const perNight = sumPerDay(sleep);
	const nights = lastDays(14).map((day) => ({ day, value: perNight.get(day) ?? 0 }));
	const last = [...nights].reverse().find((n) => n.value > 0);
	const average = mean(nights.slice(-7).filter((n) => n.value > 0).map((n) => n.value));
	const [today, yesterday] = [lastDays(1)[0], lastDays(2)[0]];
	return (
<Tile label="Sleep" note={sleep.at(-1)!.ts} dashed>
			<p className={cn(data, "mt-4 text-5xl leading-none font-bold")}>{last ? hm(last.value) : "—"}</p>
			<p className="mt-2 text-xs text-muted-foreground">
				{last ? (last.day === today || last.day === yesterday ? "last night" : dayKeyLabel(last.day)) : "no recent night"}
			</p>
			<p className="mt-6 text-xs text-muted-foreground">
				Asleep per night, last 14 days{average !== null && <> · 7-night average <span className={data}>{hm(average)}</span></>}
			</p>
			<TrendLine
				points={nights.filter((n) => n.value > 0).map((n) => ({ month: n.day, value: n.value }))}
		labelOf={dayKeyLabel}
		format={hm}
		color="var(--foreground)"
		name="Sleep per night"
		className="mt-3 h-28"
			/>
		</Tile>
	);
}

function ScreenTime({ screen }: { screen: NonNullable<HealthItem["screen"]> }) {
	const [range, setRange] = useState<7 | 30>(7);
	const today = lastDays(1)[0];

	const perDay = new Map<string, number>();
	for (const p of screen.total) perDay.set(localKey(p.ts), (perDay.get(localKey(p.ts)) ?? 0) + p.value);
	const days = lastDays(range).map((day) => ({ day, value: perDay.get(day) ?? 0 }));
	const finished = days.filter((d) => d.day !== today && d.value > 0);
	const average = finished.length ? finished.reduce((sum, d) => sum + d.value, 0) / finished.length : null;

	// Today's top 3 apps, from the per-app hourly points.
	const apps = screen.apps
		.map((a) => ({ name: a.name, value: a.points.filter((p) => localKey(p.ts) === today).reduce((sum, p) => sum + p.value, 0) }))
		.filter((a) => a.value > 0)
		.sort((a, b) => b.value - a.value)
		.slice(0, 3);
	const newest = Math.max(screen.total.at(-1)?.ts ?? 0, ...screen.apps.map((a) => a.points.at(-1)?.ts ?? 0));

	return (
		<Tile label="Screen time" grow={2}note={newest || undefined} dashed className="@container">
			<div className="mt-4 flex flex-col gap-8 @2xl:flex-row @2xl:gap-12">
				<div className="@2xl:w-[19rem] @2xl:shrink-0">
					<p className={cn(data, "text-5xl leading-none font-bold")}>{hm(perDay.get(today) ?? 0)}</p>
					<p className="mt-2 text-xs text-muted-foreground">today so far</p>
					{apps.length > 0 && (
						<ol className="mt-6 space-y-3" aria-label="Top apps today">
							{apps.map((a) => (
								<li key={a.name}>
									<div className="flex items-baseline justify-between gap-3 text-sm">
										<span className="truncate font-medium">{a.name}</span>
										<span className={cn(data, "shrink-0 text-xs text-muted-foreground")}>{hm(a.value)}</span>
									</div>
									<div className="mt-1.5 h-[3px] rounded-full bg-border" aria-hidden>
										<div className="h-full rounded-full bg-foreground/70" style={{ width: `${(a.value / apps[0].value) * 100}%` }} />
									</div>
								</li>
							))}
						</ol>
					)}
				</div>
				<div className="min-w-0 flex-1">
					<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
						<p className="text-xs text-muted-foreground">
							Daily, last {range} days
							{average !== null && (
								<>
									{" · average "}
									<span className={data}>{hm(average)}</span>
								</>
							)}
						</p>
						<div role="group" aria-label="Trend range" className="flex gap-1">
							{([7, 30] as const).map((n) => (
								<Chip key={n} active={range === n} onClick={() => setRange(n)}>
									{n} days
								</Chip>
							))}
						</div>
					</div>
					<TrendLine
						points={days.filter((d) => d.day !== today && d.value > 0).map((d) => ({ month: d.day, value: d.value }))}
						labelOf={dayKeyLabel}
						format={hm}
						color="var(--foreground)"
						name="Screen time per day"
						className="mt-4 h-36"
					/>
				</div>
			</div>
		</Tile>
	);
}

function Health({ item }: { item: HealthItem }) {
	return (
		<Section title={item.label}>
			<div className="flex flex-wrap gap-4">
				<HeartRate resting={item.resting_hr} latest={item.heart_rate} />
				{item.steps_daily && <Steps days={item.steps_daily} at={item.updated_at} />}
				{item.sleep && <Sleep sleep={item.sleep} />}
				{item.screen && <ScreenTime screen={item.screen} />}
			</div>
		</Section>
	);
}

// ---- Feeds (private view only) ---------------------------------------------------------------------------------
// Data types a computer writes to with a key. There is no dedicated view for a new data type, so each gets this
// generic tile, and it says so. Each computer that writes is tracked on its own: the key decides which computer a
// reading belongs to, so the lines are per device.
const plain = (n: number) => (Number.isInteger(n) ? n.toLocaleString("en-US") : n.toLocaleString("en-US", { maximumFractionDigits: 2 }));
// A feed field name as a person would say it.
const fieldLabel = (field: string) => (field === "junk" ? "spam" : field.replace(/_/g, " "));
type FeedDevice = FeedsItem["feeds"][number]["devices"][number];

function FeedField({ f, plain: justValue }: { f: FeedDevice["fields"][number]; plain: boolean }) {
	return (
		<div className="min-w-0">
			<div className="flex items-baseline justify-between gap-3">
				<span className="truncate text-xs text-muted-foreground">{justValue ? "latest" : fieldLabel(f.field)}</span>
				<span className={cn(data, "shrink-0 text-xs text-muted-foreground")}>{stampText(f.latest.at)}</span>
			</div>
			<p className={cn(data, "mt-0.5 text-3xl leading-none font-bold")}>
				{plain(f.latest.value)}
				{f.unit && <span className="ml-1 text-sm font-normal text-muted-foreground">{f.unit}</span>}
			</p>
			<TrendLine
				points={f.points.map((p) => ({ month: String(p.ts), value: p.value }))}
				labelOf={(k) => new Date(Number(k) * 1000).toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric" })}
				format={(v) => `${plain(v)}${f.unit ? ` ${f.unit}` : ""}`}
					color="var(--foreground)"
					name={fieldLabel(f.field)}
					edges={false}
					className="mt-2 h-16"
			/>
		</div>
	);
}

// A "history" feed (a count you want to watch over time, like the email totals): a headline per device and a graph under it. The
// hub sends one point per day for the feed's whole life; the page groups them for the range chosen.
type FeedRow = FeedsItem["feeds"][number];
type Pt = { ts: number; value: number };
const RANGES = [
	{ id: "7d", label: "7 days" },
	{ id: "3m", label: "3 months" },
	{ id: "all", label: "All time" },
] as const;
type RangeId = (typeof RANGES)[number]["id"];
type Grain = "day" | "week" | "month";

const weekKeyOf = (ts: number) => {
	const d = new Date(ts * 1000);
	d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); // back to Monday
	return dayKeyOf(d);
};
const monthKeyOf = (ts: number) => {
	const d = new Date(ts * 1000);
	return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
};

// The points to draw for a range, and how they were grouped. A week or month is represented by its LAST value (a count's
// state at the end of that stretch). Short histories stay daily, so a young graph isn't two dots.
function rangePoints(daily: Pt[], range: RangeId): { points: Pt[]; grain: Grain } {
	if (daily.length === 0) return { points: [], grain: "day" };
	const DAY = 86400;
	const lastTs = daily.at(-1)!.ts;
	if (range === "7d") return { points: daily.filter((p) => p.ts > lastTs - 7 * DAY), grain: "day" };
	const windowed = range === "3m" ? daily.filter((p) => p.ts > lastTs - 92 * DAY) : daily;
	const spanDays = (windowed.at(-1)!.ts - windowed[0].ts) / DAY;
	const grain: Grain = range === "3m" ? (spanDays >= 14 ? "week" : "day") : spanDays <= 28 ? "day" : spanDays <= 730 ? "week" : "month";
	if (grain === "day") return { points: windowed, grain };
	const buckets = new Map<string, Pt>();
	for (const p of windowed) buckets.set(grain === "week" ? weekKeyOf(p.ts) : monthKeyOf(p.ts), p);
	return { points: [...buckets.values()], grain };
}

const GRAIN_WORD: Record<Grain, string> = { day: "Daily", week: "Weekly", month: "Monthly" };
const pointLabel = (grain: Grain) => (key: string) => {
	const d = new Date(Number(key) * 1000);
	return grain === "month"
		? d.toLocaleDateString("en-US", { month: "short", year: "numeric" })
		: `${grain === "week" ? "Week ending " : ""}${d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}`;
};
const signed = (n: number) => `${n > 0 ? "+" : n < 0 ? "−" : "±"}${Math.abs(Math.round(n)).toLocaleString("en-US")}`;

function HistoryTile({ feed, extra }: { feed: FeedRow; extra: boolean }) {
	const devices = feed.devices.filter((d) => d.fields.length > 0);
	const [deviceId, setDeviceId] = useState(devices[0]?.id);
	const [range, setRange] = useState<RangeId>("7d");
	const dev = devices.find((d) => d.id === deviceId) ?? devices[0];
	const note = feed.last_write_at ?? "waiting for the first write";
	if (!dev) {
		return (
			<Tile label={feed.label} grow={2} note={note} dashed={!feed.public}>
				<p className="mt-4 text-sm text-muted-foreground">Waiting for the first reading.</p>
			</Tile>
		);
	}
	const main = dev.fields[0]; // the feed's first field (total, for email) is the headline and the graph
	const others = dev.fields.slice(1);
	const { points, grain } = rangePoints(main.points, range);
	const first = points[0];
	const change = first && points.length > 1 ? main.latest.value - first.value : null;
	const values = points.map((p) => p.value);
	const lo = Math.min(...values);
	const hi = Math.max(...values);
	const pad = Math.max((hi - lo) * 0.15, 1);
	const daysKnown = main.points.length;

	return (
		<Tile label={feed.label} grow={2} note={note} dashed={!feed.public}>
			<div className={cn("flex flex-wrap items-center justify-between gap-x-4 gap-y-2", (devices.length > 1 || main.points.length >= 2) && "mt-4")}>
				{/* Choices only appear when there is something to choose. */}
				{devices.length > 1 && (
					<div role="group" aria-label="Account" className="flex flex-wrap gap-1">
						{devices.map((d) => (
							<Chip key={d.id} active={d.id === dev.id} onClick={() => setDeviceId(d.id)}>
								{d.name}
							</Chip>
						))}
					</div>
				)}
				{main.points.length >= 2 && (
					<div role="group" aria-label="Range" className="flex gap-1">
						{RANGES.map((r) => (
							<Chip key={r.id} active={range === r.id} onClick={() => setRange(r.id)}>
								{r.label}
							</Chip>
						))}
					</div>
				)}
			</div>

			<div className="mt-6 flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
				<div>
					<p className={cn(data, "text-5xl leading-none font-bold")}>{plain(main.latest.value)}</p>
					<p className="mt-2 text-xs text-muted-foreground">
{fieldLabel(main.field)}
						{change !== null && (
							<>
								{" · "}
								<span className={data}>{signed(change)}</span>
								{` since ${new Date(first.ts * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(main.latest.at - first.ts > 330 * 86400 ? { year: "numeric" } : {}) })}`}
							</>
						)}
					</p>
				</div>
				{others.length > 0 && (
					<dl className="flex flex-wrap gap-x-8 gap-y-3">
						{others.map((f) => (
							<div key={f.field}>
<dt className="text-xs text-muted-foreground">{fieldLabel(f.field)}</dt>
								<dd className={cn(data, "mt-0.5 text-xl font-bold")}>{plain(f.latest.value)}</dd>
							</div>
						))}
					</dl>
				)}
			</div>

			<div className="mt-6">
				{points.length >= 2 ? (
					<>
						<p className="text-xs text-muted-foreground">
							{GRAIN_WORD[grain]}, {range === "7d" ? "last 7 days" : range === "3m" ? "last 3 months" : "all time"}
						</p>
						<TrendLine
							points={points.map((p) => ({ month: String(p.ts), value: p.value }))}
							labelOf={pointLabel(grain)}
							edgeOf={(k) => new Date(Number(k) * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" })}
							format={plain}
							name={`${feed.label}, ${fieldLabel(main.field)}`}
							domain={[lo - pad, hi + pad]}
							color="var(--foreground)"
							className="mt-2 h-48"
						/>
					</>
				) : (
					<p className="text-sm text-muted-foreground">
						History starts here: {daysKnown} {daysKnown === 1 ? "day" : "days"} recorded. The graph and its ranges appear with the second.
					</p>
				)}
			</div>
			{extra && !feed.public && <p className="mt-4 text-xs text-muted-foreground">Private view only.</p>}
		</Tile>
	);
}

function Feeds({ item, extra }: { item: FeedsItem; extra: boolean }) {
	const history = item.feeds.filter((f) => f.view === "history");
	const generic = item.feeds.filter((f) => f.view !== "history");
	return (
		<div className="space-y-14">
			{history.map((f) => (
				<Section key={f.slug} title={f.label}>
					<div className="flex flex-wrap gap-4">
						<HistoryTile feed={f} extra={extra} />
					</div>
				</Section>
			))}
			{generic.length > 0 && (
		<Section title={item.label}>
			<div className="flex flex-wrap gap-4">
				{generic.map((feed) => (
					<Tile
						key={feed.slug}
						label={feed.label}
						grow={feed.devices.length > 1 ? 2 : 1}
						note={feed.last_write_at ?? "waiting for the first write"}
						dashed={!feed.public}
					>
						<div className="mt-4 space-y-6">
							{feed.devices.length === 0 && (
								<p className="text-xs text-muted-foreground">
									{extra ? <>No computer has a key for this yet: data generate {feed.slug} --source &lt;device&gt;</> : "Nothing recorded yet."}
								</p>
							)}
							{feed.devices.map((dev) => (
								<div key={dev.id} className={cn(extra && feed.public && !dev.public && "rounded-2xl border border-dashed border-border p-4")}>
									<div className="flex flex-wrap items-baseline justify-between gap-x-3">
										<h4 className="text-sm font-semibold">
											{dev.name}
											{extra && feed.public && !dev.public && <span className="ml-2 text-xs font-normal text-muted-foreground">private view only</span>}
										</h4>
										{dev.hosts.length > 0 && (
											<span className={cn(data, "text-xs", dev.hosts.length > 1 ? "text-down" : "text-muted-foreground")}>
												{dev.hosts.join(", ")}
												{dev.hosts.length > 1 && " (more than one host: is this key on two computers?)"}
											</span>
										)}
									</div>
									{dev.fields.length === 0 ? (
<p className="mt-2 text-xs text-muted-foreground">Nothing recorded yet.</p>
									) : (
										<div className="mt-3 grid grid-cols-[repeat(auto-fit,minmax(11rem,1fr))] gap-x-6 gap-y-5">
											{dev.fields.map((f) => <FeedField key={f.field} f={f} plain={dev.fields.length === 1 && f.field === "value"} />)}
										</div>
									)}
								</div>
							))}
						</div>
						{extra && (
							<p className="mt-5 text-xs text-muted-foreground">
								{feed.view
									? `This data type is set to use a "${feed.view}" view, which the page doesn't have yet, so this is the generic one.`
									: "No dedicated view for this data type yet, so this is the generic one."}{" "}
								{feed.public ? "Dashed devices are only in the private view." : "It is only in the private view."}
							</p>
						)}
					</Tile>
				))}
			</div>
		</Section>
			)}
		</div>
	);
}

// The private view. `?extra` on the page only ASKS for it: the data comes back only if the token the browser
// sends holds the summary:extra scope, so adding the flag by hand to the public site shows nothing extra. The
// token is kept in this browser (localStorage), so the form only appears when there is no token or the hub refused it.
// The form is a plain login (visible username, password, real labels) so 1Password can save the token and fill it. It
// stays in the page and is only hidden when not needed: 1Password asks for fields not to be added and removed. No
// autofocus either: it fires before the extension is listening, and its menu then doesn't open.
const TOKEN_KEY = "data-extra-token";
const store = {
	get: () => {
		try {
			return localStorage.getItem(TOKEN_KEY);
		} catch {
			return null;
		}
	},
	set: (token: string | null) => {
		try {
			if (token) localStorage.setItem(TOKEN_KEY, token);
			else localStorage.removeItem(TOKEN_KEY);
		} catch {
			/* private browsing: the token just isn't remembered */
		}
	},
};

// "checking" = a saved token was sent and the hub has not answered yet (or could not be reached): not a refusal.
type Access = "checking" | "unlocked" | "unauthorized";

function UnlockBar({ access, rejected, onUnlock, onLock }: {
	access: Access;
	rejected: boolean;
	onUnlock: (token: string) => void;
	onLock: () => void;
}) {
	const publicUrl = `${location.pathname}${location.hash}`;
	const form = useRef<HTMLFormElement>(null);
	useEffect(() => {
		if (access === "unlocked") form.current?.reset();
	}, [access]);
	const field = cn(data, "w-full rounded-lg border border-border bg-background px-3 py-1.5 text-foreground");
	return (
		<>
			{access === "unlocked" && (
				<div className="mb-8 flex flex-wrap items-baseline gap-x-4 gap-y-1 rounded-2xl border border-dashed border-border px-4 py-3 text-xs text-muted-foreground">
					<span className="font-medium text-foreground">Private view</span>
					<span>Dashed areas are not public.</span>
					<button type="button" className="underline underline-offset-2" onClick={onLock}>
						Lock
					</button>
					<a className="underline underline-offset-2" href={publicUrl}>
						Public view
					</a>
				</div>
			)}
			<form
				ref={form}
				id="login"
				name="login"
				method="post"
				hidden={access !== "unauthorized"}
				className="mb-8 flex flex-wrap items-end gap-3 rounded-2xl border border-dashed border-border px-4 py-3 text-xs"
				onSubmit={(e) => {
					e.preventDefault();
					// Read from the form, not React state, so a value filled in by a password manager always counts.
					const token = String(new FormData(e.currentTarget).get("password") ?? "").trim();
					if (token) onUnlock(token);
				}}
			>
				<div className="flex-1 basis-32 space-y-1">
					<label htmlFor="username" className="block text-muted-foreground">
						Username
					</label>
					{/* Only the password is checked; the name is there so 1Password can match the login. */}
					<input id="username" name="username" type="text" autoComplete="username" autoCapitalize="none" spellCheck={false} defaultValue="extra" className={field} />
				</div>
				<div className="flex-[2] basis-48 space-y-1">
					<label htmlFor="password" className="block text-muted-foreground">
						Password
					</label>
					<input id="password" name="password" type="password" autoComplete="current-password" className={field} />
				</div>
				<button type="submit" className="rounded-lg bg-foreground px-3 py-1.5 font-medium text-background">
					Unlock
				</button>
				<a className="py-1.5 text-muted-foreground underline underline-offset-2" href={publicUrl}>
					Public view
				</a>
				{rejected && <span role="alert" className="w-full text-down">That password didn't unlock the private view.</span>}
			</form>
		</>
	);
}

export function App() {
	const wantsExtra = new URLSearchParams(location.search).has("extra");
	const [summary, setSummary] = useState<Summary | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [rejected, setRejected] = useState(false);
	const [access, setAccess] = useState<Access>(() => (store.get() ? "checking" : "unauthorized"));
	// The edge answers with its last kept copy when it cannot reach the hub (home); it says so in these headers.
	const [home, setHome] = useState<{ unreachable: boolean; lastContact: number | null }>({ unreachable: false, lastContact: null });

	// Without ?extra the page never sends a token, so the public view is what it always was.
	const load = (token: string | null) => {
		fetch("/api/summary", { headers: wantsExtra && token ? { authorization: `Bearer ${token}` } : {} })
			.then((res) => {
				setHome({
					unreachable: res.headers.get("x-cache") === "stale",
					lastContact: Number(res.headers.get("x-hub-last-contact")) || null,
				});
				return res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`));
			})
			.then((body: Summary) => {
				setSummary(body);
				setError(null);
				if (wantsExtra && token) {
					// A token that doesn't unlock anything is forgotten, so it isn't resent on every load.
					setRejected(!body.extra);
					setAccess(body.extra ? "unlocked" : "unauthorized");
					if (!body.extra) store.set(null);
				}
			})
			.catch((err: Error) => setError(err.message));
	};
	useEffect(() => load(store.get()), []); // eslint-disable-line react-hooks/exhaustive-deps

	const items = summary?.items ?? [];
	const finances = items.filter((i) => i.kind === "money" || i.kind === "pace" || i.kind === "interest" || i.kind === "dti");
	// Debt-to-income sits on a row of its own under the other finance tiles.
	const dti = items.find((i): i is DtiItem => i.kind === "dti");
	const life = items.filter((i) => i.kind === "activity");
	const systems = items.find((i): i is SystemsItem => i.kind === "systems");
	const health = items.find((i): i is HealthItem => i.kind === "health");
	const feeds = items.find((i): i is FeedsItem => i.kind === "feeds");
	const support = items.find((i): i is SupportItem => i.kind === "support");

	// The page follows the data: the section holding the most recently updated stat comes first, so the order
	// changes as things update. (Within a section: devices and bikes are newest-first too.)
	const newest = (list: { updated_at: number }[]) => Math.max(0, ...list.map((i) => i.updated_at));
	const sections = [
		finances.length > 0 && {
			key: "finances",
			updated: newest(finances),
			node: (
				<Section title="Finances">
					<div className="flex flex-wrap gap-4">
						{[...finances]
							.sort((a, b) => b.updated_at - a.updated_at)
							.map((item) =>
								item.kind === "money" ? (
									<Money key={item.id} item={item} />
								) : item.kind === "pace" ? (
										<Pace key={item.id} item={item} />
									) : item.kind === "interest" ? (
									<Interest key={item.id} item={item} />
								) : null,
							)}
					</div>
					{dti && (
						<div className="mt-4 flex">
							<Dti item={dti} />
						</div>
					)}
				</Section>
			),
		},
		life.length > 0 && {
			key: "bikes",
			updated: newest(life),
			node: (
				<Section title="Bikes">
					<div className="flex flex-wrap gap-4">
						{life.map((item) => (item.kind === "activity" ? <Activity key={item.id} item={item} /> : null))}
					</div>
				</Section>
			),
		},
		feeds && { key: "feeds", updated: feeds.updated_at, node: <Feeds item={feeds} extra={summary?.extra === true} /> },
		health && { key: "health", updated: health.updated_at, node: <Health item={health} /> },
		support && { key: "support", updated: newest([support]), node: <Support item={support} /> },
		systems && { key: "systems", updated: newest([systems]), node: <Systems item={systems} unreachable={home.unreachable} lastContact={home.lastContact} /> },
	]
		.filter((x) => x !== false && x !== undefined)
		.sort((a, b) => b.updated - a.updated);

	const note = "text-sm text-muted-foreground";
	return (
		<main className="mx-auto max-w-[70rem] px-6 py-12">
			<h1 className={cn("text-[10px] text-muted-foreground", home.unreachable ? "mb-3" : "mb-12")}>data.usmanity.com</h1>
			{home.unreachable && (
				<p role="status" className="mb-12 text-sm text-muted-foreground">
					Can't reach home right now. Showing the last copy, {home.lastContact ? stampText(home.lastContact, undefined, "").trim() : "from earlier"}.
				</p>
			)}
			{wantsExtra && (
				<UnlockBar
					access={access}
					rejected={rejected}
					onUnlock={(token) => {
						store.set(token);
						load(token);
					}}
					onLock={() => {
						store.set(null);
						location.href = `${location.pathname}${location.search}${location.hash}`;
					}}
				/>
			)}
			{error && (
				<p className={note} role="alert">
					Couldn't load the data ({error}).{" "}
					<button type="button" className="underline underline-offset-2" onClick={() => load(store.get())}>
						Try again
					</button>
					{summary && " Showing the last data that loaded."}
				</p>
			)}
			{!error && !summary && (
				<div className="flex flex-wrap gap-4 motion-safe:animate-pulse" role="status" aria-label="Loading">
					{[2, 1, 1].map((grow, i) => (
						<div key={i} style={{ flex: `${grow} 1 ${grow > 1 ? "30rem" : "17rem"}` }} className="h-48 rounded-3xl bg-muted" />
					))}
				</div>
			)}
			{summary && items.length === 0 && <p className={note}>Nothing here yet.</p>}
			<div className="space-y-14">
				{sections.map((section) => (
					<div key={section.key}>{section.node}</div>
				))}
			</div>
		</main>
	);
}
