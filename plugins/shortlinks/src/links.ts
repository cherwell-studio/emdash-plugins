import type { StorageCollection } from "emdash";
import type { PluginContext } from "emdash/plugin";
import { z } from "zod";

import { type FieldDef, Refusal, audit, emit, json, list, loadSettings, validateFields } from "@cherwell/emdash-kit";

// ── Model ──────────────────────────────────────────────────────────────────

export interface ShortLink {
	/** `${scope}|${code}`: unique. */
	key: string;
	/** A site key (when one install serves several sites), or "" for every site. */
	scope: string;
	code: string;
	/** An absolute http(s) URL, or "collection:id" for an entry. */
	target: string;
	/** The entry's title when the target is an entry, for lists. */
	targetLabel?: string | null;
	title: string | null;
	campaign: string | null;
	utm: { source?: string; medium?: string; campaign?: string } | null;
	status: "active" | "disabled";
	expiresAt: string | null;
	clicks: number;
	createdAt: string;
	updatedAt: string;
	/** EmDash user id, never an email. */
	createdBy: string | null;
	custom: Record<string, unknown>;
}

/** One document per link per month, so a report reads one or two rows. */
export interface MonthStats {
	linkId: string;
	month: string;
	days: Record<string, number>;
	qr: number;
	bots: number;
	countries: Record<string, number>;
	referrers: Record<string, number>;
}

export const SETTINGS = {
	prefix: "/s/",
	fallback: "/",
	passParams: "ref,gclid,fbclid,msclkid,utm_content,utm_term",
	publicOrigin: "",
	scopeOrigins: "",
	serverKey: "",
	webhookSecret: "",
	statsMonths: 24,
	auditDays: 365,
	callBudget: 28,
	linkFields: "",
	codeLength: 7,
	/** No 0/o, 1/l/i: codes get read aloud and typed from print. */
	codeAlphabet: "abcdefghjkmnpqrstuvwxyz23456789",
	reservedCodes: "",
	redirectStatus: "302",
	repeatSeconds: 60,
	recordCountries: true,
	recordReferrers: true,
	timeZone: "UTC",
	qrLevel: "M",
	qrScale: 8,
	qrMargin: 4,
};
export type Settings = typeof SETTINGS;

const clamp = (n: number, min: number, max: number, fallback: number) => (Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback);

/** A time zone Intl knows, or UTC. */
export function zoneOf(tz: unknown): string {
	if (typeof tz !== "string" || !tz.trim()) return "UTC";
	try {
		return new Intl.DateTimeFormat("en-CA", { timeZone: tz.trim() }).resolvedOptions().timeZone;
	} catch {
		return "UTC";
	}
}

/** Settings as saved, made safe: out-of-range or malformed values fall back to their defaults. */
export function normalise(raw: Settings): Settings {
	const s = { ...raw };
	s.codeLength = clamp(s.codeLength, 4, 32, SETTINGS.codeLength);
	const alphabet = [...new Set(String(s.codeAlphabet).toLowerCase().replace(/[^a-z0-9]/g, ""))].join("");
	s.codeAlphabet = alphabet.length >= 10 ? alphabet : SETTINGS.codeAlphabet;
	s.redirectStatus = ["301", "302", "307", "308"].includes(String(s.redirectStatus)) ? String(s.redirectStatus) : SETTINGS.redirectStatus;
	s.repeatSeconds = clamp(s.repeatSeconds, 0, 86_400, SETTINGS.repeatSeconds);
	s.timeZone = zoneOf(s.timeZone);
	s.qrLevel = ["L", "M", "Q", "H"].includes(String(s.qrLevel).toUpperCase()) ? String(s.qrLevel).toUpperCase() : SETTINGS.qrLevel;
	s.qrScale = clamp(s.qrScale, 1, 40, SETTINGS.qrScale);
	s.qrMargin = clamp(s.qrMargin, 0, 16, SETTINGS.qrMargin);
	s.statsMonths = clamp(s.statsMonths, 1, 120, SETTINGS.statsMonths);
	return s;
}
export const settings = async (ctx: PluginContext) => normalise(await loadSettings(ctx, SETTINGS));

export const EVENTS = ["shortlink.created", "shortlink.updated", "shortlink.deleted"];

export function stores(ctx: PluginContext) {
	const s = ctx.storage as Record<string, StorageCollection<unknown>>;
	return { links: s.links as StorageCollection<ShortLink>, stats: s.stats as StorageCollection<MonthStats> };
}

// ── Rules ──────────────────────────────────────────────────────────────────

export const CODE = /^[a-z0-9][a-z0-9-]{2,31}$/;
const SCOPE = /^[a-z0-9-]{0,40}$/;
const ENTRY = /^[a-z][a-z0-9_]*:[A-Za-z0-9_-]{1,64}$/;

