import type { PluginContext } from "emdash/plugin";

import { budgetOf, signLink, toCsv } from "@cherwell/emdash-kit";
import { type Rates, convert } from "./currency";
import { type Click, type Conversion, type Programme, day, stores } from "./model";
import { NETWORKS } from "./networks";
import { servedLabel } from "./routing";
import type { Utm } from "./source";

/**
 * Report totals, kept as they happen so a report reads a handful of KV documents rather than every click:
 *
 * - `day:<YYYY-MM-DD>`: clicks that day, by programme and page (since 1.0), by placement, channel,
 *   managed link and campaign (since 1.1), and by link tag and geo or split-test destination (added with the link tools);
 * - `conv:<YYYY-MM-DD>`: conversions by the day they happened, per currency, by programme, network, page,
 *   placement, channel, managed link and campaign. A status or amount change takes the old values out and
 *   puts the new ones in, so totals stay right however late a network reports.
 *
 * Raw clicks stay in the `clicks` collection for `clickDays`, for detail and for matching conversions.
 */

/** A click or conversion with nothing recorded for a dimension (or past a day's cap of distinct values). */
export const NONE = "_";

export const CLICK_DIMS = ["placement", "channel", "link", "campaign", "tag", "target"] as const;
export type ClickDim = (typeof CLICK_DIMS)[number];
/**
 * `tag`: a managed link's tags (a click on a link with two tags counts under both); `target`: which of a geo
 * or split link's destinations served, keyed `<link id>:<served>`.
 */
export const DIMS = ["programme", "network", "page", "placement", "channel", "link", "campaign", "tag", "target"] as const;
export type Dim = (typeof DIMS)[number];
/** Dimensions added with the link tools: a day counted before then holds none of them, so its totals count as NONE there. */
const NEW_DIMS: readonly Dim[] = ["tag", "target"];

/** Most distinct values kept per dimension per day; the rest count under NONE. */
const CAP: Record<Dim, number> = { programme: 300, network: 50, page: 300, placement: 100, channel: 10, link: 300, campaign: 100, tag: 100, target: 300 };

export interface DayAgg {
	clicks: number;
	byProgramme: Record<string, number>;
	byPage: Record<string, number>;
	by?: Partial<Record<ClickDim, Record<string, number>>>;
}

/** `newsletter / spring-offers`: the UTM source and campaign, or the medium when neither is set. */
export const campaignOf = (utm: Utm | null | undefined): string | null => (utm ? [utm.source, utm.campaign].filter(Boolean).join(" / ") || utm.medium : null);

/** `<link id>:<served>` for a click or conversion through a geo or split link. */
export const targetOf = (x: { linkId?: string | null; served?: string | null }): string | null => (x.linkId && x.served ? `${x.linkId}:${x.served}` : null);

/** Untagged clicks count under NONE explicitly, so a click with two tags never hides one with none. */
const clickKeys = (c: Click): Record<ClickDim, string | string[] | null> => ({ placement: c.placement ?? null, channel: c.channel ?? null, link: c.linkId, campaign: campaignOf(c.utm), tag: c.tags?.length ? c.tags : NONE, target: targetOf(c) });

const count = (m: Record<string, number>, k: string | string[] | null, cap: number) => {
	for (const key of Array.isArray(k) ? k : [k]) if (key && (key in m || Object.keys(m).length < cap)) m[key] = (m[key] ?? 0) + 1;
};

/** Count one click in its day's totals: two KV calls, three tries against concurrent clicks. */
export async function bumpDay(ctx: PluginContext, c: Click) {
	const key = `day:${c.day}`;
	const keys = clickKeys(c);
	for (let attempt = 0; attempt < 3; attempt++) {
		const cur = await ctx.kv.getVersioned<DayAgg>(key);
		const v: DayAgg = cur?.value ?? { clicks: 0, byProgramme: {}, byPage: {} };
		v.by ??= {};
		// A day counted before tags existed: its earlier clicks had none.
		if (!v.by.tag) v.by.tag = v.clicks ? { [NONE]: v.clicks } : {};
		v.clicks++;
		v.byProgramme[c.programmeId] = (v.byProgramme[c.programmeId] ?? 0) + 1;
		count(v.byPage, c.page, CAP.page);
		for (const d of CLICK_DIMS) count((v.by[d] ??= {}), keys[d], CAP[d]);
		if ((await ctx.kv.compareAndSet(key, cur?.revision ?? null, v)).applied) return;
	}
}

