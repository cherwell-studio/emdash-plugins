import type { PluginContext } from "emdash/plugin";

import { type Block, type Interaction, type T, type View, Refusal, blocks as b, cursorOf, elements as e, kitInteraction, list, logFailure, money, webhooksScreen, when } from "@cherwell/emdash-kit";
import { alertLines, alertsFrom, convertedLine } from "./alerts";
import { ProgrammeInput, type SyncState, account, scheduleSync, allProgrammes, createLink, endSplit, enqueueImport, pagesLinking, ratesOf, report, retireLink, saveProgramme, setAccount, updateLink } from "./core";
import { EVENTS, type Link, type Settings, day, isActive, stores } from "./model";
import { type ScanState, opportunities, startScan } from "./opportunities";
import { type BreakdownRow, DIMS, type Dim, type Earning, NONE, type Report, exportLink, metrics, periodOf, totalsFor, totalsRows } from "./report";
import { parseGeoText, parseVariantsText, tagsOf } from "./routing";
import { CONNECTORS } from "./connectors";
import { NETWORKS, networkKeys } from "./networks";

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
type Earnings = Record<string, { count: number; commission: number; approved?: number }>;
const sum = (e: Earnings, k: "commission" | "approved" | "count") =>
	Object.entries(e)
		.filter(([, v]) => (v[k] ?? 0) !== 0)
		.map(([cur, v]) => (k === "count" ? String(v.count) : money(v[k] ?? 0, cur)))
		.join(" + ") || (k === "count" ? "0" : "—");
const moneyOf = (e: Record<string, Earning>, k: "epc" | "aov") =>
	Object.entries(e)
		.filter(([, v]) => v[k] !== null)
		.map(([cur, v]) => money(v[k]!, cur))
		.join(" + ") || "—";
const pct = (n: number | null) => (n === null ? "—" : `${(Math.round(n * 1000) / 10).toLocaleString("en-GB")}%`);
const signed = (n: number | null) => (n === null ? "—" : `${n > 0 ? "+" : ""}${n.toLocaleString("en-GB")}%`);
const trendOf = (n: number | null): "up" | "down" | "neutral" => (n === null || n === 0 ? "neutral" : n > 0 ? "up" : "down");

/** What the Performance screen shows: a period (a preset or from–to) and the breakdown chosen. */
export interface ReportState {
	days?: number;
	from?: string;
	to?: string;
	by?: Dim | "day";
}
const PRESETS = [7, 30, 90, 365];
const BYS = [...DIMS, "day"] as const;

export function reportState(v: Record<string, unknown>): ReportState {
	const by = (BYS as readonly string[]).includes(str(v.by)) ? (str(v.by) as ReportState["by"]) : "programme";
	if (str(v.days) === "custom" && str(v.from) && str(v.to)) return { from: str(v.from), to: str(v.to), by };
	const days = Math.floor(Number(str(v.days)));
	return { days: PRESETS.includes(days) ? days : 30, by };
}

/** Weekly points past 90 days, so a year's chart stays readable (and within Block Kit's limits). */
function chartSeries(daily: Report["daily"], key: "clicks" | "conversions"): Array<[number, number]> {
	const step = daily.length > 90 ? 7 : 1;
	const out: Array<[number, number]> = [];
	for (let i = 0; i < daily.length; i += step) out.push([Date.parse(`${daily[i]!.day}T00:00:00Z`), daily.slice(i, i + step).reduce((n, d) => n + d[key], 0)]);
	return out;
}