export const linkId = (scope: string, code: string) => `sl_${scope || "_"}_${code}`;

/** The calendar date ("YYYY-MM-DD") at an instant in a time zone. */
export function localDate(d: Date, tz: string): string {
	if (tz === "UTC") return d.toISOString().slice(0, 10);
	const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
	return `${p.year}-${p.month}-${p.day}`;
}

/** The last second of a calendar day in a time zone, as an ISO instant. */
export function endOfDay(date: string, tz: string): string {
	const wall = Date.parse(`${date}T23:59:59Z`);
	let at = wall;
	if (tz !== "UTC") {
		// Two passes find the offset in force at that wall time, DST included.
		for (let i = 0; i < 2; i++) {
			const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(at)).map((x) => [x.type, x.value]));
			const shown = Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second));
			at += wall - shown;
		}
	}
	return `${new Date(at).toISOString().slice(0, 19)}Z`;
}

/** Unbiased random code from the configured alphabet (rejection sampling). */
function randomCode(s: Settings): string {
	const alphabet = s.codeAlphabet;
	const limit = 256 - (256 % alphabet.length);
	let out = "";
	while (out.length < s.codeLength) {
		for (const b of crypto.getRandomValues(new Uint8Array(s.codeLength * 2))) if (b < limit && out.length < s.codeLength) out += alphabet[b % alphabet.length];
	}
	return out;
}

const reserved = (s: Settings, code: string) => list(s.reservedCodes.toLowerCase()).includes(code);

export function isUrl(target: string): boolean {
	try {
		const u = new URL(target);
		return (u.protocol === "https:" || u.protocol === "http:") && !!u.hostname;
	} catch {
		return false;
	}
}

export const LinkInput = z.object({
	target: z.string().trim().min(3).max(2000),
	code: z.string().trim().toLowerCase().max(32).optional().or(z.literal("")),
	scope: z.string().trim().toLowerCase().max(40).optional().or(z.literal("")),
	title: z.string().trim().max(200).optional(),
	campaign: z.string().trim().max(80).optional(),
	utmSource: z.string().trim().max(80).optional(),
	utmMedium: z.string().trim().max(80).optional(),
	utmCampaign: z.string().trim().max(80).optional(),
	expiresOn: z
		.string()
		.regex(/^\d{4}-\d{2}-\d{2}$/)
		.optional()
		.or(z.literal("")),
	custom: z.record(z.string(), z.unknown()).optional(),
});
export type LinkInput = z.infer<typeof LinkInput>;

const fields = (s: Settings) => json<FieldDef[]>(s.linkFields, []);

/** Check a target; for an entry, return its title for lists. */
async function checkTarget(ctx: PluginContext, target: string): Promise<string | null> {
	if (isUrl(target)) return null;
	if (!ENTRY.test(target)) throw new Refusal("TARGET_INVALID");
	const [collection, id] = target.split(":") as [string, string];
	const found = await ctx.content?.get(collection, id).catch(() => null);
	if (!found) throw new Refusal("ENTRY_NOT_FOUND");
	return typeof found.data.title === "string" ? found.data.title.slice(0, 200) : (found.slug ?? null);
}

function utmOf(i: LinkInput) {
	return i.utmSource || i.utmMedium || i.utmCampaign ? { ...(i.utmSource ? { source: i.utmSource } : {}), ...(i.utmMedium ? { medium: i.utmMedium } : {}), ...(i.utmCampaign ? { campaign: i.utmCampaign } : {}) } : null;
}

// ── Operations ─────────────────────────────────────────────────────────────

/** Create a link. Insert-only, so two creates racing for one code can't overwrite each other. */
export async function createLink(ctx: PluginContext, s: Settings, input: LinkInput, actor: string | null) {
	const scope = input.scope ?? "";
	if (!SCOPE.test(scope)) throw new Refusal("INVALID_INPUT");
	const targetLabel = await checkTarget(ctx, input.target);
	const { values: custom, errors } = validateFields(fields(s), input.custom ?? {});
	if (Object.keys(errors).length) throw new Refusal("INVALID_INPUT");
	const now = new Date().toISOString();
	const chosen = input.code || "";
	if (chosen && !CODE.test(chosen)) throw new Refusal("CODE_INVALID");
	if (chosen && reserved(s, chosen)) throw new Refusal("CODE_RESERVED");

	for (let attempt = 0; attempt < (chosen ? 1 : 4); attempt++) {
		const code = chosen || randomCode(s);
		if (reserved(s, code)) continue;
		const link: ShortLink = {
			key: `${scope}|${code}`,
			scope,
			code,
			target: input.target,
			targetLabel,
			title: input.title || null,
			campaign: input.campaign || input.utmCampaign || null,
			utm: utmOf(input),
			status: "active",
			expiresAt: input.expiresOn ? endOfDay(input.expiresOn, s.timeZone) : null,
			clicks: 0,
			createdAt: now,
			updatedAt: now,
			createdBy: actor,
			custom,
		};
		const res = await stores(ctx).links.compareAndSet(linkId(scope, code), null, link);
		if (res.applied) {
			await audit(ctx, actor ?? "api", "shortlink.create", linkId(scope, code), null, { code, target: link.target });
			await emit(ctx, "shortlink.created", publicView(link, s));
			return { id: linkId(scope, code), link };
		}
		if (chosen) throw new Refusal("CODE_TAKEN");
	}
	throw new Refusal("CODE_EXHAUSTED");
}

