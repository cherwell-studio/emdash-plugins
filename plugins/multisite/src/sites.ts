import type { StorageCollection } from "emdash";
import type { PluginContext } from "emdash/plugin";
import { z } from "zod";

import { type FieldDef, Refusal, audit, budgetOf, emit, json, list, loadSettings, validateFields } from "@cherwell/emdash-kit";

/**
 * Sites. Each site is a record here (domains, locale, its own fields) and a
 * term of the `site` taxonomy, which entries tick to appear on it. Core does
 * the per-site querying (`where: { site }`); the site kit resolves the host.
 */

export interface Site {
	key: string;
	name: string;
	/** Hostnames; the first is canonical. */
	domains: string[];
	/** Default language (the first of `locales`); kept for older readers. */
	locale: string | null;
	/** Languages this site publishes in; the first is its default. Must be among the install's EmDash locales. */
	locales: string[];
	/** Per-language fallback order for this site, e.g. { "cy": ["en-GB"] }. The default language is always tried last. */
	fallbacks: Record<string, string[]>;
	/** Put the default language in URLs too (/en-GB/…), not only the others. */
	prefixDefault: boolean;
	/** Per-site values defined by the install (brand colour, analytics id, contact email…). */
	fields: Record<string, unknown>;
	termId: string | null;
	createdAt: string;
	updatedAt: string;
}

export const SETTINGS = {
	taxonomy: "site",
	collections: "",
	requireSite: true,
	overrideFields: "",
	siteFields: "",
	webhookSecret: "",
	callBudget: 28,
	auditDays: 365,
};
export type Settings = typeof SETTINGS;
export const settings = (ctx: PluginContext) => loadSettings(ctx, SETTINGS);

export const EVENTS = ["multisite.site.created", "multisite.site.updated", "multisite.site.deleted", "multisite.entry.sites_changed"];

export const sitesStore = (ctx: PluginContext) => (ctx.storage as Record<string, StorageCollection<unknown>>).sites as StorageCollection<Site>;
export const sharedCollections = (s: Settings) => list(s.collections);
export const siteFieldDefs = (s: Settings) => json<FieldDef[]>(s.siteFields, []);
/** Fields an entry may override per site, by collection: { "listing": ["summary", "hero_image"] }. */
export const overrideFields = (s: Settings) => json<Record<string, string[]>>(s.overrideFields, {});

const KEY = /^[a-z][a-z0-9-]{1,40}$/;
const LOCALE = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const HOST = /^(?=.{1,253}$)(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))*(:\d{2,5})?$/;

export const SiteInput = z.object({
	key: z.string().trim().toLowerCase().regex(KEY),
	name: z.string().trim().min(1).max(120),
	domains: z.array(z.string().trim().toLowerCase().regex(HOST)).max(20).default([]),
	locale: z.string().trim().max(20).nullable().optional(),
	locales: z.array(z.string().trim().regex(LOCALE)).max(20).optional(),
	fallbacks: z.record(z.string().regex(LOCALE), z.array(z.string().regex(LOCALE)).max(10)).optional(),
	prefixDefault: z.boolean().optional(),
	fields: z.record(z.string(), z.unknown()).optional(),
});

/** "en-GB, cy" → ["en-GB","cy"]; "cy: en-GB; fr: en-GB, de" → { cy: ["en-GB"], fr: ["en-GB","de"] } */
export const parseLocales = (v: string) =>
	v
		.split(",")
		.map((x) => x.trim())
		.filter(Boolean);
export function parseFallbacks(v: string): Record<string, string[]> {
	const out: Record<string, string[]> = {};
	for (const part of v.split(";")) {
		const [from, to] = part.split(":");
		if (from?.trim() && to) out[from.trim()] = parseLocales(to);
	}
	return out;
}
export const formatFallbacks = (f: Record<string, string[]>) =>
	Object.entries(f)
		.map(([k, v]) => `${k}: ${v.join(", ")}`)
		.join("; ");