async function reportView(ctx: PluginContext, t: T, s: Settings, state: ReportState = {}, isAdmin = false): Promise<View> {
	const [progs, rows, links] = await Promise.all([allProgrammes(ctx), totalsRows(ctx), stores(ctx)
			.links.query({ where: { retiredAt: null }, orderBy: { createdAt: "desc" }, limit: 100 })
			// Alerts are extra: the report shows without them.
			.catch(() => ({ items: [] as Array<{ id: string; data: Link }> })),
	]);
	const r = await report(ctx, s, { days: state.days, from: state.from, to: state.to, top: 50 }, progs, rows);
	const alerts = alertLines(t, alertsFrom(day(), rows, progs, links.items.map((l) => l.data), s), s.prefix);
	const by = state.by ?? "programme";
	const custom = !state.days && Boolean(state.from);
	const vs = (n: number | null) => (n === null ? t("report.noPrevious") : t("report.vsPrevious", { change: signed(n) }));
	const commissionChange = Object.entries(r.change.commission)
		.filter(([, n]) => n !== null)
		.map(([cur, n]) => `${cur} ${signed(n)}`)
		.join(", ");
	const out: Block[] = [
		b.header(t("report.title")),
		b.form({
			blockId: "period",
			fields: [
				e.select("days", t("report.days"), [...PRESETS.map((d) => ({ label: t(`report.d${d}`), value: String(d) })), { label: t("report.custom"), value: "custom" }], { initialValue: custom ? "custom" : String(r.days) }),
				e.dateInput("from", t("report.from"), { initialValue: r.from }),
				e.dateInput("to", t("report.to"), { initialValue: r.to }),
				e.select("by", t("report.by"), BYS.map((d) => ({ label: t(`dim.${d}`), value: d })), { initialValue: by }),
			],
			submit: { label: t("report.show"), actionId: "period" },
		}),
		b.context(t("report.period", { from: when(r.from), to: when(r.to), prevFrom: when(r.previous.from), prevTo: when(r.previous.to) })),
		b.stats([
			{ label: t("report.clicks"), value: String(r.totals.clicks), description: vs(r.change.clicks), trend: trendOf(r.change.clicks) },
			{ label: t("report.conversions"), value: String(r.totals.conversions), description: vs(r.change.conversions), trend: trendOf(r.change.conversions) },
			{ label: t("report.rate"), value: pct(r.totals.conversionRate), description: t("report.wasRate", { rate: pct(r.previous.conversionRate) }) },
			{ label: t("report.commission"), value: sum(r.totals.earnings, "commission"), ...(commissionChange ? { description: t("report.vsPrevious", { change: commissionChange }) } : {}) },
			{ label: t("report.approved"), value: sum(r.totals.earnings, "approved") },
			{ label: t("report.epc"), value: moneyOf(r.totals.earnings, "epc"), description: t("report.epcHelp") },
			{ label: t("report.aov"), value: moneyOf(r.totals.earnings, "aov"), description: t("report.aovHelp") },
			...(r.converted ? [{ label: t("convert.label", { currency: r.converted.currency }), value: money(r.converted.commission, r.converted.currency), description: vs(r.converted.change) }] : []),
		]),
	];
	if (r.converted) out.push(b.context(convertedLine(t, r.converted)));
	const problems = ratesOf(s)?.problems ?? [];
	if (problems.length) out.push(b.banner({ title: t("convert.problems", { lines: problems.slice(0, 5).join(", ") }), variant: "alert" }));
	if (alerts.length) out.push(b.banner({ title: t("alert.title", { n: alerts.length }), description: alerts.slice(0, 10).join(" · "), variant: "alert" }));
	if (r.rebuilding) out.push(b.banner({ title: t("report.rebuilding") }));
	if (!r.totals.clicks && !r.totals.conversions && !r.programmes.length) return { blocks: [...out, b.empty({ title: t("report.empty") })] };
	out.push(
		b.timeseriesChart({
			series: [
				{ name: t("report.clicks"), data: chartSeries(r.daily, "clicks") },
				{ name: t("report.conversions"), data: chartSeries(r.daily, "conversions") },
			],
			style: "bar",
			yAxisName: r.daily.length > 90 ? t("report.perWeek") : t("report.perDay"),
			height: 240,
		}),
		b.header(t("report.byHeading", { by: t(`dim.${by}`) })),
	);
	if (by === "day") {
		out.push(
			b.table({
				columns: [
					{ key: "day", label: t("dim.day") },
					{ key: "clicks", label: t("col.clicks") },
					{ key: "conversions", label: t("col.conversions") },
					{ key: "commission", label: t("col.commission") },
				],
				rows: [...r.daily].reverse().slice(0, 100).map((d) => ({ day: when(d.day), clicks: String(d.clicks), conversions: String(d.conversions), commission: Object.entries(d.commission).map(([c, n]) => money(n, c)).join(" + ") || "—" })),
				pageActionId: "noop",
			}),
		);
	} else {
		const name = (row: BreakdownRow) => (row.key === NONE ? t(`none.${by}`) : by === "channel" ? t(`channel.${row.key}`) : (row.label ?? row.key));
		out.push(
			b.table({
				columns: [
					{ key: "name", label: t(`dim.${by}`) },
					{ key: "clicks", label: t("col.clicks") },
					{ key: "change", label: t("col.change") },
					{ key: "conversions", label: t("col.conversions") },
					{ key: "rate", label: t("col.rate") },
					{ key: "commission", label: t("col.commission") },
					{ key: "epc", label: t("col.epc") },
				],
				rows: r.breakdowns[by].map((row) => ({ name: name(row), clicks: String(row.clicks), change: signed(row.clicksChange), conversions: String(row.conversions), rate: pct(row.conversionRate), commission: sum(row.earnings, "commission"), epc: moneyOf(row.earnings, "epc") })),
				pageActionId: "noop",
				emptyText: t("report.emptyBreakdown"),
			}),
		);
	}
	if (isAdmin) {
		const [clicksUrl, conversionsUrl] = await Promise.all([exportLink(ctx, "clicks", r.from, r.to), exportLink(ctx, "conversions", r.from, r.to)]);
		out.push(
			b.header(t("report.export")),
			b.context(t("report.exportHelp")),
			b.actions([e.link(t("report.exportClicks"), { kind: "external", url: clicksUrl }), e.link(t("report.exportConversions"), { kind: "external", url: conversionsUrl })]),
		);
	}
	return { blocks: out };
}

