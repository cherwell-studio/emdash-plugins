import type { PluginContext } from "emdash/plugin";
import { z } from "zod";

import { Refusal, audit, budgetOf, diff, emit, id, parseCsv, sha256 } from "@cherwell/emdash-kit";
import { type PublicConfig, hostOf, matcher, programmeForHost } from "./match";
import { type Click, type Conversion, type ImportRun, type Link, type Programme, type Settings, accountKey, day, isActive, stores } from "./model";
import { CONNECTORS, ConnectorError } from "./connectors";
import { NETWORKS, SettingsError, buildLink, canMove, currencyOf, parseWhen, pick, statusOf, toMinor, validHost } from "./networks";

// ── Accounts ───────────────────────────────────────────────────────────────

export const account = async (ctx: PluginContext, network: string) => (await ctx.kv.get<Record<string, string>>(accountKey(network))) ?? {};

export async function setAccount(ctx: PluginContext, network: string, values: Record<string, string>, actor: string) {
	const n = NETWORKS[network];
	if (!n) throw new Refusal("UNKNOWN_NETWORK");
	const clean = Object.fromEntries(n.account.map((p) => [p.key, (values[p.key] ?? "").trim().slice(0, 200)]));
	await ctx.kv.set(accountKey(network), clean);
	await invalidate(ctx);
	await audit(ctx, actor, "affiliates.account.set", `account:${network}`, null, { keys: Object.keys(clean).filter((k) => clean[k]) });
	return clean;
}

// ── Programmes ─────────────────────────────────────────────────────────────

const HOSTS = z
	.array(z.string())
	.max(30)
	.transform((hs) => [...new Set(hs.map((h) => h.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "")).filter(Boolean))]);

export const ProgrammeInput = z.object({
	name: z.string().trim().min(1).max(120),
	network: z.string().refine((n) => n in NETWORKS, "UNKNOWN_NETWORK"),
	hosts: HOSTS.optional(),
	params: z.record(z.string(), z.string().max(300)).optional(),
	autoLink: z.boolean().optional(),
	status: z.enum(["active", "paused"]).optional(),
	starts: z.string().date().nullable().optional(),
	ends: z.string().date().nullable().optional(),
	terms: z.string().max(2000).nullable().optional(),
	organisationId: z.string().max(60).nullable().optional(),
});
export type ProgrammeInput = z.infer<typeof ProgrammeInput>;

/** Check settings by building a sample link, so a missing id is refused at the form, not at the first click. */
async function check(ctx: PluginContext, p: Programme) {
	if (p.status !== "active") return;
	const hosts = p.hosts.length ? p.hosts : (NETWORKS[p.network]?.hosts ?? []);
	if (!hosts.length && p.network !== "tracked") throw new Refusal("HOSTS_REQUIRED");
	for (const h of hosts) if (!validHost(h)) throw new Refusal("HOST_INVALID");
	try {
		buildLink(p.network, { destination: new URL(`https://${hosts[0] ?? "example.com"}/`), click: "sample0000000000", account: await account(ctx, p.network), programme: p.params });
	} catch (err) {
		if (err instanceof SettingsError) throw new Refusal(`SETTING_MISSING:${err.message}`);
		throw err;
	}
}

export async function saveProgramme(ctx: PluginContext, programmeId: string | null, input: ProgrammeInput, actor: string) {
	const { programmes } = stores(ctx);
	const before = programmeId ? await programmes.get(programmeId) : null;
	if (programmeId && !before) throw new Refusal("NOT_FOUND");
	const now = new Date().toISOString();
	const n = NETWORKS[input.network]!;
	const params = Object.fromEntries(n.programme.map((p) => [p.key, (input.params?.[p.key] ?? before?.params[p.key] ?? "").trim()]));
	const next: Programme = {
		name: input.name,
		network: input.network,
		hosts: input.hosts ?? before?.hosts ?? [],
		params,
		autoLink: input.autoLink ?? before?.autoLink ?? true,
		status: input.status ?? before?.status ?? "active",
		starts: input.starts !== undefined ? input.starts : (before?.starts ?? null),
		ends: input.ends !== undefined ? input.ends : (before?.ends ?? null),
		terms: input.terms !== undefined ? input.terms : (before?.terms ?? null),
		organisationId: input.organisationId !== undefined ? input.organisationId : (before?.organisationId ?? null),
		createdAt: before?.createdAt ?? now,
		updatedAt: now,
	};
	await check(ctx, next);
	const pid = programmeId ?? id("prg");
	await programmes.put(pid, next);
	await invalidate(ctx);
	await audit(ctx, actor, programmeId ? "affiliates.programme.update" : "affiliates.programme.create", pid, ...(before ? Object.values(diff(before as never, next as never)) : [null, next]));
	await emit(ctx, "affiliates.programme.saved", { id: pid, name: next.name, network: next.network, status: next.status });
	return pid;
}