function localeSettings(input: { locale?: string | null; locales?: string[]; fallbacks?: Record<string, string[]>; prefixDefault?: boolean }, current?: Site) {
	const locales = input.locales?.length ? input.locales : input.locale ? [input.locale] : (current?.locales ?? (current?.locale ? [current.locale] : []));
	const fallbacks = input.fallbacks ?? current?.fallbacks ?? {};
	for (const [from, chain] of Object.entries(fallbacks)) {
		if (!locales.includes(from) || chain.some((l) => !locales.includes(l))) throw new Refusal("LOCALE_UNKNOWN");
	}
	return { locales, locale: locales[0] ?? null, fallbacks, prefixDefault: input.prefixDefault ?? current?.prefixDefault ?? false };
}
export type SiteInput = z.infer<typeof SiteInput>;

export const siteId = (key: string) => `site_${key}`;

/** All sites, ordered by name (one host call). */
export async function allSites(ctx: PluginContext): Promise<Site[]> {
	return (await sitesStore(ctx).query({ orderBy: { name: "asc" }, limit: 100 })).items.map((i) => i.data);
}

async function assertDomainsFree(ctx: PluginContext, key: string, domains: string[]) {
	const others = (await allSites(ctx)).filter((x) => x.key !== key);
	for (const d of domains) if (others.some((o) => o.domains.includes(d))) throw new Refusal("DOMAIN_TAKEN");
}

export async function createSite(ctx: PluginContext, s: Settings, input: SiteInput, actor: string) {
	await assertDomainsFree(ctx, input.key, input.domains);
	const { values, errors } = validateFields(siteFieldDefs(s), input.fields ?? {});
	if (Object.keys(errors).length) throw new Refusal("INVALID_INPUT");
	const existingTerm = (await ctx.taxonomies!.getTerms(s.taxonomy)).find((t) => t.slug === input.key);
	const term = existingTerm ?? (await (ctx.taxonomies as Required<NonNullable<PluginContext["taxonomies"]>>).createTerm(s.taxonomy, { label: input.name, slug: input.key }));
	const now = new Date().toISOString();
	const site: Site = { key: input.key, name: input.name, domains: input.domains, ...localeSettings(input), fields: values, termId: term.id, createdAt: now, updatedAt: now };
	const res = await sitesStore(ctx).compareAndSet(siteId(input.key), null, site);
	if (!res.applied) throw new Refusal("KEY_TAKEN");
	await bumpConfig(ctx);
	await audit(ctx, actor, "site.create", siteId(input.key), null, { name: site.name, domains: site.domains });
	await emit(ctx, "multisite.site.created", site);
	return site;
}

export async function updateSite(ctx: PluginContext, s: Settings, key: string, input: Partial<Omit<SiteInput, "key">>, actor: string) {
	const store = sitesStore(ctx);
	const current = await store.get(siteId(key));
	if (!current) throw new Refusal("NOT_FOUND");
	if (input.domains) await assertDomainsFree(ctx, key, input.domains);
	let fields = current.fields;
	if (input.fields) {
		const r = validateFields(siteFieldDefs(s), { ...current.fields, ...input.fields });
		if (Object.keys(r.errors).length) throw new Refusal("INVALID_INPUT");
		fields = r.values;
	}
	const next: Site = { ...current, ...(input.name ? { name: input.name } : {}), ...(input.domains ? { domains: input.domains } : {}), ...localeSettings(input, current), fields, updatedAt: new Date().toISOString() };
	await store.put(siteId(key), next);
	await bumpConfig(ctx);
	await audit(ctx, actor, "site.update", siteId(key), { name: current.name, domains: current.domains }, { name: next.name, domains: next.domains });
	await emit(ctx, "multisite.site.updated", next);
	return next;
}

/** Remove a site record. Its taxonomy term stays, so entries keep their tick until an editor removes it. */
export async function deleteSite(ctx: PluginContext, key: string, actor: string) {
	const store = sitesStore(ctx);
	const current = await store.get(siteId(key));
	if (!current) throw new Refusal("NOT_FOUND");
	await store.delete(siteId(key));
	await bumpConfig(ctx);
	await audit(ctx, actor, "site.delete", siteId(key), { name: current.name }, null);
	await emit(ctx, "multisite.site.deleted", { key });
}

