/**
 * The editor panel: for the saved entry open in the editor, its outbound links and which programme (if any)
 * tracks each, what the entry earned over 30 days, and links to merchants with no programme. Read-only.
 */
import type { PluginContext } from "emdash/plugin";

import { type Block, type T, type View, blocks as b, money } from "@cherwell/emdash-kit";
import { allProgrammes, outboundOf, publicConfig } from "./core";
import { hostOf, hrefsIn, matcher, programmeForHost } from "./match";
import { type Settings, isActive } from "./model";
import { ignoreRules, ignored, rank } from "./opportunities";
import { metrics, periodOf, totalsFor, totalsRows } from "./report";

export const PANEL_DAYS = 30;

/** The paths a page's clicks may be recorded under: with and without a trailing slash. */
const pathsOf = (url: string | null): string[] => {
	if (!url) return [];
	let path: string;
	try {
		path = new URL(url, "https://x.invalid").pathname;
	} catch {
		return [];
	}
	const bare = path.length > 1 ? path.replace(/\/+$/, "") : path;
	return [...new Set([bare, bare === "/" ? "/" : `${bare}/`])];
};

export interface PanelEntry {
	collection: string;
	id: string;
}

/** About seven host calls: the entry, its public address, the config, programmes and two totals lists. */
export async function panelView(ctx: PluginContext, t: T, s: Settings, entry: PanelEntry | null): Promise<View> {
	const content = ctx.content;
	const item = entry && content ? await content.get(entry.collection, entry.id) : null;
	if (!entry || !item) return { blocks: [b.empty({ title: t("panel.unsaved") })] };
	const own = new URL(ctx.site.url).hostname.toLowerCase().replace(/^www\./, "");
	const [config, progs, rows, url] = await Promise.all([publicConfig(ctx, s), allProgrammes(ctx), totalsRows(ctx), content!.getPublicUrl ? content!.getPublicUrl(entry.collection, entry.id).catch(() => null) : Promise.resolve(null)]);
	const hrefs = [...hrefsIn((item as { data?: unknown }).data ?? item)];
	const outbound = outboundOf(hrefs, [own]);
	const m = matcher(config, [own]);
	const any = config.programmes.map((p) => ({ ...p, active: true }));
	const byId = new Map(progs.map((p) => [p.id, p.data]));
	const rules = ignoreRules(s.opportunityIgnore);

	const status = (href: string): { programme: string; state: string } => {
		const d = m.decorate(href);
		if (d.isAffiliate) return { programme: d.programme!, state: t("panel.live") };
		// Outbound links all have a host.
		const host = hostOf(href)!;
		const known = programmeForHost(any, host);
		const full = known ? byId.get(known.id) : undefined;
		if (known && full) return { programme: known.name, state: isActive(full) ? t("panel.managedOnly") : full.status === "paused" ? t("panel.paused") : t("panel.notRunning") };
		return { programme: "—", state: ignored(host, rules, [own]) ? t("panel.plain") : t("panel.noProgramme") };
	};

	const out: Block[] = [];
	const paths = pathsOf(url);
	if (paths.length) {
		const totals = totalsFor(periodOf({ days: PANEL_DAYS }), rows.dayRows, rows.convRows, new Map(progs.map((p) => [p.id, p.data.network])));
		const acc = { clicks: 0, money: {} as Record<string, { count: number; commission: number; approved: number; amount: number; sales: number }> };
		for (const p of paths) {
			const a = totals.by.page.get(p);
			if (!a) continue;
			acc.clicks += a.clicks;
			for (const [c, x] of Object.entries(a.money)) {
				const y = (acc.money[c] ??= { count: 0, commission: 0, approved: 0, amount: 0, sales: 0 });
				y.count += x.count;
				y.commission += x.commission;
				y.approved += x.approved;
				y.amount += x.amount;
				y.sales += x.sales;
			}
		}
		const mx = metrics(acc);
		const commission = Object.entries(mx.earnings).map(([c, e]) => money(e.commission, c)).join(" + ") || "—";
		out.push(
			b.stats([
				{ label: t("panel.clicks"), value: String(mx.clicks) },
				{ label: t("panel.conversions"), value: String(mx.conversions) },
				{ label: t("panel.commission"), value: commission },
			]),
			b.context(t("panel.period", { days: PANEL_DAYS, path: paths[0]! })),
		);
	} else out.push(b.context(t("panel.noUrl")));

	out.push(
		b.table({
			columns: [
				{ key: "url", label: t("col.url") },
				{ key: "programme", label: t("col.programme") },
				{ key: "state", label: t("col.status") },
			],
			rows: outbound.map((h) => ({ url: h, ...status(h) })),
			pageActionId: "noop",
			emptyText: t("panel.noLinks"),
		}),
	);
	const opps = rank([{ entry: `${entry.collection}:${entry.id}`, urls: outbound }], config, progs, rules, [own]);
	if (opps.length) out.push(b.context(t("panel.opportunities", { sites: opps.map((o) => (o.programme ? `${o.site} (${o.programme.name}: ${t(`opp.status.${o.programme.status}`)})` : o.site)).join(", ") })));
	return { blocks: out };
}