export const UpdateInput = LinkInput.partial().extend({ status: z.enum(["active", "disabled"]).optional() }).omit({ code: true, scope: true });

/** Change fields; counters are never written, so clicks in flight aren't lost. */
export async function updateLink(ctx: PluginContext, s: Settings, id: string, input: z.infer<typeof UpdateInput>, actor: string | null) {
	const { links } = stores(ctx);
	const current = await links.get(id);
	if (!current) throw new Refusal("NOT_FOUND");
	const set: Partial<ShortLink> = { updatedAt: new Date().toISOString() };
	if (input.target !== undefined) {
		set.targetLabel = await checkTarget(ctx, input.target);
		set.target = input.target;
	}
	if (input.title !== undefined) set.title = input.title || null;
	if (input.campaign !== undefined) set.campaign = input.campaign || null;
	if (input.status !== undefined) set.status = input.status;
	if (input.expiresOn !== undefined) set.expiresAt = input.expiresOn ? endOfDay(input.expiresOn, s.timeZone) : null;
	if (input.utmSource !== undefined || input.utmMedium !== undefined || input.utmCampaign !== undefined) set.utm = utmOf({ ...current.utm, utmSource: input.utmSource ?? current.utm?.source, utmMedium: input.utmMedium ?? current.utm?.medium, utmCampaign: input.utmCampaign ?? current.utm?.campaign, target: "" });
	if (input.custom !== undefined) {
		const { values, errors } = validateFields(fields(s), input.custom);
		if (Object.keys(errors).length) throw new Refusal("INVALID_INPUT");
		set.custom = values;
	}
	const res = await links.updateIf(id, { where: {}, set: set as Record<string, unknown> });
	if (!res.applied) throw new Refusal("NOT_FOUND");
	const before = Object.fromEntries(Object.keys(set).filter((k) => k !== "updatedAt").map((k) => [k, current[k as keyof ShortLink]]));
	const after = Object.fromEntries(Object.entries(set).filter(([k]) => k !== "updatedAt"));
	await audit(ctx, actor ?? "api", "shortlink.update", id, before, after);
	await emit(ctx, "shortlink.updated", publicView({ ...current, ...set }, s));
	return { ...current, ...set };
}

export async function deleteLink(ctx: PluginContext, s: Settings, id: string, actor: string | null) {
	const { links, stats } = stores(ctx);
	const current = await links.get(id);
	if (!current) throw new Refusal("NOT_FOUND");
	await links.delete(id);
	// At most 121 monthly documents (120 months kept, plus this one): two pages.
	for (let page = 0; page < 2; page++) {
		const months = await stats.query({ where: { linkId: id }, limit: 100 });
		if (months.items.length) await stats.deleteMany(months.items.map((m) => m.id));
		if (!months.hasMore) break;
	}
	await audit(ctx, actor ?? "api", "shortlink.delete", id, { code: current.code, target: current.target }, null);
	await emit(ctx, "shortlink.deleted", publicView(current, s));
}

/** What callers and webhooks see. */
export function publicView(l: ShortLink, s: Settings) {
	return {
		code: l.code,
		scope: l.scope || null,
		path: `${s.prefix}${l.code}`,
		target: l.target,
		title: l.title,
		campaign: l.campaign,
		utm: l.utm,
		status: expired(l) ? "expired" : l.status,
		expiresAt: l.expiresAt,
		clicks: l.clicks,
		createdAt: l.createdAt,
		custom: l.custom,
	};
}

export const expired = (l: ShortLink) => !!l.expiresAt && l.expiresAt < new Date().toISOString();

// ── Resolve and count ──────────────────────────────────────────────────────

export interface Visit {
	query: string;
	method: string;
	human: boolean;
	qr: boolean;
	country: string | null;
	refererHost: string | null;
}

/** The link for a code: this site's own first, then one shared by every site. */
export async function find(ctx: PluginContext, scope: string, code: string) {
	const { links } = stores(ctx);
	if (scope) {
		const own = await links.get(linkId(scope, code));
		if (own) return { id: linkId(scope, code), link: own };
	}
	const shared = await links.get(linkId("", code));
	return shared ? { id: linkId("", code), link: shared } : null;
}

