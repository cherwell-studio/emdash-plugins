import type { StorageCollection } from "emdash";
import type { PluginContext } from "emdash/plugin";

import { type Block, type FieldDef, type Interaction, type T, type View, Refusal, blocks as b, cursorOf, elements as e, fieldInputs, fromForm, json, kitInteraction, signLink, when } from "@cherwell/emdash-kit";
import { enqueue, progress, work } from "./importer";
import { EVENTS, type Settings, type ShortLink, LinkInput, UpdateInput, createLink, deleteLink, expired, localDate, publicUrl, report, stores, updateLink } from "./links";

type Where = NonNullable<NonNullable<Parameters<StorageCollection<unknown>["query"]>[0]>["where"]>;
const API = "/_emdash/api/plugins/shortlinks";
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const statusOf = (t: T, l: ShortLink) => (expired(l) ? t("status.expired") : t(`status.${l.status}`));

async function listView(ctx: PluginContext, t: T, s: Settings, filter: { campaign?: string; status?: string } = {}, cursor?: string): Promise<View> {
	const { links } = stores(ctx);
	const where: Where = {};
	if (filter.campaign) where.campaign = filter.campaign;
	if (filter.status === "active" || filter.status === "disabled") where.status = filter.status;
	const [page, total, active] = await Promise.all([links.query({ where, orderBy: { createdAt: "desc" }, limit: 50, cursor }), links.count(), links.count({ status: "active" })]);
	const defs = json<FieldDef[]>(s.linkFields, []);
	const out: Block[] = [
		b.header(t("links.title")),
		b.context(t("links.intro")),
		b.stats([
			{ label: t("links.stats.total"), value: String(total) },
			{ label: t("links.stats.active"), value: String(active) },
		]),
		b.form({
			blockId: "filter",
			fields: [
				e.textInput("campaign", t("links.filter.campaign"), filter.campaign ? { initialValue: filter.campaign } : {}),
				e.select(
					"status",
					t("links.filter.status"),
					[
						{ label: t("links.filter.any"), value: "" },
						{ label: t("status.active"), value: "active" },
						{ label: t("status.disabled"), value: "disabled" },
					],
					{ initialValue: filter.status ?? "" },
				),
			],
			submit: { label: t("links.filter.apply"), actionId: "filter" },
		}),
		total === 0
			? b.empty({ title: t("links.empty.title"), description: t("links.empty.text") })
			: b.table({
					columns: [
						{ key: "link", label: t("col.link") },
						{ key: "goesTo", label: t("col.goesTo") },
						{ key: "campaign", label: t("col.campaign") },
						{ key: "status", label: t("col.status") },
						{ key: "clicks", label: t("col.clicks") },
						{ key: "created", label: t("col.created") },
					],
					rows: page.items.map(({ data }) => ({
						link: `${data.scope ? `${data.scope} ` : ""}${s.prefix}${data.code}`,
						goesTo: data.title ?? data.targetLabel ?? data.target,
						campaign: data.campaign ?? "",
						status: statusOf(t, data),
						clicks: String(data.clicks),
						created: when(data.createdAt),
					})),
					pageActionId: "links_page",
					emptyText: t("links.empty.title"),
					...(page.hasMore && page.cursor ? { nextCursor: page.cursor } : {}),
				}),
	];
	if (page.items.length) {
		out.push(
			b.form({
				blockId: "open",
				fields: [e.combobox("id", t("links.open"), page.items.map((l) => ({ label: `${s.prefix}${l.data.code} ${l.data.title ?? l.data.targetLabel ?? ""}`.trim(), value: l.id })))],
				submit: { label: t("links.openButton"), actionId: "open" },
			}),
		);
	}
	out.push(
		b.accordion({
			label: t("links.create"),
			defaultOpen: total === 0,
			blocks: [
				b.form({
					blockId: "create",
					fields: [
						e.textInput("target", t("links.target"), { placeholder: "https://example.com/page" }),
						e.textInput("title", t("links.title.field")),
						e.textInput("code", t("links.code")),
						e.textInput("campaign", t("links.campaign")),
						e.textInput("scope", t("links.scope")),
						e.textInput("utmSource", t("links.utmSource"), { placeholder: "leaflet" }),
						e.textInput("utmMedium", t("links.utmMedium"), { placeholder: "print" }),
						e.textInput("utmCampaign", t("links.utmCampaign")),
						e.dateInput("expiresOn", t("links.expires")),
						...fieldInputs(defs),
					],
					submit: { label: t("links.create"), actionId: "create" },
				}),
			],
		}),
	);
	return { blocks: out };
}