// ── Conversion totals ──────────────────────────────────────────────────────

/** Per currency, in minor units. `sales` counts conversions with a sale amount, for the average order value. */
export interface Tot {
	count: number;
	commission: number;
	approved: number;
	amount: number;
	sales: number;
}
export type Money = Record<string, Tot>;

export interface ConvAgg {
	total: Money;
	by: Partial<Record<Dim, Record<string, Money>>>;
}

const convKeys = (c: Conversion): Record<Dim, string | string[]> => ({
	programme: c.programmeId ?? NONE,
	network: c.network,
	page: c.page ?? NONE,
	placement: c.placement ?? NONE,
	channel: c.channel ?? NONE,
	link: c.linkId ?? NONE,
	campaign: campaignOf(c.utm) ?? NONE,
	tag: c.tags?.length ? c.tags : NONE,
	target: targetOf(c) ?? NONE,
});

const tot = (): Tot => ({ count: 0, commission: 0, approved: 0, amount: 0, sales: 0 });

function addTo(m: Money, c: Conversion, sign: 1 | -1) {
	const t = (m[c.currency] ??= tot());
	t.count += sign;
	t.commission += sign * c.commission;
	if (c.status === "approved" || c.status === "paid") t.approved += sign * c.commission;
	t.amount += sign * c.amount;
	if (c.amount) t.sales += sign;
}

/** Declined conversions earn nothing and aren't counted. */
export function applyConversion(agg: ConvAgg, c: Conversion, sign: 1 | -1) {
	if (c.status === "declined") return;
	// A day counted before a dimension existed: what it already holds counts as "not recorded" there.
	for (const d of NEW_DIMS) if (!agg.by[d] && Object.keys(agg.total).length) agg.by[d] = { [NONE]: structuredClone(agg.total) };
	addTo(agg.total, c, sign);
	const keys = convKeys(c);
	for (const d of DIMS) {
		const m = (agg.by[d] ??= {});
		for (const key of ([] as string[]).concat(keys[d])) {
			const k = key in m || Object.keys(m).length < CAP[d] ? key : NONE;
			addTo((m[k] ??= {}), c, sign);
		}
	}
}

/**
 * Move a conversion's contribution in the daily totals: take `before` out (only if it had been counted) and
 * put `after` in. Each affected day costs two KV calls.
 */
export async function bumpConversions(ctx: PluginContext, changes: Array<{ c: Conversion; sign: 1 | -1 }>) {
	const byDay = new Map<string, Array<{ c: Conversion; sign: 1 | -1 }>>();
	for (const ch of changes) {
		const d = ch.c.occurredAt.slice(0, 10);
		byDay.set(d, [...(byDay.get(d) ?? []), ch]);
	}
	for (const [d, list] of byDay) {
		for (let attempt = 0; attempt < 3; attempt++) {
			const cur = await ctx.kv.getVersioned<ConvAgg>(`conv:${d}`);
			const agg: ConvAgg = cur?.value ?? { total: {}, by: {} };
			for (const { c, sign } of list) applyConversion(agg, c, sign);
			if ((await ctx.kv.compareAndSet(`conv:${d}`, cur?.revision ?? null, agg)).applied) break;
		}
	}
}

/** The report totals' version. Below it, the migration is still counting older conversions in. */
export const ROLLUP_VERSION = 1;

/**
 * Migration 1: count conversions stored before 1.1 into the daily totals, a page per run. Each is marked
 * `rolled` with a guarded update first, so one a postback changes meanwhile is never counted twice.
 */