export async function allProgrammes(ctx: PluginContext) {
	return (await stores(ctx).programmes.query({ orderBy: { name: "asc" }, limit: 100 })).items;
}

// ── Managed links ──────────────────────────────────────────────────────────

const SLUG = /^[a-z0-9][a-z0-9-]{1,60}$/;
export const LinkInput = z.object({
	destination: z.string().url().max(2048),
	name: z.string().trim().max(200).optional(),
	slug: z.string().trim().toLowerCase().max(61).optional(),
	programmeId: z.string().max(60).optional(),
});

const linkId = (slug: string) => `lnk_${slug}`;

export async function createLink(ctx: PluginContext, input: z.infer<typeof LinkInput>, actor: string) {
	let dest: URL;
	try {
		dest = new URL(input.destination);
	} catch {
		throw new Refusal("DESTINATION_INVALID");
	}
	if (dest.protocol !== "https:" && dest.protocol !== "http:") throw new Refusal("DESTINATION_INVALID");
	const progs = await allProgrammes(ctx);
	let programme = input.programmeId ? progs.find((p) => p.id === input.programmeId) : undefined;
	if (!programme) {
		const host = dest.hostname.toLowerCase().replace(/^www\./, "");
		const match = programmeForHost(publicProgrammes(progs, true), host);
		programme = match ? progs.find((p) => p.id === match.id) : undefined;
	}
	if (!programme) throw new Refusal("NO_PROGRAMME");
	// The destination must be on the programme's hosts, unless it's a network-built tracked link.
	if (programme.data.network !== "tracked") {
		const hosts = programme.data.hosts.length ? programme.data.hosts : (NETWORKS[programme.data.network]?.hosts ?? []);
		const host = dest.hostname.toLowerCase().replace(/^www\./, "");
		if (!hosts.some((h) => host === h || host.endsWith(`.${h}`))) throw new Refusal("DESTINATION_NOT_MERCHANT");
	}
	const slug = input.slug || `${(input.name || dest.hostname.replace(/^www\./, "")).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "link"}-${crypto.randomUUID().slice(0, 4)}`;
	if (!SLUG.test(slug) || slug === "u") throw new Refusal("SLUG_INVALID");
	const link: Link = { slug, programmeId: programme.id, name: input.name || null, destination: dest.toString(), retiredAt: null, createdAt: new Date().toISOString(), health: null };
	const res = await ctx.kv.compareAndSet(`slug:${slug}`, null, programme.id);
	if (!res.applied) throw new Refusal("SLUG_TAKEN");
	await stores(ctx).links.put(linkId(slug), link);
	await invalidate(ctx);
	await audit(ctx, actor, "affiliates.link.create", linkId(slug), null, link);
	await emit(ctx, "affiliates.link.created", { slug, programmeId: programme.id, destination: link.destination });
	return { id: linkId(slug), slug, link };
}

/** Retired links still redirect, untracked, so nothing on the page breaks. */
export async function retireLink(ctx: PluginContext, slug: string, actor: string) {
	const res = await stores(ctx).links.updateIf(linkId(slug), { where: { retiredAt: null }, set: { retiredAt: new Date().toISOString() } });
	if (!res.applied) throw new Refusal("NOT_FOUND");
	await invalidate(ctx);
	await audit(ctx, actor, "affiliates.link.retire", linkId(slug));
	await emit(ctx, "affiliates.link.retired", { slug });
}

// ── Public config (one cached KV document) ─────────────────────────────────

function publicProgrammes(progs: Array<{ id: string; data: Programme }>, includeInactive = false) {
	const today = day();
	return progs
		.filter((p) => includeInactive || isActive(p.data, today))
		.map((p) => ({ id: p.id, name: p.data.name, network: p.data.network, hosts: p.data.hosts.length ? p.data.hosts : (NETWORKS[p.data.network]?.hosts ?? []), autoLink: p.data.autoLink, active: isActive(p.data, today) }));
}

