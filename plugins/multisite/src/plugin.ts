import type { PluginContext, SandboxedPlugin } from "emdash/plugin";
import { z } from "zod";

import {
	type Block,
	type Interaction,
	type T,
	type View,
	Refusal,
	actorOf,
	audit,
	blocks as b,
	budgeted,
	deliverDue,
	elements as e,
	fail,
	fieldInputs,
	fromForm,
	kitInteraction,
	localeOf,
	logFailure,
	migrate,
	ok,
	parse,
	pruneAudit,
	pruneDeliveries,
	setBudget,
	translator,
} from "@cherwell/emdash-kit";
import {
	EVENTS,
	type Settings,
	SiteInput,
	allSites,
	assignUnassigned,
	continueScan,
	continueTranslationCheck,
	formatFallbacks,
	parseFallbacks,
	parseLocales,
	startTranslationCheck,
	translationState,
	createSite,
	deleteSite,
	entrySites,
	overrideFields,
	publicConfig,
	scanState,
	setEntrySites,
	settings,
	sharedCollections,
	siteFieldDefs,
	startScan,
	updateSite,
} from "./sites";
import { strings } from "./strings";

type RouteCtx = { input: unknown; request: { url: string; method: string; headers: Record<string, string> }; user?: { id: string }; ui?: { locale?: string; entry?: { collection: string; id: string } } };
type Ctx = PluginContext;

function route(name: string, handler: (r: RouteCtx, ctx: Ctx) => Promise<unknown>) {
	return async (r: RouteCtx, raw: Ctx) => {
		const ctx = budgeted(raw, `route:${name}`);
		try {
			return await handler(r, ctx);
		} catch (err) {
			if (err instanceof Refusal) return fail(err.code);
			logFailure(ctx.log, `route:${name}`, err);
			return fail("INTERNAL");
		}
	};
}

const MIGRATIONS: Array<(ctx: Ctx) => Promise<boolean>> = [];
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const csv = (v: unknown) =>
	str(v)
		.split(",")
		.map((x) => x.trim().toLowerCase())
		.filter(Boolean);

// ── Admin ──────────────────────────────────────────────────────────────────