async function detailView(ctx: PluginContext, t: T, s: Settings, id: string): Promise<View> {
	const l = await stores(ctx).links.get(id);
	if (!l) throw new Refusal("NOT_FOUND");
	const r = await report(ctx, id, 30, s.timeZone);
	const path = `${s.prefix}${l.code}`;
	const url = publicUrl(s, ctx.site.url, l.scope, l.code);
	const qrToken = await signLink(ctx, "qr", url, 3600);
	const defs = json<FieldDef[]>(s.linkFields, []);
	const opt = (v: string | null | undefined) => (v ? { initialValue: v } : {});
	return {
		blocks: [
			b.header(`${l.scope ? `${l.scope} ` : ""}${path}`),
			b.fields([
				{ label: t("col.goesTo"), value: l.targetLabel ? `${l.targetLabel} (${l.target})` : l.target },
				{ label: t("col.status"), value: statusOf(t, l) },
				{ label: t("col.campaign"), value: l.campaign ?? "—" },
				{ label: t("col.clicks"), value: String(l.clicks) },
				{ label: t("col.created"), value: when(l.createdAt) },
				{ label: "UTM", value: l.utm ? Object.entries(l.utm).map(([k, v]) => `${k}=${v}`).join(", ") : "—" },
			]),
			b.context(t("links.report", { clicks: t("n.clicks", { n: r.total }), qr: r.qr, bots: t("n.visits", { n: r.bots }) })),
			b.timeseriesChart({ series: [{ name: t("col.clicks"), data: r.series.map(([d, n]) => [Date.parse(`${d}T00:00:00Z`), n] as [number, number]) }], style: "bar", height: 220 }),
			b.columns([
				[b.header(t("links.topCountries")), b.context(r.countries.map(([k, v]) => `${k} ${v}`).join(" · ") || t("links.none"))],
				[b.header(t("links.topReferrers")), b.context(r.referrers.map(([k, v]) => `${k} ${v}`).join(" · ") || t("links.none"))],
			]),
			b.header(t("links.qr")),
			b.image({ url: `${API}/qr?t=${encodeURIComponent(qrToken)}`, alt: `QR code for ${url}` }),
			b.context(t("links.qrHelp")),
			b.form({
				blockId: "edit",
				fields: [
					e.textInput("target", t("links.target"), opt(l.target)),
					e.textInput("title", t("links.title.field"), opt(l.title)),
					e.textInput("campaign", t("links.campaign"), opt(l.campaign)),
					e.textInput("utmSource", t("links.utmSource"), opt(l.utm?.source)),
					e.textInput("utmMedium", t("links.utmMedium"), opt(l.utm?.medium)),
					e.textInput("utmCampaign", t("links.utmCampaign"), opt(l.utm?.campaign)),
					e.dateInput("expiresOn", t("links.expires"), opt(l.expiresAt ? localDate(new Date(l.expiresAt), s.timeZone) : null)),
					...fieldInputs(defs, l.custom),
				],
				submit: { label: t("links.save"), actionId: `save:${id}` },
			}),
			b.actions([
				e.button("back", t("links.back")),
				l.status === "active"
					? e.button("disable", t("links.disable"), { value: id, style: "danger", confirm: { title: t("links.disable"), text: t("links.disableConfirm", { path }), confirm: t("links.disable"), deny: t("common.cancel"), style: "danger" } })
					: e.button("enable", t("links.enable"), { value: id }),
				e.button("delete", t("links.delete"), { value: id, style: "danger", confirm: { title: t("links.delete"), text: t("links.deleteConfirm", { path }), confirm: t("links.delete"), deny: t("common.cancel"), style: "danger" } }),
			]),
		],
	};
}

