import type { PluginContext } from "emdash/plugin";

import { type Block, type Interaction, type T, type View, Refusal, blocks as b, cursorOf, elements as e, kitInteraction, list, logFailure, money, webhooksScreen, when } from "@cherwell/emdash-kit";
import { ProgrammeInput, type SyncState, account, scheduleSync, allProgrammes, createLink, enqueueImport, pagesLinking, report, retireLink, saveProgramme, setAccount } from "./core";
import { EVENTS, type Settings, isActive, stores } from "./model";
import { CONNECTORS } from "./connectors";
import { NETWORKS, networkKeys } from "./networks";

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
type Earnings = Record<string, { count: number; commission: number; approved?: number }>;
const sum = (e: Earnings, k: "commission" | "approved" | "count") =>
	Object.entries(e)
		.filter(([, v]) => (v[k] ?? 0) !== 0)
		.map(([cur, v]) => (k === "count" ? String(v.count) : money(v[k] ?? 0, cur)))
		.join(" + ") || (k === "count" ? "0" : "—");

async function reportView(ctx: PluginContext, t: T, days = 30): Promise<View> {
	const r = await report(ctx, days);
	const totals: Earnings = {};
	for (const p of r.programmes)
		for (const [cur, v] of Object.entries(p.earnings)) {
			const x = (totals[cur] ??= { count: 0, commission: 0, approved: 0 });
			x.count += v.count;
			x.commission += v.commission;
			x.approved! += v.approved ?? 0;
		}
	const out: Block[] = [
		b.header(t("report.title")),
		b.form({ blockId: "period", fields: [e.select("days", t("report.days"), [30, 90, 365].map((d) => ({ label: t(`report.d${d}`), value: String(d) })), { initialValue: String(days) })], submit: { label: t("report.days"), actionId: "period" } }),
		b.stats([
			{ label: t("report.clicks"), value: String(r.clicks) },
			{ label: t("report.conversions"), value: sum(totals, "count") },
			{ label: t("report.commission"), value: sum(totals, "commission") },
			{ label: t("report.approved"), value: sum(totals, "approved") },
		]),
	];
	if (!r.clicks && !r.programmes.length) return { blocks: [...out, b.empty({ title: t("report.empty") })] };
	out.push(
		b.timeseriesChart({ series: [{ name: t("report.clicks"), data: r.series.map(([d, n]) => [Date.parse(`${d}T00:00:00Z`), n]) }], style: "bar", yAxisName: t("report.clicks"), height: 220 }),
		b.header(t("report.byProgramme")),
		b.table({
			columns: [
				{ key: "programme", label: t("col.programme") },
				{ key: "clicks", label: t("col.clicks") },
				{ key: "commission", label: t("col.commission") },
				{ key: "approved", label: t("col.approved") },
			],
			rows: r.programmes.map((p) => ({ programme: p.name, clicks: String(p.clicks), commission: sum(p.earnings, "commission"), approved: sum(p.earnings, "approved") })),
			pageActionId: "noop",
		}),
		b.header(t("report.byPage")),
		b.table({
			columns: [
				{ key: "page", label: t("col.page") },
				{ key: "clicks", label: t("col.clicks") },
				{ key: "commission", label: t("col.commission") },
			],
			rows: r.pages.map((p) => ({ page: p.page, clicks: String(p.clicks), commission: sum(p.earnings, "commission") })),
			pageActionId: "noop",
		}),
	);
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

async function linksView(ctx: PluginContext, t: T, s: Settings, cursor?: string): Promise<View> {
	const [page, progs] = await Promise.all([stores(ctx).links.query({ orderBy: { createdAt: "desc" }, limit: 50, cursor }), allProgrammes(ctx)]);
	const names = new Map(progs.map((p) => [p.id, p.data.name]));
	const live = page.items.filter((l) => !l.data.retiredAt);
	return {
		blocks: [
			b.header(t("links.title")),
			b.context(t("links.intro", { prefix: s.prefix })),
			b.table({
				columns: [
					{ key: "path", label: t("col.path") },
					{ key: "programme", label: t("col.programme") },
					{ key: "destination", label: t("col.destination") },
					{ key: "health", label: t("col.health") },
				],
				rows: page.items.map(({ data }) => ({
					path: `${s.prefix}${data.slug}${data.retiredAt ? ` (${t("links.retired")})` : ""}`,
					programme: names.get(data.programmeId) ?? "—",
					destination: data.destination,
					health: !data.health ? t("links.unchecked") : data.health.status && data.health.status < 400 ? t("links.healthy") : t("links.broken", { status: data.health.status ?? "—" }),
				})),
				pageActionId: "links_page",
				emptyText: t("links.empty"),
				...(page.hasMore && page.cursor ? { nextCursor: page.cursor } : {}),
			}),
			...(live.length
				? [b.form({ blockId: "retire", fields: [e.select("slug", t("links.retire"), live.map((l) => ({ label: `${s.prefix}${l.data.slug}`, value: l.data.slug })))], submit: { label: t("links.retire"), actionId: "retire_link" } })]
				: []),
			b.form({
				blockId: "add_link",
				fields: [e.textInput("destination", t("links.destination")), e.textInput("name", t("links.name")), e.textInput("slug", t("links.slug"))],
				submit: { label: t("links.add"), actionId: "add_link" },
			}),
		],
	};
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

/** Actions that change where money goes or what reports say: administrators only, as `programmes/save` is. */
const ADMIN_ONLY = /^(save_programme|account:|import$|kit:webhook_)/;

export async function handleAdmin(ctx: PluginContext, t: T, s: Settings, i: Interaction, actor: string, isAdmin = false): Promise<View> {
	const toast = (view: View, good: boolean, message: string): View => ({ ...view, toast: { type: good ? "success" : "error", message } });
	if (i.type !== "page_load" && ADMIN_ONLY.test(i.action_id) && !isAdmin) {
		const view = i.action_id.startsWith("kit:") ? await webhooksScreen(ctx, t, EVENTS) : i.action_id === "import" ? await conversionsView(ctx, t) : i.action_id.startsWith("account:") ? await networksView(ctx, t) : await programmesView(ctx, t, s);
		return toast(view, false, t("error.FORBIDDEN"));
	}
	const kit = await kitInteraction(ctx, t, i, EVENTS, { role: isAdmin ? 50 : 0 });
	if (kit) return kit;
	let back: () => Promise<View> = () => reportView(ctx, t);
	try {
		if (i.type === "page_load") {
			switch (i.page) {
				case "widget:clicks": {
					const r = await report(ctx, 30);
					const total: Earnings = {};
					for (const p of r.programmes) for (const [c, v] of Object.entries(p.earnings)) ((total[c] ??= { count: 0, commission: 0 }).commission += v.commission);
					return { blocks: [b.stats([{ label: t("widget.clicks"), value: String(r.clicks) }, { label: t("widget.commission"), value: sum(total, "commission") }])] };
				}
				case "/programmes":
					return programmesView(ctx, t, s);
				case "/links":
					return linksView(ctx, t, s);
				case "/conversions":
					return conversionsView(ctx, t);
				case "/networks":
					return networksView(ctx, t);
				case "/pages":
					return pagesView(ctx, t);
			}
			return reportView(ctx, t);
		}
		if (i.type === "block_action") {
			if (i.action_id === "links_page") return linksView(ctx, t, s, cursorOf(i));
			if (i.action_id === "conv_page") return conversionsView(ctx, t, cursorOf(i));
			if (i.action_id.startsWith("sync:")) {
				const network = i.action_id.slice(5);
				const queued = await scheduleSync(ctx, s as never, network);
				return toast(await networksView(ctx, t), queued.length > 0, queued.length ? t("net.syncQueued") : t("net.syncMissing", { setting: CONNECTORS[network]?.secret ?? "" }));
			}
			return reportView(ctx, t);
		}
		const v = (i.values ?? {}) as Record<string, unknown>;
		const action = i.action_id;
		if (action === "period") return reportView(ctx, t, Math.min(400, Math.max(1, Math.floor(Number(str(v.days)) || 30))));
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
			back = () => linksView(ctx, t, s);
			const r = await createLink(ctx, { destination: str(v.destination), name: str(v.name) || undefined, slug: str(v.slug).toLowerCase() || undefined }, actor);
			return toast(await linksView(ctx, t, s), true, t("links.created", { path: `${s.prefix}${r.slug}` }));
		}
		if (action === "retire_link") {
			back = () => linksView(ctx, t, s);
			await retireLink(ctx, str(v.slug), actor);
			return toast(await linksView(ctx, t, s), true, t("links.retired"));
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
		return reportView(ctx, t);
	} catch (err) {
		let message = t("error.INTERNAL");
		if (err instanceof Refusal) {
			const [code, setting] = err.code.split(":");
			message = t(`error.${code}`, { setting: setting ?? "" });
		} else logFailure(ctx.log, "admin", err);
		return toast(await back().catch(() => reportView(ctx, t)), false, message);
	}
}