async function sitesView(ctx: Ctx, t: T, s: Settings): Promise<View> {
	const [sites, defs, hasTaxonomy, scan] = await Promise.all([allSites(ctx), Promise.resolve(siteFieldDefs(s)), ctx.taxonomies!.getAll().then((all) => all.some((x) => x.name === s.taxonomy)), scanState(ctx)]);
	const collections = sharedCollections(s);
	const out: Block[] = [b.header(t("sites.title")), b.context(t("sites.intro"))];
	if (!hasTaxonomy) out.push(b.banner({ title: t("sites.noTaxonomy", { taxonomy: s.taxonomy }), description: t("sites.noTaxonomyHelp", { taxonomy: s.taxonomy }), variant: "alert" }));
	out.push(
		sites.length
			? b.table({
					columns: [
						{ key: "site", label: t("col.site") },
						{ key: "key", label: t("col.key") },
						{ key: "domains", label: t("col.domains") },
						{ key: "languages", label: t("col.languages") },
					],
					rows: sites.map((x) => ({ site: x.name, key: x.key, domains: x.domains.join(", "), languages: (x.locales ?? (x.locale ? [x.locale] : [])).join(", ") })),
					pageActionId: "sites_page",
				})
			: b.empty({ title: t("sites.empty.title"), description: t("sites.empty.text") }),
	);
	if (sites.length) {
		out.push(
			b.accordion({
				label: t("sites.edit"),
				blocks: sites.slice(0, 10).map((x) =>
					b.form({
						blockId: `edit_${x.key}`,
						fields: [
							e.textInput("name", t("field.name"), { initialValue: x.name }),
							e.textInput("domains", t("field.domains"), { initialValue: x.domains.join(", ") }),
							e.textInput("locales", t("field.locales"), { initialValue: (x.locales ?? (x.locale ? [x.locale] : [])).join(", ") }),
							e.textInput("fallbacks", t("field.fallbacks"), { initialValue: formatFallbacks(x.fallbacks ?? {}) }),
							e.toggle("prefixDefault", t("field.prefixDefault"), { initialValue: x.prefixDefault ?? false }),
							...fieldInputs(defs, x.fields),
						],
						submit: { label: `${t("common.save")}: ${x.name}`, actionId: `save:${x.key}` },
					}),
				),
			}),
			b.actions(sites.slice(0, 10).map((x) => e.button("delete", `${t("sites.delete")}: ${x.name}`, { value: x.key, style: "danger", confirm: { title: t("sites.delete"), text: t("sites.deleteConfirm", { name: x.name }), confirm: t("sites.delete"), deny: t("common.cancel"), style: "danger" } }))),
		);
	}
	out.push(
		b.accordion({
			label: t("sites.add"),
			defaultOpen: !sites.length,
			blocks: [
				b.form({
					blockId: "add",
					fields: [
						e.textInput("name", t("field.name"), { placeholder: "North Shore" }),
						e.textInput("key", t("field.key"), { placeholder: "north-shore" }),
						e.textInput("domains", t("field.domains"), { placeholder: "northshore.example, www.northshore.example" }),
						e.textInput("locales", t("field.locales"), { placeholder: "en-GB" }),
						e.textInput("fallbacks", t("field.fallbacks"), { placeholder: "cy: en-GB" }),
						e.toggle("prefixDefault", t("field.prefixDefault")),
						...fieldInputs(defs),
					],
					submit: { label: t("sites.add"), actionId: "add" },
				}),
			],
		}),
		b.header(t("scan.title")),
		b.context(t("scan.intro")),
	);
	if (!collections.length) out.push(b.context(t("scan.noCollections")));
	else {
		out.push(b.form({ blockId: "scan", fields: [e.select("collection", t("scan.collection"), collections.map((c) => ({ label: c, value: c })), { initialValue: scan?.collection ?? collections[0]! })], submit: { label: t("scan.start"), actionId: "scan" } }));
		if (scan) {
			out.push(b.context(t("scan.progress", { checked: scan.checked, missing: scan.unassigned.length, done: scan.finished ? t("scan.done") : "" })));
			if (scan.unassigned.length) {
				out.push(
					b.table({ columns: [{ key: "entry", label: t("col.entry") }, { key: "status", label: t("col.status") }], rows: scan.unassigned.slice(0, 25).map((u) => ({ entry: u.title, status: u.status })), pageActionId: "scan_rows" }),
					...(sites.length ? [b.form({ blockId: "assign", fields: [e.select("site", t("scan.assign"), sites.map((x) => ({ label: x.name, value: x.key })), { initialValue: sites[0]!.key })], submit: { label: t("scan.assignButton"), actionId: "assign" } })] : []),
				);
			} else if (scan.checked) out.push(b.context(t("scan.none")));
			if (!scan.finished) out.push(b.actions([e.button("scan_more", t("scan.continue"))]));
		}
	}
	return { blocks: out };
}

async function translationsView(ctx: Ctx, t: T, s: Settings): Promise<View> {
	const [sites, state] = await Promise.all([allSites(ctx), translationState(ctx)]);
	const multi = sites.filter((x) => (x.locales ?? []).length > 1);
	const collections = sharedCollections(s);
	const out: Block[] = [b.header(t("tr.title")), b.context(t("tr.intro"))];
	if (!multi.length) return { blocks: [...out, b.empty({ title: t("tr.noMulti"), description: "" })] };
	out.push(
		b.form({
			blockId: "tr",
			fields: [
				e.select("site", t("tr.site"), multi.map((x) => ({ label: `${x.name} (${x.locales.join(", ")})`, value: x.key })), { initialValue: state?.site ?? multi[0]!.key }),
				e.select("collection", t("tr.collection"), collections.map((c) => ({ label: c, value: c })), { initialValue: state?.collection ?? collections[0] ?? "" }),
			],
			submit: { label: t("tr.start"), actionId: "tr_start" },
		}),
	);
	if (state) {
		out.push(b.context(t("tr.progress", { checked: state.checked, problems: state.rows.length, done: state.finished ? t("scan.done") : "" })));
		out.push(
			state.rows.length
				? b.table({
						columns: [
							{ key: "entry", label: t("col.entry") },
							{ key: "missing", label: t("col.missing") },
							{ key: "outdated", label: t("col.outdated") },
						],
						rows: state.rows.slice(0, 100).map((r) => ({ entry: r.title, missing: r.missing.join(", "), outdated: r.outdated.join(", ") })),
						pageActionId: "tr_rows",
					})
				: b.context(t("tr.none")),
		);
		if (!state.finished) out.push(b.actions([e.button("tr_more", t("tr.continue"))]));
	}
	return { blocks: out };
}