function paramsText(params: Record<string, string>) {
	return Object.entries(params)
		.filter(([, v]) => v)
		.map(([k, v]) => `${k}=${v}`)
		.join("\n");
}

function parseParams(text: string): Record<string, string> {
	return Object.fromEntries(
		text
			.split(/\n|;/)
			.map((l) => l.split("="))
			.filter((p) => p.length >= 2 && p[0]!.trim())
			.map(([k, ...v]) => [k!.trim(), v.join("=").trim()]),
	);
}

async function programmesView(ctx: PluginContext, t: T, s: Settings, editing?: string): Promise<View> {
	const progs = await allProgrammes(ctx);
	const current = editing ? progs.find((p) => p.id === editing) : undefined;
	const p = current?.data;
	const network = p?.network ?? "awin";
	const out: Block[] = [
		b.header(t("prog.title")),
		b.context(t("prog.intro", { prefix: s.prefix })),
		progs.length
			? b.table({
					columns: [
						{ key: "name", label: t("col.programme") },
						{ key: "network", label: t("col.network") },
						{ key: "status", label: t("col.status") },
						{ key: "hosts", label: t("col.hosts") },
					],
					rows: progs.map(({ data }) => ({
						name: data.name,
						network: NETWORKS[data.network]?.name ?? data.network,
						status: isActive(data) ? t("prog.active") : t("prog.paused"),
						hosts: (data.hosts.length ? data.hosts : (NETWORKS[data.network]?.hosts ?? [])).join(", "),
					})),
					pageActionId: "noop",
				})
			: b.empty({ title: t("prog.empty") }),
	];
	if (progs.length) out.push(b.form({ blockId: "choose", fields: [e.select("id", t("prog.choose"), progs.map((x) => ({ label: x.data.name, value: x.id })), current ? { initialValue: current.id } : undefined)], submit: { label: t("prog.choose"), actionId: "edit_programme" } }));
	const n = NETWORKS[network]!;
	out.push(
		b.header(p ? t("prog.edit", { name: p.name }) : t("prog.add")),
		b.context(
			networkKeys
				.map((k) => {
					const x = NETWORKS[k]!;
					return x.programme.length ? t("prog.paramsHelp", { network: x.name, keys: x.programme.map((q) => `${q.key}${q.required ? "" : " (optional)"}`).join(", ") }) : t("prog.paramsNone", { network: x.name });
				})
				.join(" "),
		),
		b.form({
			blockId: "programme",
			fields: [
				e.textInput("name", t("prog.name"), { initialValue: p?.name ?? "" }),
				e.select("network", t("prog.network"), networkKeys.map((k) => ({ label: NETWORKS[k]!.name, value: k })), { initialValue: n.key }),
				e.textInput("hosts", t("prog.hosts"), { initialValue: p?.hosts.join(", ") ?? "" }),
				e.textInput("params", t("prog.params"), { multiline: true, initialValue: p ? paramsText(p.params) : "" }),
				e.toggle("autoLink", t("prog.autoLink"), { description: t("prog.autoLinkHelp"), initialValue: p?.autoLink ?? true }),
				e.select("status", t("prog.status"), [{ label: t("prog.active"), value: "active" }, { label: t("prog.paused"), value: "paused" }], { initialValue: p?.status ?? "paused" }),
				e.dateInput("starts", t("prog.starts"), { initialValue: p?.starts ?? undefined }),
				e.dateInput("ends", t("prog.ends"), { initialValue: p?.ends ?? undefined }),
				e.textInput("terms", t("prog.terms"), { multiline: true, initialValue: p?.terms ?? "" }),
			],
			submit: { label: t("prog.save"), actionId: current ? `save_programme:${current.id}` : "save_programme" },
		}),
	);
	return { blocks: out };
}