/** The site kit caches configuration and checks this version to know when to reload. */
async function bumpConfig(ctx: PluginContext) {
	await ctx.kv.set("config:version", Date.now());
}

/** Public configuration for the site kit: keys, names, domains, locales and fields. */
export async function publicConfig(ctx: PluginContext) {
	const sites = await allSites(ctx);
	return {
		version: (await ctx.kv.get<number>("config:version")) ?? 0,
		sites: sites.map((x) => ({ key: x.key, name: x.name, domains: x.domains, locale: x.locale, locales: x.locales ?? (x.locale ? [x.locale] : []), fallbacks: x.fallbacks ?? {}, prefixDefault: x.prefixDefault ?? false, fields: x.fields })),
	};
}

// ── Entries ────────────────────────────────────────────────────────────────

export async function entrySites(ctx: PluginContext, s: Settings, collection: string, entryId: string) {
	return (await ctx.taxonomies!.getEntryTerms(collection, entryId, { taxonomy: s.taxonomy })).map((t) => t.slug);
}

export async function setEntrySites(ctx: PluginContext, s: Settings, collection: string, entryId: string, keys: string[], actor: string) {
	if (!sharedCollections(s).includes(collection)) throw new Refusal("COLLECTION_NOT_SHARED");
	const sites = await allSites(ctx);
	const wanted = sites.filter((x) => keys.includes(x.key) && x.termId);
	if (wanted.length !== new Set(keys).size) throw new Refusal("SITE_UNKNOWN");
	const tax = ctx.taxonomies as Required<NonNullable<PluginContext["taxonomies"]>>;
	const current = await tax.getEntryTerms(collection, entryId, { taxonomy: s.taxonomy });
	const add = wanted.filter((w) => !current.some((c) => c.id === w.termId)).map((w) => w.termId!);
	const remove = current.filter((c) => !keys.includes(c.slug)).map((c) => c.id);
	if (add.length) await tax.addEntryTerms(collection, entryId, s.taxonomy, add);
	if (remove.length) await tax.removeEntryTerms(collection, entryId, s.taxonomy, remove);
	await audit(ctx, actor, "entry.sites", `${collection}:${entryId}`, { sites: current.map((c) => c.slug) }, { sites: keys });
	await emit(ctx, "multisite.entry.sites_changed", { entry: `${collection}:${entryId}`, sites: keys });
}

// ── Background scan for entries with no site ───────────────────────────────

interface ScanState {
	collection: string;
	cursor: string | null;
	finished: boolean;
	checked: number;
	unassigned: Array<{ ref: string; title: string; status: string }>;
	startedAt: string;
}

const SCAN = "scan:state";

export async function startScan(ctx: PluginContext, collection: string) {
	const state: ScanState = { collection, cursor: null, finished: false, checked: 0, unassigned: [], startedAt: new Date().toISOString() };
	await ctx.kv.set(SCAN, state);
	return state;
}

export const scanState = (ctx: PluginContext) => ctx.kv.get<ScanState>(SCAN);

/**
 * Check one page of entries (one host call per entry), sized so the whole
 * page fits the remaining budget: a page is never half-done, so the cursor
 * is always exact.
 */
export async function continueScan(ctx: PluginContext, s: Settings, reserve = 2) {
	const state = await ctx.kv.get<ScanState>(SCAN);
	if (!state || state.finished) return state;
	const budget = budgetOf(ctx);
	const batch = Math.min(40, budget.remaining() - 2 - reserve);
	if (batch < 1) return state;
	const page = await ctx.content!.list(state.collection, { limit: batch, cursor: state.cursor ?? undefined });
	for (const item of page.items) {
		const keys = (await ctx.taxonomies!.getEntryTerms(state.collection, item.id, { taxonomy: s.taxonomy })).map((t) => t.slug);
		state.checked++;
		if (!keys.length && state.unassigned.length < 500) state.unassigned.push({ ref: `${state.collection}:${item.id}`, title: String(item.data.title ?? item.slug ?? item.id).slice(0, 120), status: item.status });
	}
	state.cursor = page.cursor ?? null;
	state.finished = !page.hasMore;
	await ctx.kv.set(SCAN, state);
	return state;
}