/** The entry's latest data: its unpublished draft when there is one. */
async function latestData(ctx: Ctx, collection: string, entryId: string): Promise<Record<string, unknown> | null> {
	const item = await ctx.content!.get(collection, entryId);
	if (!item) return null;
	if (item.draftRevisionId && ctx.content!.getRevision) {
		const draft = await ctx.content!.getRevision(collection, entryId, item.draftRevisionId).catch(() => null);
		if (draft?.data) return draft.data as Record<string, unknown>;
	}
	return item.data;
}

/** The saved-entry panel: which sites the entry is on, and its per-site wording. */
async function panelView(ctx: Ctx, t: T, s: Settings, collection: string, entryId: string): Promise<View> {
	const [sites, current, data] = await Promise.all([allSites(ctx), entrySites(ctx, s, collection, entryId), latestData(ctx, collection, entryId)]);
	const fields = overrideFields(s)[collection] ?? [];
	const overrides = (data?.site_overrides ?? {}) as Record<string, Record<string, unknown>>;
	const out: Block[] = [
		b.form({
			blockId: "sites",
			fields: [e.checkbox("sites", t("panel.sites"), sites.map((x) => ({ label: x.name, value: x.key })), { initialValue: current })],
			submit: { label: t("common.save"), actionId: "panel_sites" },
		}),
	];
	if (fields.length) {
		for (const site of sites.filter((x) => current.includes(x.key)).slice(0, 6)) {
			out.push(
				b.form({
					blockId: `ov_${site.key}`,
					fields: fields.map((f) => e.textInput(f, f, { multiline: true, ...(typeof overrides[site.key]?.[f] === "string" ? { initialValue: overrides[site.key]![f] as string } : {}) })),
					submit: { label: t("panel.overrides", { site: site.name }), actionId: `panel_ov:${site.key}` },
				}),
			);
		}
		out.push(b.context(t("panel.overridesHelp")));
	}
	return { blocks: out };
}

async function handleAdmin(ctx: Ctx, t: T, s: Settings, i: Interaction, actor: string): Promise<View> {
	const kit = await kitInteraction(ctx, t, i, EVENTS);
	if (kit) return kit;
	const toast = (view: View, good: boolean, message: string): View => ({ ...view, toast: { type: good ? "success" : "error", message } });
	try {
		if (i.type === "page_load") {
			if (i.page === "/translations") return translationsView(ctx, t, s);
			if (i.page === "widget:sites") {
				const sites = await allSites(ctx);
				return { blocks: [b.stats([{ label: t("widget.sites"), value: String(sites.length) }]), b.context(sites.map((x) => x.name).join(" · ") || t("sites.empty.title"))] };
			}
			return sitesView(ctx, t, s);
		}
		if (i.type === "block_action") {
			if (i.action_id === "delete" && typeof i.value === "string") {
				const site = (await allSites(ctx)).find((x) => x.key === i.value);
				await deleteSite(ctx, i.value, actor);
				return toast(await sitesView(ctx, t, s), true, t("sites.deleted", { name: site?.name ?? String(i.value) }));
			}
			if (i.action_id === "tr_more") {
				await continueTranslationCheck(ctx, s, 10);
				return translationsView(ctx, t, s);
			}
			if (i.action_id === "scan_more") {
				// Keep enough budget to draw the page afterwards.
				await continueScan(ctx, s, 10);
				return sitesView(ctx, t, s);
			}
			return sitesView(ctx, t, s);
		}
		const v = (i.values ?? {}) as Record<string, unknown>;
		const [action, key = ""] = i.action_id.split(":");
		if (action === "add") {
			const p = SiteInput.safeParse({ key: str(v.key), name: str(v.name), domains: csv(v.domains), locales: parseLocales(str(v.locales)), fallbacks: parseFallbacks(str(v.fallbacks)), prefixDefault: v.prefixDefault === true, fields: fromForm(v) });
			if (!p.success) throw new Refusal("INVALID_INPUT");
			const site = await createSite(ctx, s, p.data, actor);
			return toast(await sitesView(ctx, t, s), true, t("sites.added", { name: site.name }));
		}
		if (action === "save") {
			const p = SiteInput.omit({ key: true }).partial().safeParse({ name: str(v.name) || undefined, domains: csv(v.domains), locales: parseLocales(str(v.locales)), fallbacks: parseFallbacks(str(v.fallbacks)), prefixDefault: v.prefixDefault === true, fields: fromForm(v) });
			if (!p.success) throw new Refusal("INVALID_INPUT");
			await updateSite(ctx, s, key, p.data, actor);
			return toast(await sitesView(ctx, t, s), true, t("sites.saved"));
		}
		if (action === "scan") {
			const collection = str(v.collection);
			if (!sharedCollections(s).includes(collection)) throw new Refusal("COLLECTION_NOT_SHARED");
			await startScan(ctx, collection);
			await continueScan(ctx, s, 10);
			return toast(await sitesView(ctx, t, s), true, t("scan.started", { collection }));
		}
		if (action === "tr_start") {
			try {
				await startTranslationCheck(ctx, s, str(v.site), str(v.collection));
				await continueTranslationCheck(ctx, s, 10);
				return toast(await translationsView(ctx, t, s), true, t("tr.started", { site: str(v.site) }));
			} catch (err) {
				if (err instanceof Refusal) return toast(await translationsView(ctx, t, s), false, t(`error.${err.code}`));
				throw err;
			}
		}
		if (action === "assign") {
			const n = await assignUnassigned(ctx, s, str(v.site), actor);
			return toast(await sitesView(ctx, t, s), true, t("scan.assigned", { n }));
		}
		return sitesView(ctx, t, s);
	} catch (err) {
		const code = err instanceof Refusal ? err.code : "INTERNAL";
		if (!(err instanceof Refusal)) logFailure(ctx.log, "admin", err);
		return toast(await sitesView(ctx, t, s), false, t(`error.${code}`));
	}
}