async function invalidate(ctx: PluginContext) {
	await ctx.kv.delete("config");
}

export async function publicConfig(ctx: PluginContext, s: Settings): Promise<PublicConfig> {
	const cached = await ctx.kv.get<PublicConfig & { day: string }>("config");
	// Rebuilt daily too, so programme start and end dates take effect.
	if (cached && cached.day === day()) return cached;
	const [progs, links] = await Promise.all([allProgrammes(ctx), stores(ctx).links.query({ where: { retiredAt: null }, orderBy: { createdAt: "desc" }, limit: 100 })]);
	const config = { programmes: publicProgrammes(progs, true), links: links.items.map((l) => ({ slug: l.data.slug, programmeId: l.data.programmeId, destination: l.data.destination })), prefix: s.prefix, disclosure: s.disclosure, day: day() };
	await ctx.kv.set("config", config);
	return config;
}

// ── Clicks and the redirect ────────────────────────────────────────────────

/** 80 random bits as 16 lowercase base-32 characters: fits every network's sub-id field. */
export function clickId(): string {
	const bytes = crypto.getRandomValues(new Uint8Array(10));
	const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
	let bits = 0;
	let value = 0;
	let out = "";
	for (const b of bytes) {
		value = (value << 8) | b;
		bits += 8;
		while (bits >= 5) {
			out += alphabet[(value >>> (bits - 5)) & 31];
			bits -= 5;
		}
	}
	return out;
}

export interface Visitor {
	human: boolean;
	page: string | null;
	country: string | null;
	device: Click["device"];
}

/**
 * Where /go/<slug> or /go/u?to= sends the visitor, and the click recorded.
 * A link never breaks: a retired link or a paused programme goes to the
 * merchant untracked. An unknown slug, or a /go/u destination no active
 * programme covers, is NOT_FOUND, never a redirect.
 */