/** Put unassigned entries from the last scan on a site, as many as the budget allows. */
export async function assignUnassigned(ctx: PluginContext, s: Settings, key: string, actor: string, reserve = 8) {
	const state = await ctx.kv.get<ScanState>(SCAN);
	if (!state?.unassigned.length) return 0;
	const site = (await allSites(ctx)).find((x) => x.key === key);
	if (!site?.termId) throw new Refusal("SITE_UNKNOWN");
	const budget = budgetOf(ctx);
	const tax = ctx.taxonomies as Required<NonNullable<PluginContext["taxonomies"]>>;
	let done = 0;
	while (state.unassigned.length && budget.fits(3 + reserve)) {
		const next = state.unassigned.shift()!;
		const [collection, entryId] = next.ref.split(":") as [string, string];
		await tax.addEntryTerms(collection, entryId, s.taxonomy, [site.termId]);
		done++;
	}
	await ctx.kv.set(SCAN, state);
	await audit(ctx, actor, "entry.sites.bulk", `site:${key}`, null, { assigned: done });
	return done;
}

// ── Translation status ─────────────────────────────────────────────────────

export interface TranslationRow {
	ref: string;
	title: string;
	/** Languages the site publishes in that this entry has no translation for. */
	missing: string[];
	/** Translations last saved before the source changed. */
	outdated: string[];
}

interface TranslationState {
	site: string;
	collection: string;
	cursor: string | null;
	finished: boolean;
	checked: number;
	rows: TranslationRow[];
	startedAt: string;
}

const TRANSLATIONS = "translations:state";
/** A translation saved within this long of its source counts as up to date. */
const DRIFT_MS = 60_000;

export async function startTranslationCheck(ctx: PluginContext, s: Settings, siteKey: string, collection: string) {
	if (!sharedCollections(s).includes(collection)) throw new Refusal("COLLECTION_NOT_SHARED");
	const site = (await allSites(ctx)).find((x) => x.key === siteKey);
	if (!site) throw new Refusal("SITE_UNKNOWN");
	if ((site.locales ?? []).length < 2) throw new Refusal("ONE_LANGUAGE");
	const state: TranslationState = { site: siteKey, collection, cursor: null, finished: false, checked: 0, rows: [], startedAt: new Date().toISOString() };
	await ctx.kv.set(TRANSLATIONS, state);
	return state;
}

export const translationState = (ctx: PluginContext) => ctx.kv.get<TranslationState>(TRANSLATIONS);

/**
 * Check one page of the site's entries in its default language (one host
 * call per entry for its translations), recording what's missing or older
 * than the source.
 */
export async function continueTranslationCheck(ctx: PluginContext, s: Settings, reserve = 2) {
	const state = await ctx.kv.get<TranslationState>(TRANSLATIONS);
	if (!state || state.finished) return state;
	const site = (await allSites(ctx)).find((x) => x.key === state.site);
	if (!site) return state;
	const budget = budgetOf(ctx);
	const batch = Math.min(30, budget.remaining() - 2 - reserve);
	if (batch < 1) return state;
	const source = site.locales[0]!;
	const page = await ctx.content!.list(state.collection, { limit: batch, cursor: state.cursor ?? undefined, where: { locale: source } });
	for (const item of page.items) {
		const res = await ctx.content!.getTranslations!(state.collection, item.id);
		const byLocale = new Map(res.translations.map((x) => [x.locale ?? "", x]));
		const sourceAt = Date.parse(item.updatedAt);
		const missing = site.locales.slice(1).filter((l) => !byLocale.has(l));
		const outdated = site.locales.slice(1).filter((l) => {
			const tr = byLocale.get(l);
			return tr && Date.parse(tr.updatedAt) + DRIFT_MS < sourceAt;
		});
		state.checked++;
		if ((missing.length || outdated.length) && state.rows.length < 500) state.rows.push({ ref: `${state.collection}:${item.id}`, title: String(item.data.title ?? item.slug ?? item.id).slice(0, 120), missing, outdated });
	}
	state.cursor = page.cursor ?? null;
	state.finished = !page.hasMore;
	await ctx.kv.set(TRANSLATIONS, state);
	return state;
}