async function handlePanel(ctx: Ctx, t: T, s: Settings, r: RouteCtx, actor: string): Promise<View> {
	const entry = r.ui?.entry;
	if (!entry) throw new Refusal("NOT_FOUND");
	const i = r.input as Interaction;
	if (i.type === "form_submit" && i.action_id === "panel_sites") {
		const keys = Array.isArray((i.values as Record<string, unknown>)?.sites) ? ((i.values as Record<string, unknown>).sites as string[]) : [];
		await setEntrySites(ctx, s, entry.collection, entry.id, keys, actor);
		return { ...(await panelView(ctx, t, s, entry.collection, entry.id)), toast: { type: "success", message: t("sites.saved") } };
	}
	if (i.type === "form_submit" && i.action_id.startsWith("panel_ov:")) {
		const siteKey = i.action_id.slice("panel_ov:".length);
		const allowed = overrideFields(s)[entry.collection] ?? [];
		const data = await latestData(ctx, entry.collection, entry.id);
		if (!data) throw new Refusal("NOT_FOUND");
		const all = { ...((data.site_overrides ?? {}) as Record<string, Record<string, unknown>>) };
		const mine: Record<string, unknown> = {};
		for (const f of allowed) {
			const val = str((i.values as Record<string, unknown>)?.[f]);
			if (val) mine[f] = val.slice(0, 5000);
		}
		if (Object.keys(mine).length) all[siteKey] = mine;
		else delete all[siteKey];
		await ctx.content!.update!(entry.collection, entry.id, { site_overrides: all });
		await audit(ctx, actor, "entry.overrides", `${entry.collection}:${entry.id}`, { site: siteKey }, { fields: Object.keys(mine) });
		return { ...(await panelView(ctx, t, s, entry.collection, entry.id)), toast: { type: "success", message: t("panel.saved") } };
	}
	return panelView(ctx, t, s, entry.collection, entry.id);
}

// ── Plugin ─────────────────────────────────────────────────────────────────

const SitesSet = z.object({ collection: z.string().min(1).max(60), id: z.string().min(1).max(80), sites: z.array(z.string().max(40)).max(50) });
const EntryRef = z.object({ collection: z.string().min(1).max(60), id: z.string().min(1).max(80) });

async function policy(event: { collection: string; content: Record<string, unknown> }, raw: Ctx) {
	const ctx = budgeted(raw, "policy");
	const s = await settings(ctx);
	if (!s.requireSite || !sharedCollections(s).includes(event.collection)) return;
	const entryId = String(event.content.id ?? "");
	if (!entryId) return;
	if ((await entrySites(ctx, s, event.collection, entryId)).length === 0) return { cancel: true as const, reason: translator(strings, ctx.site.locale)("rule.noSite") };
}