export async function resolveClick(ctx: PluginContext, s: Settings, input: { slug?: string; to?: string }, visitor: Visitor): Promise<{ url: string; tracked: boolean }> {
	const config = await publicConfig(ctx, s);
	let programmeId: string | null = null;
	let linkRef: string | null = null;
	let destination: string;
	if (input.slug) {
		const link = await stores(ctx).links.get(linkId(input.slug));
		if (!link) throw new Refusal("NOT_FOUND");
		destination = link.destination;
		if (!link.retiredAt) {
			programmeId = link.programmeId;
			linkRef = linkId(input.slug);
		}
	} else {
		const to = input.to ?? "";
		const host = hostOf(to);
		if (!host || !/^https?:\/\//i.test(to)) throw new Refusal("NOT_FOUND");
		const p = programmeForHost(config.programmes, host, true);
		if (!p) throw new Refusal("NOT_FOUND");
		destination = to;
		programmeId = p.id;
	}
	const programme = programmeId ? config.programmes.find((p) => p.id === programmeId && p.active) : undefined;
	if (!programme) return { url: destination, tracked: false };
	const full = await stores(ctx).programmes.get(programme.id);
	if (!full) return { url: destination, tracked: false };
	const click = clickId();
	let url: string;
	try {
		url = buildLink(full.network, { destination: new URL(destination), click, account: await account(ctx, full.network), programme: full.params }).toString();
	} catch {
		return { url: destination, tracked: false };
	}
	if (visitor.human) {
		try {
			await stores(ctx).clicks.put(click, { programmeId: programme.id, linkId: linkRef, page: visitor.page, device: visitor.device, country: visitor.country, day: day(), at: new Date().toISOString() });
			await bumpDay(ctx, programme.id, visitor.page);
		} catch {
			// Recording must never cost the visitor their redirect.
		}
	}
	return { url, tracked: true };
}

interface DayAgg {
	clicks: number;
	byProgramme: Record<string, number>;
	byPage: Record<string, number>;
}

async function bumpDay(ctx: PluginContext, programmeId: string, page: string | null) {
	const key = `day:${day()}`;
	for (let attempt = 0; attempt < 3; attempt++) {
		const cur = await ctx.kv.getVersioned<DayAgg>(key);
		const v: DayAgg = cur?.value ?? { clicks: 0, byProgramme: {}, byPage: {} };
		v.clicks++;
		v.byProgramme[programmeId] = (v.byProgramme[programmeId] ?? 0) + 1;
		if (page && (page in v.byPage || Object.keys(v.byPage).length < 300)) v.byPage[page] = (v.byPage[page] ?? 0) + 1;
		if ((await ctx.kv.compareAndSet(key, cur?.revision ?? null, v)).applied) return;
	}
}

// ── Conversions ────────────────────────────────────────────────────────────

interface MonthAgg {
	/** programmeId (or "_") → currency → totals in minor units. */
	byProgramme: Record<string, Record<string, { count: number; commission: number; approved: number }>>;
	byPage: Record<string, Record<string, { count: number; commission: number }>>;
}

async function bumpMonth(ctx: PluginContext, before: Conversion | null, after: Conversion) {
	const apply = (agg: MonthAgg, c: Conversion, sign: 1 | -1) => {
		const counts = c.status !== "declined";
		const pk = c.programmeId ?? "_";
		const p = ((agg.byProgramme[pk] ??= {})[c.currency] ??= { count: 0, commission: 0, approved: 0 });
		if (counts) {
			p.count += sign;
			p.commission += sign * c.commission;
			if (c.status === "approved" || c.status === "paid") p.approved += sign * c.commission;
		}
		if (c.page && counts) {
			const g = ((agg.byPage[c.page] ??= {})[c.currency] ??= { count: 0, commission: 0 });
			g.count += sign;
			g.commission += sign * c.commission;
		}
	};
	const months = new Set([before?.occurredAt.slice(0, 7), after.occurredAt.slice(0, 7)].filter(Boolean) as string[]);
	for (const m of months) {
		for (let attempt = 0; attempt < 3; attempt++) {
			const cur = await ctx.kv.getVersioned<MonthAgg>(`month:${m}`);
			const agg: MonthAgg = cur?.value ?? { byProgramme: {}, byPage: {} };
			if (before && before.occurredAt.slice(0, 7) === m) apply(agg, before, -1);
			if (after.occurredAt.slice(0, 7) === m) apply(agg, after, 1);
			if ((await ctx.kv.compareAndSet(`month:${m}`, cur?.revision ?? null, agg)).applied) break;
		}
	}
}

export interface Row {
	id: string | null;
	click: string | null;
	status: string | null;
	amount: string | null;
	commission: string | null;
	currency: string | null;
	occurredAt: string | null;
}

export const rowFrom = (network: string, raw: Record<string, string>): Row => {
	const m = NETWORKS[network]!.report;
	return { id: pick(raw, m.id), click: pick(raw, m.click), status: pick(raw, m.status), amount: pick(raw, m.amount), commission: pick(raw, m.commission), currency: pick(raw, m.currency), occurredAt: pick(raw, m.occurredAt) };
};

export type Outcome = "added" | "updated" | "unchanged" | "refused";

/**
 * Store one reported transaction, once per (network, external id). Matched
 * to its click (and so its programme and page) when the click id came back.
 * Statuses only move forward; amounts may be negative (reversals).
 */
export async function upsertConversion(ctx: PluginContext, s: Settings, network: string, row: Row, importId: string | null): Promise<{ outcome: Outcome; matched: boolean; problem?: string }> {
	if (!row.id) return { outcome: "refused", matched: false, problem: "no transaction id" };
	const commission = toMinor(row.commission);
	if (commission === null) return { outcome: "refused", matched: false, problem: `${row.id}: no commission` };
	const { conversions, clicks } = stores(ctx);
	const cid = `cnv_${network}_${(await sha256(`${network}|${row.id}`)).slice(0, 24)}`;
	const before = await conversions.get(cid);
	const clickRef = (row.click ?? "").trim().toLowerCase();
	const click = /^[a-z2-7]{16}$/.test(clickRef) ? await clicks.get(clickRef) : null;
	const status = statusOf(network, row.status);
	const matchedNow = { programmeId: click?.programmeId ?? before?.programmeId ?? null, clickId: click ? clickRef : (before?.clickId ?? null), page: click?.page ?? before?.page ?? null };
	// A row older than what we hold (its status can't follow ours) changes nothing but a newly matched click.
	const stale = before !== null && before.status !== status && !canMove(before.status, status);
	const next: Conversion = stale
		? { ...before, ...matchedNow }
		: {
				network,
				externalId: row.id.slice(0, 200),
				...matchedNow,
				status,
				amount: toMinor(row.amount) ?? before?.amount ?? 0,
				commission,
				currency: currencyOf(row.currency) ?? before?.currency ?? s.currency,
				occurredAt: parseWhen(row.occurredAt, s.dateOrder === "dmy" ? "dmy" : "mdy") ?? before?.occurredAt ?? new Date().toISOString(),
				importId: importId ?? before?.importId ?? null,
				updatedAt: new Date().toISOString(),
			};
	const same = (a: Conversion, b: Conversion) => a.status === b.status && a.commission === b.commission && a.amount === b.amount && a.currency === b.currency && a.programmeId === b.programmeId && a.clickId === b.clickId && a.page === b.page;
	if (before && same(before, next)) return { outcome: "unchanged", matched: Boolean(next.programmeId) };
	if (stale) next.updatedAt = new Date().toISOString();
	await conversions.put(cid, next);
	await bumpMonth(ctx, before, next);
	await emit(ctx, before ? "affiliates.conversion.updated" : "affiliates.conversion.created", { id: cid, network, externalId: next.externalId, programmeId: next.programmeId, page: next.page, status: next.status, commission: next.commission, currency: next.currency });
	return { outcome: before ? "updated" : "added", matched: Boolean(next.programmeId) };
}

// ── Imports (CSV and reporting APIs), a few rows per run ───────────────────

interface Queue {
	network: string;
	rows: Row[];
	run: ImportRun;
	runId: string;
}

const COST = 14;
/** Rows one CSV import takes: the whole queue lives in one KV value. */
export const MAX_IMPORT_ROWS = 5000;

async function enqueueRows(ctx: PluginContext, network: string, rows: Row[], source: ImportRun["source"], file: string | null, actor: string, problems: string[] = []) {
	const runId = id("imp");
	const run: ImportRun = { network, source, by: actor, file, added: 0, updated: 0, unchanged: 0, unmatched: 0, problems: problems.slice(0, 50), at: new Date().toISOString() };
	await ctx.kv.set("import:queue", { network, rows, run, runId } satisfies Queue);
	await audit(ctx, actor, "affiliates.import", runId, null, { network, source, rows: rows.length, file });
	return { runId, rows: rows.length };
}

export async function enqueueImport(ctx: PluginContext, network: string, csv: string, file: string | null, actor: string) {
	if (!NETWORKS[network]) throw new Refusal("UNKNOWN_NETWORK");
	if (await ctx.kv.get("import:queue")) throw new Refusal("IMPORT_RUNNING");
	const all = parseCsv(csv);
	if (!all.length) throw new Refusal("EMPTY");
	const rows = all.slice(0, MAX_IMPORT_ROWS);
	const problems = all.length > rows.length ? [`Only the first ${MAX_IMPORT_ROWS} of ${all.length} rows were read; import the rest separately.`] : [];
	return enqueueRows(ctx, network, rows.map((r) => rowFrom(network, r)), "csv", file, actor, problems);
}

export async function workImport(ctx: PluginContext, s: Settings) {
	const q = await ctx.kv.get<Queue>("import:queue");
	if (!q) return null;
	const budget = budgetOf(ctx);
	while (q.rows.length && budget.fits(COST + 4)) {
		const row = q.rows.shift()!;
		const r = await upsertConversion(ctx, s, q.network, row, q.runId);
		if (r.outcome === "refused") {
			if (q.run.problems.length < 50) q.run.problems.push(r.problem ?? "unreadable row");
			continue;
		}
		q.run[r.outcome]++;
		if (!r.matched) q.run.unmatched++;
	}
	if (q.rows.length) {
		await ctx.kv.set("import:queue", q);
		return { left: q.rows.length, run: q.run };
	}
	await stores(ctx).imports.put(q.runId, q.run);
	await ctx.kv.delete("import:queue");
	await emit(ctx, "affiliates.import.finished", { id: q.runId, ...q.run });
	return { left: 0, run: q.run };
}

// ── Reporting-API sync ─────────────────────────────────────────────────────

export interface SyncState {
	at: string;
	rows: number;
	error: string | null;
}

/** Networks with a connector, a secret and at least one programme: synced once a day, one per run. */
export async function scheduleSync(ctx: PluginContext, s: Settings & Record<string, unknown>, only?: string) {
	const progs = await allProgrammes(ctx);
	const networks = Object.keys(CONNECTORS).filter((n) => (!only || n === only) && s[CONNECTORS[n]!.secret] && progs.some((p) => p.data.network === n));
	if (networks.length) await ctx.kv.set("sync:due", networks);
	return networks;
}

/** Fetch one due network's last `syncDays` and queue the rows for import. Waits while an import is running. */
export async function runSync(ctx: PluginContext, s: Settings & Record<string, unknown>) {
	const due = (await ctx.kv.get<string[]>("sync:due")) ?? [];
	if (!due.length || (await ctx.kv.get("import:queue"))) return null;
	const network = due[0]!;
	const c = CONNECTORS[network]!;
	if (!budgetOf(ctx).fits(c.maxRequests + 8)) return null;
	await ctx.kv.set("sync:due", due.slice(1));
	// Whole minutes, so a retried sync asks for the same window.
	const to = new Date(Math.floor(Date.now() / 60_000) * 60_000);
	const from = new Date(to.getTime() - Number(s.syncDays || 30) * 86_400_000);
	let state: SyncState;
	try {
		const { rows, problems } = await c.fetch(ctx, await account(ctx, network), String(s[c.secret]), from, to);
		if (rows.length || problems.length) await enqueueRows(ctx, network, rows, "api", null, "sync", problems);
		state = { at: new Date().toISOString(), rows: rows.length, error: null };
	} catch (err) {
		state = { at: new Date().toISOString(), rows: 0, error: err instanceof ConnectorError ? err.message : "The request failed." };
		if (!(err instanceof ConnectorError)) ctx.log.warn("affiliates sync failed", { network });
	}
	await ctx.kv.set(`sync:last:${network}`, state);
	return { network, ...state };
}

// ── Where merchant links appear ────────────────────────────────────────────

/** Per entry, the programmes its links reach: one KV write per save. */
export async function noteEntry(ctx: PluginContext, s: Settings, ref: string, hrefs: Iterable<string>) {
	const config = await publicConfig(ctx, s);
	const m = matcher({ ...config, programmes: config.programmes.map((p) => ({ ...p, active: true, autoLink: true })) });
	const found: Array<{ programme: string; url: string }> = [];
	for (const h of hrefs) {
		const d = m.decorate(h);
		if (d.isAffiliate && found.length < 50) found.push({ programme: d.programme!, url: h });
	}
	const key = `refs:${ref}`;
	if (found.length) await ctx.kv.set(key, found);
	else await ctx.kv.delete(key);
}

export async function pagesLinking(ctx: PluginContext, host?: string) {
	const rows = await ctx.kv.list("refs:");
	const want = (host ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
	const out: Array<{ entry: string; programme: string; url: string }> = [];
	for (const r of rows) {
		for (const f of (r.value as Array<{ programme: string; url: string }>) ?? []) {
			const h = hostOf(f.url);
			if (!want || (h && (h === want || h.endsWith(`.${want}`)))) out.push({ entry: r.key.slice(5), ...f });
		}
	}
	return out;
}

// ── Reports ────────────────────────────────────────────────────────────────

export async function report(ctx: PluginContext, days: number) {
	const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
	const [dayRows, monthRows, progs] = await Promise.all([ctx.kv.list("day:"), ctx.kv.list("month:"), allProgrammes(ctx)]);
	const names = new Map(progs.map((p) => [p.id, p.data.name]));
	const clicks = { total: 0, byProgramme: {} as Record<string, number>, byPage: {} as Record<string, number>, series: [] as Array<[string, number]> };
	for (const r of dayRows) {
		const d = r.key.slice(4);
		if (d < since) continue;
		const v = r.value as DayAgg;
		clicks.total += v.clicks;
		clicks.series.push([d, v.clicks]);
		for (const [k, n] of Object.entries(v.byProgramme)) clicks.byProgramme[k] = (clicks.byProgramme[k] ?? 0) + n;
		for (const [k, n] of Object.entries(v.byPage)) clicks.byPage[k] = (clicks.byPage[k] ?? 0) + n;
	}
	clicks.series.sort((a, b) => a[0].localeCompare(b[0]));
	const earn: Record<string, Record<string, { count: number; commission: number; approved: number }>> = {};
	const pageEarn: Record<string, Record<string, { count: number; commission: number }>> = {};
	for (const r of monthRows) {
		if (`${r.key.slice(6)}-31` < since) continue;
		const v = r.value as MonthAgg;
		for (const [pid, byCur] of Object.entries(v.byProgramme))
			for (const [cur, t] of Object.entries(byCur)) {
				const e = ((earn[pid] ??= {})[cur] ??= { count: 0, commission: 0, approved: 0 });
				e.count += t.count;
				e.commission += t.commission;
				e.approved += t.approved;
			}
		for (const [page, byCur] of Object.entries(v.byPage))
			for (const [cur, t] of Object.entries(byCur)) {
				const e = ((pageEarn[page] ??= {})[cur] ??= { count: 0, commission: 0 });
				e.count += t.count;
				e.commission += t.commission;
			}
	}
	const programmes = [...new Set([...Object.keys(clicks.byProgramme), ...Object.keys(earn)])].map((pid) => ({ id: pid, name: names.get(pid) ?? (pid === "_" ? "Unmatched" : pid), clicks: clicks.byProgramme[pid] ?? 0, earnings: earn[pid] ?? {} }));
	const pages = [...new Set([...Object.keys(clicks.byPage), ...Object.keys(pageEarn)])].map((page) => ({ page, clicks: clicks.byPage[page] ?? 0, earnings: pageEarn[page] ?? {} }));
	programmes.sort((a, b) => b.clicks - a.clicks);
	pages.sort((a, b) => b.clicks - a.clicks);
	return { days, clicks: clicks.total, series: clicks.series, programmes, pages: pages.slice(0, 50) };
}

/**
 * Retention: clicks and daily totals older than `clickDays`, 100 clicks per two calls while the budget allows.
 * When more remain, `prune:more` asks the minute cron to carry on, so a busy site keeps up.
 */
export async function prune(ctx: PluginContext, s: Settings, withDays = true) {
	const before = new Date(Date.now() - s.clickDays * 86_400_000).toISOString().slice(0, 10);
	const budget = budgetOf(ctx);
	let removed = 0;
	let more = false;
	while (budget.fits(3)) {
		const old = await stores(ctx).clicks.query({ where: { day: { lt: before } }, limit: 100 });
		if (old.items.length) removed += await stores(ctx).clicks.deleteMany(old.items.map((c) => c.id));
		more = old.hasMore;
		if (!more) break;
	}
	if (withDays && budget.fits(2)) {
		const days = (await ctx.kv.list("day:")).filter((r) => r.key.slice(4) < before).slice(0, 10);
		for (const d of days) if (budget.fits(1)) await ctx.kv.delete(d.key);
	}
	if (more) await ctx.kv.set("prune:more", true);
	else if (!withDays) await ctx.kv.delete("prune:more");
	return removed;
}

/**
 * Link health: check a few managed links' destinations per run, a page of 50 at a time with the page's
 * cursor kept in KV, so every link is reached however many there are. A merchant that refuses HEAD is asked
 * with GET.
 */
export async function checkHealth(ctx: PluginContext, s: Pick<Settings, "healthDays">, max = 4) {
	const http = ctx.http;
	if (!http) return 0;
	const budget = budgetOf(ctx);
	if (!budget.fits(4)) return 0;
	const cursor = (await ctx.kv.get<string>("health:cursor")) ?? undefined;
	let page;
	try {
		page = await stores(ctx).links.query({ where: { retiredAt: null }, orderBy: { createdAt: "asc" }, limit: 50, cursor });
	} catch {
		// A cursor the store no longer accepts: start again from the oldest link.
		await ctx.kv.delete("health:cursor");
		return 0;
	}
	const every = s.healthDays * 86_400_000;
	const due = page.items.filter((l) => !l.data.health || Date.now() - Date.parse(l.data.health.at) > every);
	let checked = 0;
	for (const l of due) {
		if (checked >= max || !budget.fits(4)) break;
		let status: number | null = null;
		try {
			status = (await http.fetch(l.data.destination, { method: "HEAD", redirect: "follow" })).status;
			if (status === 405 || status === 501) status = (await http.fetch(l.data.destination, { method: "GET", redirect: "follow" })).status;
		} catch {
			status = null;
		}
		await stores(ctx).links.updateIf(l.id, { where: {}, set: { health: { status, at: new Date().toISOString() } } });
		checked++;
	}
	// Move on once this page is done; back to the start after the last.
	if (checked === due.length) {
		if (page.hasMore && page.cursor) await ctx.kv.set("health:cursor", page.cursor);
		else if (cursor) await ctx.kv.delete("health:cursor");
	}
	return checked;
}

export type { Click, Conversion, ImportRun, Link, Programme };
