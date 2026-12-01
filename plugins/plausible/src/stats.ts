import type { PluginContext } from "emdash/plugin";

import { Refusal } from "@cherwell/emdash-kit";
import { type Settings, cleanDomain } from "./settings";
import { PLAUSIBLE } from "./tag";

/**
 * Reports from Plausible's Stats API v2 (POST /api/v2/query). A report is
 * four queries; it's kept in KV for `cacheMinutes`, so opening the admin
 * doesn't ask Plausible each time. The Stats API is a Business-plan feature,
 * limited to 600 requests an hour across the whole Plausible team.
 */

export const RANGES = ["7d", "30d", "12mo"] as const;
export type Range = (typeof RANGES)[number];
export const isRange = (v: unknown): v is Range => RANGES.includes(v as Range);

export interface Totals {
	visitors: number;
	visits: number;
	pageviews: number;
	bounceRate: number;
	visitDuration: number;
}

export interface Report {
	range: Range;
	at: string;
	totals: Totals;
	/** [UTC ms, visitors], oldest first. */
	series: Array<[number, number]>;
	pages: Array<{ page: string; visitors: number; pageviews: number }>;
	sources: Array<{ source: string; visitors: number }>;
}

type Row = { metrics: number[]; dimensions: string[] };

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);

async function query(ctx: PluginContext, s: Settings, body: Record<string, unknown>): Promise<Row[]> {
	const http = ctx.http;
	if (!http) throw new Refusal("NO_NETWORK");
	const res = await http.fetch(`${PLAUSIBLE}/api/v2/query`, {
		method: "POST",
		headers: { authorization: `Bearer ${s.apiKey}`, "content-type": "application/json" },
		body: JSON.stringify({ site_id: cleanDomain(s.domain), ...body }),
	});
	if (res.status === 401 || res.status === 403) throw new Refusal("KEY_REFUSED");
	if (res.status === 429) throw new Refusal("RATE_LIMITED");
	if (!res.ok) {
		ctx.log.warn("Plausible answered with an error", { status: res.status });
		throw new Refusal("PLAUSIBLE_ERROR");
	}
	const data = (await res.json()) as { results?: unknown };
	return Array.isArray(data.results) ? (data.results as Row[]).filter((r) => r && Array.isArray(r.metrics)) : [];
}

/** "2026-11-30" or "2026-11-01 00:00:00" → UTC ms. */
const timeOf = (d: string) => Date.parse(`${d.slice(0, 10)}T00:00:00Z`);

export async function fetchReport(ctx: PluginContext, s: Settings, range: Range, now = new Date()): Promise<Report> {
	const date_range = range;
	const [totals, series, pages, sources] = await Promise.all([
		query(ctx, s, { metrics: ["visitors", "visits", "pageviews", "bounce_rate", "visit_duration"], date_range }),
		query(ctx, s, { metrics: ["visitors"], date_range, dimensions: [range === "12mo" ? "time:month" : "time:day"] }),
		query(ctx, s, { metrics: ["visitors", "pageviews"], date_range, dimensions: ["event:page"], order_by: [["visitors", "desc"]], pagination: { limit: 10 } }),
		query(ctx, s, { metrics: ["visitors"], date_range, dimensions: ["visit:source"], order_by: [["visitors", "desc"]], pagination: { limit: 10 } }),
	]);
	const t = totals[0]?.metrics ?? [];
	return {
		range,
		at: now.toISOString(),
		totals: { visitors: num(t[0]), visits: num(t[1]), pageviews: num(t[2]), bounceRate: num(t[3]), visitDuration: num(t[4]) },
		series: series
			.map((r): [number, number] => [timeOf(String(r.dimensions?.[0] ?? "")), num(r.metrics[0])])
			.filter(([at]) => Number.isFinite(at))
			.sort((a, b) => a[0] - b[0]),
		pages: pages.map((r) => ({ page: String(r.dimensions?.[0] ?? ""), visitors: num(r.metrics[0]), pageviews: num(r.metrics[1]) })),
		sources: sources.map((r) => ({ source: String(r.dimensions?.[0] ?? ""), visitors: num(r.metrics[0]) })),
	};
}

/** What's missing before reports can work, if anything. */
export function setupGap(s: Settings): "NO_DOMAIN" | "NO_KEY" | null {
	if (!cleanDomain(s.domain)) return "NO_DOMAIN";
	if (!s.apiKey) return "NO_KEY";
	return null;
}

const key = (s: Settings, range: Range) => `report:${cleanDomain(s.domain)}:${range}`;

/** A cached report when it's fresh enough, otherwise a new one (kept for next time). */
export async function getReport(ctx: PluginContext, s: Settings, range: Range, o: { fresh?: boolean; now?: Date } = {}): Promise<Report> {
	const gap = setupGap(s);
	if (gap) throw new Refusal(gap);
	const now = o.now ?? new Date();
	if (!o.fresh) {
		const cached = await ctx.kv.get<Report>(key(s, range));
		if (cached && now.getTime() - Date.parse(cached.at) < s.cacheMinutes * 60_000) return cached;
	}
	const report = await fetchReport(ctx, s, range, now);
	await ctx.kv.set(key(s, range), report);
	return report;
}

/** 95 → "1m 35s". */
export function duration(seconds: number): string {
	const s = Math.round(seconds);
	if (s < 60) return `${s}s`;
	const m = Math.floor(s / 60);
	return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** 12345 → "12,345". */
export const count = (n: number, locale = "en-GB") => new Intl.NumberFormat(locale).format(Math.round(n));