export async function rollupConversions(ctx: PluginContext): Promise<boolean> {
	const budget = budgetOf(ctx);
	const { conversions } = stores(ctx);
	const cursor = (await ctx.kv.get<string>("rollup:cursor")) ?? undefined;
	const limit = Math.max(1, Math.min(50, Math.floor((budget.remaining() - 8) / 3)));
	let page;
	try {
		page = await conversions.query({ orderBy: { occurredAt: "asc" }, limit, cursor });
	} catch {
		// A cursor the store no longer accepts: start again; conversions already counted are skipped.
		await ctx.kv.delete("rollup:cursor");
		return false;
	}
	// The page size leaves room for one guarded update and one day's totals (two calls) per conversion.
	const counted: Array<{ c: Conversion; sign: 1 }> = [];
	for (const { id, data } of page.items) {
		if (data.rolled) continue;
		const res = await conversions.updateIf(id, { where: { updatedAt: data.updatedAt ?? null, rolled: null }, set: { rolled: ROLLUP_VERSION } });
		if (res.applied) counted.push({ c: data, sign: 1 });
	}
	await bumpConversions(ctx, counted);
	if (page.hasMore && page.cursor) {
		await ctx.kv.set("rollup:cursor", page.cursor);
		return false;
	}
	if (cursor) await ctx.kv.delete("rollup:cursor");
	return true;
}

// ── Reports ────────────────────────────────────────────────────────────────

export interface Period {
	from: string;
	to: string;
	days: number;
}

const DAY = 86_400_000;
export const shift = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const span = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY) + 1;
export const MAX_DAYS = 400;

/** The last `days` days to today, or `from`–`to` (inclusive, at most 400 days, ending at `to`). */
export function periodOf(input: { days?: number; from?: string | null; to?: string | null }, today = day()): Period {
	const valid = (d: string | null | undefined): d is string => typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) && shift(d, 0) === d;
	if (valid(input.from) && valid(input.to) && input.from <= input.to) {
		const days = Math.min(MAX_DAYS, span(input.from, input.to));
		return { from: shift(input.to, -(days - 1)), to: input.to, days };
	}
	const days = Math.min(MAX_DAYS, Math.max(1, Math.floor(input.days ?? 30) || 30));
	return { from: shift(today, -(days - 1)), to: today, days };
}

/** The period of the same length just before. */
export const previousOf = (p: Period): Period => ({ from: shift(p.from, -p.days), to: shift(p.from, -1), days: p.days });

/** Each day of a period, oldest first. */
export const daysOf = (p: Period) => Array.from({ length: p.days }, (_, i) => shift(p.from, i));

interface Acc {
	clicks: number;
	money: Money;
}
const acc = (): Acc => ({ clicks: 0, money: {} });
const addMoney = (into: Money, from: Money) => {
	for (const [cur, t] of Object.entries(from)) {
		const x = (into[cur] ??= tot());
		x.count += t.count;
		x.commission += t.commission;
		x.approved += t.approved;
		x.amount += t.amount;
		x.sales += t.sales;
	}
};

export interface Totals {
	total: Acc;
	by: Record<Dim, Map<string, Acc>>;
	days: Map<string, Acc>;
}

export type Row = { key: string; value: unknown };

export function totalsFor(p: Period, dayRows: Row[], convRows: Row[], networkOf: Map<string, string>): Totals {
	const out: Totals = { total: acc(), by: Object.fromEntries(DIMS.map((d) => [d, new Map()])) as Totals["by"], days: new Map() };
	const at = (d: Dim, k: string) => out.by[d].get(k) ?? (out.by[d].set(k, acc()), out.by[d].get(k)!);
	const dayAcc = (d: string) => out.days.get(d) ?? (out.days.set(d, acc()), out.days.get(d)!);
	const inside = (d: string) => d >= p.from && d <= p.to;
	for (const r of dayRows) {
		const d = r.key.slice(4);
		if (!inside(d)) continue;
		const v = r.value as DayAgg;
		out.total.clicks += v.clicks;
		dayAcc(d).clicks += v.clicks;
		const spread = (dim: Dim, m: Record<string, number> | undefined) => {
			let seen = 0;
			for (const [k, n] of Object.entries(m ?? {})) {
				at(dim, k).clicks += n;
				seen += n;
			}
			if (v.clicks > seen) at(dim, NONE).clicks += v.clicks - seen;
		};
		spread("programme", v.byProgramme);
		spread("page", v.byPage);
		for (const dim of CLICK_DIMS) spread(dim, v.by?.[dim]);
		const nets: Record<string, number> = {};
		for (const [pid, n] of Object.entries(v.byProgramme)) {
			const net = networkOf.get(pid) ?? NONE;
			nets[net] = (nets[net] ?? 0) + n;
		}
		spread("network", nets);
	}
	for (const r of convRows) {
		const d = r.key.slice(5);
		if (!inside(d)) continue;
		const v = r.value as ConvAgg;
		addMoney(out.total.money, v.total);
		addMoney(dayAcc(d).money, v.total);
		for (const dim of DIMS) {
			const by = v.by[dim];
			if (!by && NEW_DIMS.includes(dim)) addMoney(at(dim, NONE).money, v.total);
			else for (const [k, m] of Object.entries(by ?? {})) addMoney(at(dim, k).money, m);
		}
	}
	return out;
}