async function importView(ctx: PluginContext, t: T): Promise<View> {
	const q = await progress(ctx);
	const exportToken = await signLink(ctx, "export", "links", 600);
	const out: Block[] = [b.header(t("import.title")), b.context(t("import.intro"))];
	if (q?.total) {
		out.push(b.stats([{ label: t("import.progress", { done: q.done, total: q.total, skipped: q.skipped }), value: `${Math.round(((q.done + q.skipped) / q.total) * 100)}%` }]));
		if (q.errors.length) out.push(b.context(q.errors.slice(0, 10).join(" · ")));
		if (q.rows.length) out.push(b.actions([e.button("import_work", t("import.continue"))]));
	}
	out.push(
		b.form({ blockId: "import", fields: [e.textInput("csv", t("import.csv"), { multiline: true })], submit: { label: t("import.submit"), actionId: "import" } }),
		b.header(t("import.export")),
		b.context(t("import.exportHelp")),
		b.actions([e.link(t("import.export"), { kind: "external", url: `${ctx.site.url.replace(/\/$/, "")}${API}/export?t=${encodeURIComponent(exportToken)}` })]),
	);
	return { blocks: out };
}

async function widget(ctx: PluginContext, t: T): Promise<View> {
	const active = await stores(ctx).links.count({ status: "active" });
	return { blocks: [b.stats([{ label: t("widget.links"), value: String(active) }])] };
}

function inputFrom(v: Record<string, unknown>) {
	return {
		target: str(v.target),
		code: str(v.code),
		scope: str(v.scope),
		title: str(v.title),
		campaign: str(v.campaign),
		utmSource: str(v.utmSource),
		utmMedium: str(v.utmMedium),
		utmCampaign: str(v.utmCampaign),
		expiresOn: str(v.expiresOn),
		custom: fromForm(v),
	};
}

/** `user` is the route's user: webhooks (which send link data elsewhere) are managed by administrators only. */
export async function handleAdmin(ctx: PluginContext, t: T, s: Settings, i: Interaction, actor: string | null, user?: { role?: number | null } | null): Promise<View> {
	const kit = await kitInteraction(ctx, t, i, EVENTS, user);
	if (kit) return kit;
	const toast = (view: View, ok: boolean, message: string): View => ({ ...view, toast: { type: ok ? "success" : "error", message } });
	// Every view is awaited inside the try, so a refusal becomes a toast rather than escaping as a bare error.
	try {
		if (i.type === "page_load") {
			if (i.page === "widget:clicks") return await widget(ctx, t);
			if (i.page === "/import") return await importView(ctx, t);
			return await listView(ctx, t, s);
		}
		if (i.type === "block_action") {
			const id = typeof i.value === "string" ? i.value : "";
			switch (i.action_id) {
				case "links_page":
					return await listView(ctx, t, s, {}, cursorOf(i));
				case "back":
					return await listView(ctx, t, s);
				case "disable":
				case "enable":
					await updateLink(ctx, s, id, { status: i.action_id === "disable" ? "disabled" : "active" }, actor);
					return toast(await detailView(ctx, t, s, id), true, t("links.saved"));
				case "delete":
					await deleteLink(ctx, s, id, actor);
					return toast(await listView(ctx, t, s), true, t("links.deleted"));
				case "import_work":
					await work(ctx, s);
					return await importView(ctx, t);
			}
			return await listView(ctx, t, s);
		}
		const v = (i.values ?? {}) as Record<string, unknown>;
		const [action, id = ""] = i.action_id.split(":");
		switch (action) {
			case "filter":
				return await listView(ctx, t, s, { campaign: str(v.campaign), status: str(v.status) });
			case "open":
				return await detailView(ctx, t, s, str(v.id));
			case "create": {
				const parsed = LinkInput.safeParse(inputFrom(v));
				if (!parsed.success) throw new Refusal("INVALID_INPUT");
				const res = await createLink(ctx, s, parsed.data, actor);
				return toast(await detailView(ctx, t, s, res.id), true, t("links.created", { path: `${s.prefix}${res.link.code}` }));
			}
			case "save": {
				const { code: _c, scope: _s, ...rest } = inputFrom(v);
				const parsed = UpdateInput.safeParse(rest);
				if (!parsed.success) throw new Refusal("INVALID_INPUT");
				await updateLink(ctx, s, id, parsed.data, actor);
				return toast(await detailView(ctx, t, s, id), true, t("links.saved"));
			}
			case "import": {
				const n = await enqueue(ctx, str(v.csv), actor);
				await work(ctx, s);
				return toast(await importView(ctx, t), true, t("import.queued", { count: n }));
			}
		}
		return await listView(ctx, t, s);
	} catch (err) {
		const code = err instanceof Refusal ? err.code : "INTERNAL";
		if (!(err instanceof Refusal)) ctx.log.error("Admin action failed", { action: i.type === "page_load" ? i.page : i.action_id });
		return toast(await listView(ctx, t, s), false, t(`error.${code}`));
	}
}