export interface LinksState {
	cursor?: string;
	tag?: string;
	editing?: string;
}

const routingOf = (t: T, l: Link) =>
	[l.geo && Object.keys(l.geo).length ? t("links.countries", { n: Object.keys(l.geo).length }) : "", l.split ? t("links.splitRunning", { count: l.split.variants.length }) : ""].filter(Boolean).join(" · ") || "—";

const geoText = (l: Link) =>
	Object.entries(l.geo ?? {})
		.map(([c, x]) => `${c}=${x.url}`)
		.join("\n");
const variantsText = (l: Link) => (l.split?.variants ?? []).map((v) => `${v.weight} ${v.url}`).join("\n");

async function linksView(ctx: PluginContext, t: T, s: Settings, state: LinksState = {}, isAdmin = false): Promise<View> {
	const tag = tagsOf([state.tag ?? ""])[0];
	const [page, progs] = await Promise.all([stores(ctx).links.query({ orderBy: { createdAt: "desc" }, limit: tag ? 100 : 50, cursor: state.cursor }), allProgrammes(ctx)]);
	const names = new Map(progs.map((p) => [p.id, p.data.name]));
	const items = tag ? page.items.filter((l) => l.data.tags?.includes(tag)) : page.items;
	const live = page.items.filter((l) => !l.data.retiredAt);
	const editing = state.editing ? live.find((l) => l.data.slug === state.editing)?.data : undefined;
	const out: Block[] = [
		b.header(t("links.title")),
		b.context(t("links.intro", { prefix: s.prefix })),
		b.form({ blockId: "filter", fields: [e.textInput("tag", t("links.tagFilter"), { initialValue: tag ?? "", placeholder: "cottages" })], submit: { label: t("pages.filter"), actionId: "filter_links" } }),
		b.table({
			columns: [
				{ key: "path", label: t("col.path") },
				{ key: "programme", label: t("col.programme") },
				{ key: "destination", label: t("col.destination") },
				{ key: "tags", label: t("col.tags") },
				{ key: "routing", label: t("col.routing") },
				{ key: "health", label: t("col.health") },
			],
			rows: items.map(({ data }) => ({
				path: `${s.prefix}${data.slug}${data.retiredAt ? ` (${t("links.retired")})` : ""}`,
				programme: names.get(data.programmeId) ?? "—",
				destination: data.destination,
				tags: data.tags?.join(", ") || "—",
				routing: routingOf(t, data),
				health: !data.health ? t("links.unchecked") : data.health.status && data.health.status < 400 ? t("links.healthy") : t("links.broken", { status: data.health.status ?? "—" }),
			})),
			pageActionId: "links_page",
			emptyText: tag ? t("links.noneTagged", { tag }) : t("links.empty"),
			...(page.hasMore && page.cursor ? { nextCursor: page.cursor } : {}),
		}),
	];
	const tests = live.filter((l) => l.data.split);
	if (tests.length) {
		const rows = await totalsRows(ctx);
		const networkOf = new Map(progs.map((p) => [p.id, p.data.network]));
		for (const { id, data } of tests) {
			const split = data.split!;
			const period = periodOf({ from: split.startedAt.slice(0, 10), to: day() });
			const totals = totalsFor(period, rows.dayRows, rows.convRows, networkOf);
			out.push(
				b.header(t("split.title", { path: `${s.prefix}${data.slug}`, test: split.id })),
				b.context(t("split.since", { from: when(period.from) })),
				b.table({
					columns: [
						{ key: "arm", label: t("split.arm") },
						{ key: "url", label: t("col.destination") },
						{ key: "weight", label: t("split.weight") },
						{ key: "clicks", label: t("col.clicks") },
						{ key: "conversions", label: t("col.conversions") },
						{ key: "rate", label: t("col.rate") },
						{ key: "commission", label: t("col.commission") },
						{ key: "epc", label: t("col.epc") },
					],
					rows: split.variants.map((v) => {
						const m = metrics(totals.by.target.get(`${id}:split${split.id}:${v.key}`));
						return { arm: v.key.toUpperCase(), url: v.url, weight: String(v.weight), clicks: String(m.clicks), conversions: String(m.conversions), rate: pct(m.conversionRate), commission: sum(m.earnings, "commission"), epc: moneyOf(m.earnings, "epc") };
					}),
					pageActionId: "noop",
				}),
			);
			if (isAdmin)
				out.push(
					b.form({
						blockId: `end:${data.slug}`,
						fields: [e.select("keep", t("split.keep"), [...split.variants.map((v) => ({ label: t("split.keepArm", { arm: v.key.toUpperCase() }), value: v.key })), { label: t("split.keepNone"), value: "none" }])],
						submit: { label: t("split.end"), actionId: `end_split:${data.slug}` },
					}),
				);
		}
	}
	if (live.length) out.push(b.form({ blockId: "retire", fields: [e.select("slug", t("links.retire"), live.map((l) => ({ label: `${s.prefix}${l.data.slug}`, value: l.data.slug })))], submit: { label: t("links.retire"), actionId: "retire_link" } }));
	out.push(
		b.form({
			blockId: "add_link",
			fields: [e.textInput("destination", t("links.destination")), e.textInput("name", t("links.name")), e.textInput("slug", t("links.slug")), e.textInput("tags", t("links.tags"))],
			submit: { label: t("links.add"), actionId: "add_link" },
		}),
	);
	if (isAdmin && live.length) {
		out.push(b.form({ blockId: "edit", fields: [e.select("slug", t("links.edit"), live.map((l) => ({ label: `${s.prefix}${l.data.slug}`, value: l.data.slug })), editing ? { initialValue: editing.slug } : undefined)], submit: { label: t("links.edit"), actionId: "edit_link" } }));
		if (editing)
			out.push(
				b.header(t("links.editing", { path: `${s.prefix}${editing.slug}` })),
				b.context(t("links.editHelp")),
				b.form({
					blockId: "update_link",
					fields: [
						e.textInput("name", t("links.name"), { initialValue: editing.name ?? "" }),
						e.textInput("tags", t("links.tags"), { initialValue: editing.tags?.join(", ") ?? "" }),
						e.textInput("geo", t("links.geo"), { multiline: true, initialValue: geoText(editing), placeholder: "DE=https://www.example.de/…" }),
						e.textInput("variants", t("links.variants"), { multiline: true, initialValue: variantsText(editing), placeholder: "50 https://www.example.com/a" }),
					],
					submit: { label: t("links.save"), actionId: `update_link:${editing.slug}` },
				}),
			);
	}
	return { blocks: out };
}