export interface Earning {
	count: number;
	commission: number;
	approved: number;
	amount: number;
	/** Earnings per click, in minor units; null without clicks. */
	epc: number | null;
	/** Average order value, in minor units; null without sale amounts. */
	aov: number | null;
}

export interface Metrics {
	clicks: number;
	conversions: number;
	/** Conversions per click (0–1, four places); null without clicks. */
	conversionRate: number | null;
	/** Per currency, never converted. */
	earnings: Record<string, Earning>;
}

/** Percentage change on the previous value, one place; null when there was nothing before. */
export const change = (now: number, before: number) => (before ? Math.round(((now - before) / Math.abs(before)) * 1000) / 10 : null);

export function metrics(a: Acc | undefined): Metrics {
	const x = a ?? acc();
	const conversions = Object.values(x.money).reduce((n, t) => n + t.count, 0);
	const earnings: Record<string, Earning> = {};
	for (const [cur, t] of Object.entries(x.money)) {
		if (!t.count && !t.commission) continue;
		earnings[cur] = { count: t.count, commission: t.commission, approved: t.approved, amount: t.amount, epc: x.clicks ? Math.round(t.commission / x.clicks) : null, aov: t.sales ? Math.round(t.amount / t.sales) : null };
	}
	return { clicks: x.clicks, conversions, conversionRate: x.clicks ? Math.round((conversions / x.clicks) * 10_000) / 10_000 : null, earnings };
}

export interface BreakdownRow extends Metrics {
	key: string;
	/** A name for people; null for NONE (nothing recorded). */
	label: string | null;
	previous: { clicks: number; conversions: number; commission: Record<string, number> };
	/** Clicks' percentage change on the previous period. */
	clicksChange: number | null;
}

export interface ReportOptions {
	days?: number;
	from?: string | null;
	to?: string | null;
	/** Rows per breakdown, most clicks first (default 20, at most 100). */
	top?: number;
}

/** The daily totals behind every report: two host calls. */
export async function totalsRows(ctx: PluginContext): Promise<{ dayRows: Row[]; convRows: Row[] }> {
	const [dayRows, convRows] = await Promise.all([ctx.kv.list("day:"), ctx.kv.list("conv:")]);
	return { dayRows, convRows };
}

/** Converted totals for a report: commission, approved commission and EPC at the stated rates. */
export interface Converted {
	currency: string;
	rates: Record<string, number>;
	ratesDate: string | null;
	commission: number;
	approved: number;
	epc: number | null;
	previousCommission: number;
	change: number | null;
	/** Currencies left out because no rate was given for them. */
	missing: string[];
}

export function convertedOf(r: Rates | null, now: Metrics, before: Metrics): Converted | null {
	if (!r) return null;
	const pick = (m: Metrics, k: "commission" | "approved") => Object.fromEntries(Object.entries(m.earnings).map(([c, e]) => [c, e[k]]));
	const commission = convert(pick(now, "commission"), r);
	const approved = convert(pick(now, "approved"), r);
	const previous = convert(pick(before, "commission"), r);
	return {
		currency: r.currency,
		rates: r.rates,
		ratesDate: r.date || null,
		commission: commission.amount,
		approved: approved.amount,
		epc: now.clicks ? Math.round(commission.amount / now.clicks) : null,
		previousCommission: previous.amount,
		change: change(commission.amount, previous.amount),
		missing: [...new Set([...commission.missing, ...previous.missing])].sort(),
	};
}