const plugin: SandboxedPlugin = {
	hooks: {
		"plugin:activate": async (_e, raw) => {
			const ctx = budgeted(raw, "activate");
			await ctx.cron!.schedule("minute", { schedule: "* * * * *" });
			await ctx.cron!.schedule("daily", { schedule: "50 3 * * *" });
			await migrate(ctx, MIGRATIONS);
		},
		cron: async (event, raw) => {
			const ctx = budgeted(raw, `cron:${event.name}`);
			const s = await settings(ctx);
			setBudget(ctx, s.callBudget);
			if (event.name === "minute") {
				await deliverDue(ctx);
				await continueScan(ctx, s, 14);
				await continueTranslationCheck(ctx, s);
			}
			if (event.name === "daily") {
				await migrate(ctx, MIGRATIONS);
				await pruneDeliveries(ctx, 30);
				await pruneAudit(ctx, s.auditDays);
			}
		},
		"content:beforePublish": async (event, ctx) => policy(event, ctx),
		"content:beforeSchedule": async (event, ctx) => policy(event, ctx),
	},

	routes: {
		/** For the site kit: sites, domains, locales and per-site values. Cached for a minute. */
		config: {
			public: true,
			methods: ["GET"],
			cacheControl: "public, max-age=60, stale-while-revalidate=300",
			handler: route("config", async (_r, ctx) => ok(await publicConfig(ctx))),
		},
		"sites/list": { permission: "content:read", handler: route("sites/list", async (_r, ctx) => ok({ sites: await allSites(ctx) })) },
		"sites/create": {
			permission: "settings:manage",
			methods: ["POST"],
			handler: route("sites/create", async (r, ctx) => {
				const p = parse(SiteInput, r.input);
				if (!p.ok) return p;
				return ok({ site: await createSite(ctx, await settings(ctx), p.data, actorOf(r)) });
			}),
		},
		"entries/sites": {
			permission: "content:read",
			handler: route("entries/sites", async (r, ctx) => {
				const p = parse(EntryRef, r.input);
				if (!p.ok) return p;
				return ok({ sites: await entrySites(ctx, await settings(ctx), p.data.collection, p.data.id) });
			}),
		},
		"entries/sites/set": {
			permission: "content:edit_any",
			methods: ["POST"],
			handler: route("entries/sites/set", async (r, ctx) => {
				const p = parse(SitesSet, r.input);
				if (!p.ok) return p;
				await setEntrySites(ctx, await settings(ctx), p.data.collection, p.data.id, p.data.sites, actorOf(r));
				return ok({});
			}),
		},
		"translations/status": {
			permission: "content:edit_any",
			handler: route("translations/status", async (_r, ctx) => ok({ status: await translationState(ctx) })),
		},
		"translations/check": {
			permission: "content:edit_any",
			methods: ["POST"],
			handler: route("translations/check", async (r, ctx) => {
				const p = parse(z.object({ site: z.string().max(40), collection: z.string().max(60) }), r.input);
				if (!p.ok) return p;
				const s = await settings(ctx);
				await startTranslationCheck(ctx, s, p.data.site, p.data.collection);
				return ok({ status: await continueTranslationCheck(ctx, s) });
			}),
		},
		"editor/sites": {
			permission: "content:edit_any",
			handler: route("editor/sites", async (r, ctx) => handlePanel(ctx, translator(strings, localeOf(r)), await settings(ctx), r, actorOf(r))),
		},
		admin: {
			permission: "taxonomies:manage",
			handler: route("admin", async (r, ctx) => handleAdmin(ctx, translator(strings, localeOf(r)), await settings(ctx), r.input as Interaction, actorOf(r))),
		},
	},

	mcp: {
		tools: {
			sites_list: { description: "List the sites served from this install, with keys, domains and locales.", route: "sites/list", input: z.object({}), destructive: false },
			entry_sites_get: { description: "Say which sites an entry appears on.", route: "entries/sites", input: EntryRef, destructive: false },
			entry_sites_set: { description: "Set exactly which sites an entry appears on (by site key).", route: "entries/sites/set", input: SitesSet, destructive: true },
			translations_check: { description: "Start a check of one site's collection for missing or out-of-date translations; results build up in the background.", route: "translations/check", input: z.object({ site: z.string(), collection: z.string() }), destructive: false },
			translations_status: { description: "Read the latest translation check: entries missing a translation in one of the site's languages, or with translations older than the source.", route: "translations/status", input: z.object({}), destructive: false },
		},
	},
};

export default plugin;