async function opportunitiesView(ctx: PluginContext, t: T, s: Settings, isAdmin = false): Promise<View> {
	const res = await opportunities(ctx, s, await allProgrammes(ctx), 200);
	const scan: ScanState | null = res.scan;
	const out: Block[] = [
		b.header(t("opp.title")),
		b.context(t("opp.intro")),
		b.context(
			!scan
				? t("opp.notScanned", { entries: res.entries })
				: scan.finishedAt
					? t("opp.scanned", { when: when(scan.finishedAt), entries: res.entries })
					: t("opp.scanning", { done: scan.index, total: scan.collections.length, entries: scan.entries }),
		),
	];
	if (isAdmin) out.push(b.actions([e.button("scan_content", t("opp.scan"))]));
	out.push(
		b.table({
			columns: [
				{ key: "site", label: t("opp.site") },
				{ key: "links", label: t("opp.links") },
				{ key: "pages", label: t("opp.pages") },
				{ key: "examples", label: t("opp.examples") },
				{ key: "programme", label: t("col.programme") },
			],
			rows: res.opportunities.map((o) => ({
				site: o.hosts.length > 1 || o.hosts[0] !== o.site ? `${o.site} (${o.hosts.join(", ")})` : o.site,
				links: String(o.links),
				pages: String(o.pages),
				examples: o.examples.map((x) => x.entry).join(", "),
				programme: o.programme ? `${o.programme.name}: ${t(`opp.status.${o.programme.status}`)}` : "—",
			})),
			pageActionId: "noop",
			emptyText: t("opp.empty"),
		}),
	);
	return { blocks: out };
}