export async function buildReport(ctx: PluginContext, input: ReportOptions, progs: Array<{ id: string; data: Programme }>, prefix: string, rates: Rates | null = null, rows?: { dayRows: Row[]; convRows: Row[] }) {
	const period = periodOf(input);
	const prev = previousOf(period);
	const [{ dayRows, convRows }, version] = await Promise.all([rows ?? totalsRows(ctx), ctx.kv.get<number>("kit:schemaVersion")]);
	const names = new Map(progs.map((p) => [p.id, p.data.name]));
	const networkOf = new Map(progs.map((p) => [p.id, p.data.network]));
	const now = totalsFor(period, dayRows, convRows, networkOf);
	const before = totalsFor(prev, dayRows, convRows, networkOf);
	const top = Math.min(100, Math.max(1, Math.floor(input.top ?? 20) || 20));
	const label = (dim: Dim, key: string): string | null => {
		if (key === NONE) return null;
		if (dim === "programme") return names.get(key) ?? key;
		if (dim === "network") return NETWORKS[key]?.name ?? key;
		if (dim === "link") return `${prefix}${key.replace(/^lnk_/, "")}`;
		if (dim === "target") {
			const at = key.indexOf(":");
			return `${prefix}${key.slice(0, at).replace(/^lnk_/, "")} · ${servedLabel(key.slice(at + 1))}`;
		}
		return key;
	};
	const breakdowns = Object.fromEntries(
		DIMS.map((dim) => {
			const rows: BreakdownRow[] = [...now.by[dim]].filter(([, a]) => a.clicks || Object.keys(a.money).length).map(([key, a]) => {
				const b = metrics(before.by[dim].get(key));
				return { key, label: label(dim, key), ...metrics(a), previous: { clicks: b.clicks, conversions: b.conversions, commission: Object.fromEntries(Object.entries(b.earnings).map(([c, e]) => [c, e.commission])) }, clicksChange: change(a.clicks, b.clicks) };
			});
			const commission = (r: BreakdownRow) => Object.values(r.earnings).reduce((n, e) => n + e.commission, 0);
			rows.sort((x, y) => y.clicks - x.clicks || commission(y) - commission(x) || x.key.localeCompare(y.key));
			return [dim, rows.slice(0, top)];
		}),
	) as Record<Dim, BreakdownRow[]>;
	const totals = metrics(now.total);
	const previous = metrics(before.total);
	const daily = daysOf(period).map((d) => {
		const m = metrics(now.days.get(d));
		return { day: d, clicks: m.clicks, conversions: m.conversions, commission: Object.fromEntries(Object.entries(m.earnings).map(([c, e]) => [c, e.commission])) };
	});
	// The 1.0 shape, kept for existing API and MCP callers.
	const legacy = {
		days: period.days,
		clicks: totals.clicks,
		series: daily.filter((d) => dayRows.some((r) => r.key === `day:${d.day}`)).map((d) => [d.day, d.clicks] as [string, number]),
		programmes: [...now.by.programme].map(([id, a]) => ({ id, name: names.get(id) ?? (id === NONE ? "Unmatched" : id), clicks: a.clicks, earnings: Object.fromEntries(Object.entries(a.money).map(([c, t]) => [c, { count: t.count, commission: t.commission, approved: t.approved }])) })).sort((x, y) => y.clicks - x.clicks),
		pages: [...now.by.page]
			.filter(([k]) => k !== NONE)
			.map(([page, a]) => ({ page, clicks: a.clicks, earnings: Object.fromEntries(Object.entries(a.money).map(([c, t]) => [c, { count: t.count, commission: t.commission }])) }))
			.sort((x, y) => y.clicks - x.clicks)
			.slice(0, 50),
	};
	return {
		...legacy,
		from: period.from,
		to: period.to,
		totals,
		previous: { from: prev.from, to: prev.to, ...previous },
		change: {
			clicks: change(totals.clicks, previous.clicks),
			conversions: change(totals.conversions, previous.conversions),
			commission: Object.fromEntries([...new Set([...Object.keys(totals.earnings), ...Object.keys(previous.earnings)])].map((c) => [c, change(totals.earnings[c]?.commission ?? 0, previous.earnings[c]?.commission ?? 0)])),
		},
		daily,
		breakdowns,
		/** Commission converted into the reporting currency at the rates in settings; null when none is set. */
		converted: convertedOf(rates, totals, previous),
		/** True while conversions stored before 1.1 are still being counted into the totals. */
		rebuilding: (version ?? 0) < ROLLUP_VERSION,
	};
}

