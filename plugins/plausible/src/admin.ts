import type { PluginContext } from "emdash/plugin";

import { type Block, type Interaction, type T, type View, Refusal, blocks as b, elements as e, when } from "@cherwell/emdash-kit";
import type { Settings } from "./settings";
import { cleanDomain } from "./settings";
import { type Range, type Report, RANGES, count, duration, getReport, isRange, setupGap } from "./stats";

const RANGE_KEY = "admin:range";

function setupView(t: T, gap: string): View {
	return {
		blocks: [
			b.header(t("reports.title")),
			b.banner({ title: t("setup.title"), description: t(`setup.${gap}`), variant: "alert" }),
			b.actions([e.link(t("setup.settings"), { kind: "plugin-settings" })]),
		],
	};
}

function totals(t: T, r: Report): Block {
	return b.stats([
		{ label: t("stat.visitors"), value: count(r.totals.visitors) },
		{ label: t("stat.visits"), value: count(r.totals.visits) },
		{ label: t("stat.pageviews"), value: count(r.totals.pageviews) },
		{ label: t("stat.bounceRate"), value: `${Math.round(r.totals.bounceRate)}%` },
		{ label: t("stat.visitDuration"), value: duration(r.totals.visitDuration) },
	]);
}

export async function reportView(ctx: PluginContext, t: T, s: Settings, range: Range, fresh = false): Promise<View> {
	const gap = setupGap(s);
	if (gap) return setupView(t, gap);
	const r = await getReport(ctx, s, range, { fresh });
	const buttons = [
		...RANGES.map((x) => e.button("range", t(`range.${x}`), { value: x, style: x === range ? "primary" : "secondary" })),
		e.button("refresh", t("reports.refresh"), { value: range, style: "secondary" }),
		...(s.dashboardUrl ? [e.link(t("reports.open"), { kind: "external", url: s.dashboardUrl })] : []),
	];
	const out: Block[] = [
		b.header(t("reports.title")),
		b.context(t("reports.intro", { domain: cleanDomain(s.domain), minutes: s.cacheMinutes })),
	];
	if (s.tracking === "off") out.push(b.context(t("tracking.off")));
	out.push(b.actions(buttons), totals(t, r));
	if (r.totals.visitors === 0) {
		out.push(b.empty({ title: t("none") }));
	} else {
		out.push(
			b.timeseriesChart({ series: [{ name: t("chart.visitors"), data: r.series }], style: range === "12mo" ? "bar" : "line", gradient: true, height: 260 }),
			b.columns([
				[
					b.section(`**${t("pages.title")}**`),
					b.table({
						blockId: "pages",
						columns: [
							{ key: "page", label: t("col.page"), format: "code" },
							{ key: "visitors", label: t("col.visitors"), format: "number" },
							{ key: "pageviews", label: t("col.pageviews"), format: "number" },
						],
						rows: r.pages,
						pageActionId: "noop",
						emptyText: t("none"),
					}),
				],
				[
					b.section(`**${t("sources.title")}**`),
					b.table({
						blockId: "sources",
						columns: [
							{ key: "source", label: t("col.source") },
							{ key: "visitors", label: t("col.visitors"), format: "number" },
						],
						rows: r.sources,
						pageActionId: "noop",
						emptyText: t("none"),
					}),
				],
			]),
		);
	}
	out.push(b.context(t("reports.updated", { when: when(r.at) })));
	return { blocks: out };
}

export async function widget(ctx: PluginContext, t: T, s: Settings): Promise<View> {
	if (setupGap(s)) return { blocks: [b.context(t("widget.empty"))] };
	const r = await getReport(ctx, s, "7d");
	return {
		blocks: [
			b.stats([
				{ label: t("stat.visitors"), value: count(r.totals.visitors), description: t("range.7d") },
				{ label: t("stat.pageviews"), value: count(r.totals.pageviews) },
			]),
			b.timeseriesChart({ series: [{ name: t("chart.visitors"), data: r.series }], height: 120, gradient: true }),
		],
	};
}

/** Block Kit interactions for the reports page and the dashboard widget. */
export async function handleAdmin(ctx: PluginContext, t: T, s: Settings, i: Interaction): Promise<View> {
	/** The range asked for, else the one saved, else 30 days. */
	const range = async (asked?: unknown): Promise<Range> => {
		if (isRange(asked)) return asked;
		const saved = await ctx.kv.get<string>(RANGE_KEY);
		return isRange(saved) ? saved : "30d";
	};
	try {
		if (i.type === "page_load") {
			if (i.page === "widget:visitors") return await widget(ctx, t, s);
			return await reportView(ctx, t, s, await range());
		}
		if (i.type === "block_action" && (i.action_id === "range" || i.action_id === "refresh")) {
			const chosen = await range(i.value);
			if (i.action_id === "range") await ctx.kv.set(RANGE_KEY, chosen);
			return await reportView(ctx, t, s, chosen, i.action_id === "refresh");
		}
		return await reportView(ctx, t, s, await range());
	} catch (err) {
		const code = err instanceof Refusal ? err.code : "INTERNAL";
		if (!(err instanceof Refusal)) ctx.log.error("Admin action failed", { action: i.type === "page_load" ? i.page : i.type === "block_action" ? i.action_id : i.type });
		return {
			blocks: [b.header(t("reports.title")), b.banner({ title: t(`error.${code}`), variant: "error" }), b.actions([e.button("refresh", t("reports.refresh"), { value: "30d" })])],
		};
	}
}