async function conversionsView(ctx: PluginContext, t: T, cursor?: string): Promise<View> {
	const { conversions, imports } = stores(ctx);
	const [page, runs, progs, queue] = await Promise.all([
		conversions.query({ orderBy: { occurredAt: "desc" }, limit: 50, cursor }),
		imports.query({ orderBy: { at: "desc" }, limit: 10 }),
		allProgrammes(ctx),
		ctx.kv.get<{ rows: unknown[] }>("import:queue"),
	]);
	const names = new Map(progs.map((p) => [p.id, p.data.name]));
	const out: Block[] = [b.header(t("conv.title")), b.context(t("conv.intro"))];
	if (queue) out.push(b.banner({ title: t("conv.running", { left: queue.rows.length }) }));
	out.push(
		b.table({
			columns: [
				{ key: "date", label: t("col.date") },
				{ key: "programme", label: t("col.programme") },
				{ key: "order", label: t("col.order") },
				{ key: "page", label: t("col.page") },
				{ key: "commission", label: t("col.commission") },
				{ key: "status", label: t("col.status") },
			],
			rows: page.items.map(({ data }) => ({ date: when(data.occurredAt), programme: (data.programmeId && names.get(data.programmeId)) || NETWORKS[data.network]?.name || data.network, order: data.externalId, page: data.page ?? "—", commission: money(data.commission, data.currency), status: data.status })),
			pageActionId: "conv_page",
			emptyText: t("conv.empty"),
			...(page.hasMore && page.cursor ? { nextCursor: page.cursor } : {}),
		}),
		b.accordion({
			label: t("conv.import"),
			defaultOpen: !page.items.length,
			blocks: [
				b.context(t("conv.importHelp")),
				b.form({
					blockId: "import",
					fields: [e.select("network", t("conv.network"), networkKeys.map((k) => ({ label: NETWORKS[k]!.name, value: k }))), e.textInput("file", t("col.file")), e.textInput("csv", t("conv.csv"), { multiline: true })],
					submit: { label: t("conv.import"), actionId: "import" },
				}),
			],
		}),
	);
	if (runs.items.length) {
		out.push(
			b.header(t("conv.imports")),
			b.table({
				columns: [
					{ key: "date", label: t("col.date") },
					{ key: "network", label: t("col.network") },
					{ key: "file", label: t("col.file") },
					{ key: "result", label: t("col.result") },
				],
				rows: runs.items.map(({ data }) => ({ date: when(data.at), network: NETWORKS[data.network]?.name ?? data.network, file: data.file ?? data.source, result: `${t("conv.importRow", data as never)}${data.problems.length ? ` · ${data.problems.slice(0, 3).join("; ")}` : ""}` })),
				pageActionId: "noop",
			}),
		);
	}
	return { blocks: out };
}

async function networksView(ctx: PluginContext, t: T): Promise<View> {
	const out: Block[] = [b.header(t("net.title")), b.context(t("net.intro"))];
	const api = `${ctx.site.url.replace(/\/$/, "")}/_emdash/api/plugins/affiliates/postback`;
	for (const k of networkKeys) {
		const n = NETWORKS[k]!;
		const acc = await account(ctx, k);
		out.push(b.header(n.name), b.context(n.doc));
		out.push(
			n.account.length
				? b.form({ blockId: `account:${k}`, fields: n.account.map((p) => e.textInput(p.key, `${p.label}${p.required ? "" : " (optional)"}`, { initialValue: acc[p.key] ?? "" })), submit: { label: t("net.save", { network: n.name }), actionId: `account:${k}` } })
				: b.context(t("net.none")),
		);
		const c = CONNECTORS[k];
		if (c) {
			const last = await ctx.kv.get<SyncState>(`sync:last:${k}`);
			out.push(
				b.context(last ? (last.error ? t("net.syncFailed", { when: when(last.at), error: last.error }) : t("net.synced", { when: when(last.at), rows: last.rows })) : t("net.syncNever")),
				b.actions([e.button(`sync:${k}`, t("net.syncNow", { network: n.name }))]),
			);
		}
	}
	out.push(b.divider(), b.context(t("net.postback", { url: api, network: "<network>" })));
	return { blocks: out };
}