export type Report = Awaited<ReturnType<typeof buildReport>>;

// ── CSV exports ────────────────────────────────────────────────────────────

/** Signed export links: what to export and for which days, valid for ten minutes. */
export const EXPORT_PURPOSE = "affiliates-export";
export async function exportLink(ctx: PluginContext, kind: "clicks" | "conversions", from: string, to: string) {
	const token = await signLink(ctx, EXPORT_PURPOSE, JSON.stringify({ kind, from, to }), 600);
	return `${ctx.site.url.replace(/\/$/, "")}/_emdash/api/plugins/affiliates/export?t=${encodeURIComponent(token)}`;
}

const decimal = (minor: number) => (minor / 100).toFixed(2);

/** Clicks by day and dimension: never one row per visitor. */
export async function clicksCsv(ctx: PluginContext, p: Period, progs: Array<{ id: string; data: Programme }>) {
	const rows: Array<Record<string, unknown>> = [];
	const networkOf = new Map(progs.map((x) => [x.id, x.data.network]));
	const dayRows = await ctx.kv.list("day:");
	for (const d of daysOf(p)) {
		const t = totalsFor({ from: d, to: d, days: 1 }, dayRows, [], networkOf);
		if (!t.total.clicks) continue;
		rows.push({ day: d, dimension: "total", value: "", clicks: t.total.clicks });
		for (const dim of DIMS) for (const [k, a] of [...t.by[dim]].sort((x, y) => y[1].clicks - x[1].clicks)) rows.push({ day: d, dimension: dim, value: k === NONE ? "" : k, clicks: a.clicks });
	}
	return toCsv(["day", "dimension", "value", "clicks"], rows);
}

/** Most conversions one download holds: 100 per host call within the request's budget. */
export const MAX_EXPORT_CONVERSIONS = 2000;

/** Conversions that happened in the period, oldest first, with what they inherited from their click. */
export async function conversionsCsv(ctx: PluginContext, p: Period, progs: Array<{ id: string; data: Programme }>): Promise<{ csv: string; complete: boolean }> {
	const names = new Map(progs.map((x) => [x.id, x.data.name]));
	const budget = budgetOf(ctx);
	const rows: Array<Record<string, unknown>> = [];
	let cursor: string | undefined;
	let complete = false;
	while (rows.length < MAX_EXPORT_CONVERSIONS && budget.fits(2)) {
		const page = await stores(ctx).conversions.query({ where: { occurredAt: { gte: `${p.from}T00:00:00.000Z`, lte: `${p.to}T23:59:59.999Z` } }, orderBy: { occurredAt: "asc" }, limit: 100, cursor });
		for (const { data: c } of page.items)
			rows.push({
				occurred_at: c.occurredAt,
				network: c.network,
				transaction_id: c.externalId,
				programme: (c.programmeId && names.get(c.programmeId)) || "",
				status: c.status,
				amount: decimal(c.amount),
				commission: decimal(c.commission),
				currency: c.currency,
				page: c.page ?? "",
				placement: c.placement ?? "",
				channel: c.channel ?? "",
				link: c.linkId?.replace(/^lnk_/, "") ?? "",
				utm_source: c.utm?.source ?? "",
				utm_medium: c.utm?.medium ?? "",
				utm_campaign: c.utm?.campaign ?? "",
				click_id: c.clickId ?? "",
				tags: c.tags?.join(" ") ?? "",
				served: c.served ?? "",
			});
		if (!page.hasMore || !page.cursor) {
			complete = true;
			break;
		}
		cursor = page.cursor;
	}
	const columns = ["occurred_at", "network", "transaction_id", "programme", "status", "amount", "commission", "currency", "page", "placement", "channel", "link", "utm_source", "utm_medium", "utm_campaign", "click_id", "tags", "served"];
	return { csv: toCsv(columns, rows), complete };
}