/**
 * Where a visit goes. The link's UTM tags always win; visitor parameters
 * pass through only when allow-listed, so nobody can rewrite a campaign or
 * smuggle parameters to a partner's site.
 */
export async function destination(ctx: PluginContext, s: Settings, link: ShortLink, query: string): Promise<{ url: string; entry: boolean }> {
	let base: string;
	let entry = false;
	if (ENTRY.test(link.target)) {
		const [collection, id] = link.target.split(":") as [string, string];
		base = (await ctx.content?.getPublicUrl?.(collection, id)?.catch(() => null)) ?? s.fallback;
		entry = true;
	} else base = link.target;
	const u = new URL(base, "https://placeholder.invalid");
	const allowed = new Set(list(s.passParams));
	for (const [k, v] of new URLSearchParams(query)) if (allowed.has(k) && !u.searchParams.has(k)) u.searchParams.set(k, v.slice(0, 200));
	if (link.utm?.source) u.searchParams.set("utm_source", link.utm.source);
	if (link.utm?.medium) u.searchParams.set("utm_medium", link.utm.medium);
	if (link.utm?.campaign) u.searchParams.set("utm_campaign", link.utm.campaign);
	const url = u.origin === "https://placeholder.invalid" ? `${u.pathname}${u.search}${u.hash}` : u.toString();
	return { url, entry };
}

/** Count a visit: one counter delta and one monthly document (compare-and-set, one retry). Days are the site's (`timeZone`). */
export async function count(ctx: PluginContext, id: string, visit: Visit, tz = "UTC") {
	const { links, stats } = stores(ctx);
	if (visit.human) await links.updateIf(id, { where: {}, delta: { clicks: { inc: 1 } } });
	const today = localDate(new Date(), tz);
	const month = today.slice(0, 7);
	const day = today.slice(8, 10);
	const statsId = `${id}:${month}`;
	for (let attempt = 0; attempt < 2; attempt++) {
		const cur = await stats.getVersioned(statsId);
		const doc: MonthStats = cur?.value ?? { linkId: id, month, days: {}, qr: 0, bots: 0, countries: {}, referrers: {} };
		if (visit.human) {
			doc.days[day] = (doc.days[day] ?? 0) + 1;
			if (visit.qr) doc.qr++;
			if (visit.country) doc.countries[visit.country] = (doc.countries[visit.country] ?? 0) + 1;
			if (visit.refererHost && Object.keys(doc.referrers).length < 50) doc.referrers[visit.refererHost] = (doc.referrers[visit.refererHost] ?? 0) + 1;
		} else doc.bots++;
		const res = await stats.compareAndSet(statsId, cur?.revision ?? null, doc);
		if (res.applied) return;
	}
}

/** Daily clicks for the last `days` days, from at most two monthly documents per month spanned. */
export async function report(ctx: PluginContext, id: string, days = 30, tz = "UTC") {
	const { stats } = stores(ctx);
	// Calendar days counted back from today in the site's time zone (no DST drift).
	const today = Date.parse(`${localDate(new Date(), tz)}T00:00:00Z`);
	const dates = Array.from({ length: days }, (_, i) => new Date(today - (days - 1 - i) * 86_400_000).toISOString().slice(0, 10));
	const res = await stats.query({ where: { linkId: id, month: { gte: dates[0]!.slice(0, 7) } }, limit: 24 });
	const byMonth = new Map(res.items.map((m) => [m.data.month, m.data]));
	const series: Array<[string, number]> = [];
	let qr = 0;
	let bots = 0;
	const countries: Record<string, number> = {};
	const referrers: Record<string, number> = {};
	for (const m of byMonth.values()) {
		qr += m.qr;
		bots += m.bots;
		for (const [k, v] of Object.entries(m.countries)) countries[k] = (countries[k] ?? 0) + v;
		for (const [k, v] of Object.entries(m.referrers)) referrers[k] = (referrers[k] ?? 0) + v;
	}
	for (const d of dates) series.push([d, byMonth.get(d.slice(0, 7))?.days[d.slice(8, 10)] ?? 0]);
	const top = (o: Record<string, number>) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 5);
	return { series, total: series.reduce((n, [, v]) => n + v, 0), qr, bots, countries: top(countries), referrers: top(referrers) };
}

/** The public address for a code, for QR codes and copy buttons. */
export function publicUrl(s: Settings, siteUrl: string, scope: string, code: string) {
	const origins = json<Record<string, unknown>>(s.scopeOrigins, {});
	const own = scope && origins && typeof origins === "object" ? origins[scope] : null;
	const origin = (typeof own === "string" && isUrl(own) ? own : "") || s.publicOrigin || siteUrl;
	return `${origin.replace(/\/$/, "")}${s.prefix}${code}`;
}