async function pagesView(ctx: PluginContext, t: T, host?: string): Promise<View> {
	const rows = await pagesLinking(ctx, host);
	return {
		blocks: [
			b.header(t("pages.title")),
			b.context(t("pages.intro")),
			b.form({ blockId: "host", fields: [e.textInput("host", t("pages.host"), { initialValue: host ?? "", placeholder: "booking.com" })], submit: { label: t("pages.filter"), actionId: "pages_filter" } }),
			b.table({
				columns: [
					{ key: "entry", label: t("col.entry") },
					{ key: "programme", label: t("col.programme") },
					{ key: "url", label: t("col.url") },
				],
				rows: rows.slice(0, 200),
				pageActionId: "noop",
				emptyText: t("pages.empty"),
			}),
		],
	};
}

/** Actions that change where money goes, where links send people or what reports say: administrators only, as `programmes/save` is. */
const ADMIN_ONLY = /^(save_programme|account:|import$|kit:webhook_|update_link|end_split|scan_content)/;

export async function handleAdmin(ctx: PluginContext, t: T, s: Settings, i: Interaction, actor: string, isAdmin = false): Promise<View> {
	const toast = (view: View, good: boolean, message: string): View => ({ ...view, toast: { type: good ? "success" : "error", message } });
	if (i.type !== "page_load" && ADMIN_ONLY.test(i.action_id) && !isAdmin) {
		const id = i.action_id;
		const view = id.startsWith("kit:")
			? await webhooksScreen(ctx, t, EVENTS)
			: id === "import"
				? await conversionsView(ctx, t)
				: id.startsWith("account:")
					? await networksView(ctx, t)
					: id === "scan_content"
						? await opportunitiesView(ctx, t, s)
						: /^(update_link|end_split)/.test(id)
							? await linksView(ctx, t, s)
							: await programmesView(ctx, t, s);
		return toast(view, false, t("error.FORBIDDEN"));
	}
	const kit = await kitInteraction(ctx, t, i, EVENTS, { role: isAdmin ? 50 : 0 });
	if (kit) return kit;
	const home = () => reportView(ctx, t, s, {}, isAdmin);
	let back: () => Promise<View> = home;
	try {
		if (i.type === "page_load") {
			switch (i.page) {
				case "widget:clicks": {
					const r = await report(ctx, s, { days: 30 });
					const total: Earnings = {};
					for (const p of r.programmes) for (const [c, v] of Object.entries(p.earnings)) ((total[c] ??= { count: 0, commission: 0 }).commission += v.commission);
					return { blocks: [b.stats([{ label: t("widget.clicks"), value: String(r.clicks) }, { label: t("widget.commission"), value: sum(total, "commission") }])] };
				}
				case "/programmes":
					return programmesView(ctx, t, s);
				case "/links":
					return linksView(ctx, t, s, {}, isAdmin);
				case "/opportunities":
					return opportunitiesView(ctx, t, s, isAdmin);
				case "/conversions":
					return conversionsView(ctx, t);
				case "/networks":
					return networksView(ctx, t);
				case "/pages":
					return pagesView(ctx, t);
			}
			return home();
		}
		if (i.type === "block_action") {
			if (i.action_id === "links_page") return linksView(ctx, t, s, { cursor: cursorOf(i) }, isAdmin);
			if (i.action_id === "scan_content") {
				const st = await startScan(ctx, actor);
				return toast(await opportunitiesView(ctx, t, s, isAdmin), true, t("opp.scanQueued", { count: st.collections.length }));
			}
			if (i.action_id === "conv_page") return conversionsView(ctx, t, cursorOf(i));
			if (i.action_id.startsWith("sync:")) {
				const network = i.action_id.slice(5);
				const queued = await scheduleSync(ctx, s as never, network);
				return toast(await networksView(ctx, t), queued.length > 0, queued.length ? t("net.syncQueued") : t("net.syncMissing", { setting: CONNECTORS[network]?.secret ?? "" }));
			}
			return home();
		}
		const v = (i.values ?? {}) as Record<string, unknown>;
		const action = i.action_id;
		if (action === "period") return reportView(ctx, t, s, reportState(v), isAdmin);
		if (action === "edit_programme") return programmesView(ctx, t, s, str(v.id));
		if (action === "save_programme" || action.startsWith("save_programme:")) {
			const editing = action.includes(":") ? action.slice(action.indexOf(":") + 1) : null;
			back = () => programmesView(ctx, t, s, editing ?? undefined);
			const p = ProgrammeInput.safeParse({
				name: str(v.name),
				network: str(v.network),
				hosts: list(str(v.hosts)),
				params: parseParams(str(v.params)),
				autoLink: v.autoLink !== false,
				status: str(v.status) === "active" ? "active" : "paused",
				starts: str(v.starts) || null,
				ends: str(v.ends) || null,
				terms: str(v.terms) || null,
			});
			if (!p.success) throw new Refusal("INVALID_INPUT");
			const pid = await saveProgramme(ctx, editing, p.data, actor);
			return toast(await programmesView(ctx, t, s, pid), true, t("prog.saved", { name: p.data.name }));
		}
		if (action === "add_link") {
			back = () => linksView(ctx, t, s, {}, isAdmin);
			const r = await createLink(ctx, { destination: str(v.destination), name: str(v.name) || undefined, slug: str(v.slug).toLowerCase() || undefined, tags: tagsOf(str(v.tags)) }, actor);
			return toast(await linksView(ctx, t, s, {}, isAdmin), true, t("links.created", { path: `${s.prefix}${r.slug}` }));
		}
		if (action === "retire_link") {
			back = () => linksView(ctx, t, s, {}, isAdmin);
			await retireLink(ctx, str(v.slug), actor);
			return toast(await linksView(ctx, t, s, {}, isAdmin), true, t("links.retired"));
		}
		if (action === "filter_links") return linksView(ctx, t, s, { tag: str(v.tag) }, isAdmin);
		if (action === "edit_link") return linksView(ctx, t, s, { editing: str(v.slug) }, isAdmin);
		if (action.startsWith("update_link:")) {
			const slug = action.slice(12);
			back = () => linksView(ctx, t, s, { editing: slug }, isAdmin);
			const geo = parseGeoText(str(v.geo));
			const arms = parseVariantsText(str(v.variants));
			if (geo.problems.length) throw new Refusal(`GEO_INVALID:${geo.problems[0]}`);
			if (arms.problems.length) throw new Refusal(`VARIANTS_INVALID:${arms.problems[0]}`);
			if (arms.variants.some((x) => x.weight < 1 || x.weight > 100)) throw new Refusal("WEIGHT_INVALID");
			await updateLink(ctx, { slug, name: str(v.name) || null, tags: tagsOf(str(v.tags)), geo: geo.geo, variants: arms.variants }, actor);
			return toast(await linksView(ctx, t, s, { editing: slug }, isAdmin), true, t("links.saved", { path: `${s.prefix}${slug}` }));
		}
		if (action.startsWith("end_split:")) {
			const slug = action.slice(10);
			back = () => linksView(ctx, t, s, {}, isAdmin);
			const keep = str(v.keep) && str(v.keep) !== "none" ? str(v.keep) : null;
			await endSplit(ctx, slug, keep, actor);
			return toast(await linksView(ctx, t, s, {}, isAdmin), true, keep ? t("split.kept", { arm: keep.toUpperCase() }) : t("split.ended"));
		}
		if (action === "import") {
			back = () => conversionsView(ctx, t);
			const r = await enqueueImport(ctx, str(v.network), str(v.csv), str(v.file) || null, actor);
			return toast(await conversionsView(ctx, t), true, t("conv.queued", { rows: r.rows }));
		}
		if (action.startsWith("account:")) {
			back = () => networksView(ctx, t);
			const network = action.slice(8);
			await setAccount(ctx, network, Object.fromEntries(Object.entries(v).map(([k, x]) => [k, str(x)])), actor);
			return toast(await networksView(ctx, t), true, t("net.saved", { network: NETWORKS[network]?.name ?? network }));
		}
		if (action === "pages_filter") return pagesView(ctx, t, str(v.host) || undefined);
		return home();
	} catch (err) {
		let message = t("error.INTERNAL");
		if (err instanceof Refusal) {
			const at = err.code.indexOf(":");
			const [code, setting] = at < 0 ? [err.code, ""] : [err.code.slice(0, at), err.code.slice(at + 1)];
			message = t(`error.${code}`, { setting });
		} else logFailure(ctx.log, "admin", err);
		return toast(await back().catch(home), false, message);
	}
}
