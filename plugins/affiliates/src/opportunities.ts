/**
 * Opportunities: merchants the site already links to that earn nothing. Built from each entry's outbound
 * links (`out:<collection>:<id>`, noted on save and by the content scan), less the hosts an active programme
 * tracks, the hosts no programme could cover (search engines, social networks, public bodies…) and the
 * `opportunityIgnore` setting. Ranked by links, then pages: the "which programmes should I join next" list.
 */
import type { PluginContext } from "emdash/plugin";

import { Refusal, budgetOf } from "@cherwell/emdash-kit";
import { type Outbound, noteLinks, publicConfig } from "./core";
import { type PublicConfig, type PublicProgramme, hostOf, hrefsIn, programmeForHost } from "./match";
import { type Programme, type Settings, day } from "./model";
import { channelOfHost, matchLength } from "./source";

/** Hosts that never run affiliate programmes, or whose links are already tracked by hand. */
const NOT_MERCHANTS =
	"wikipedia.org wikimedia.org wikidata.org openstreetmap.org archive.org w3.org schema.org github.com gov gov.uk nhs.uk police.uk ac.uk edu europa.eu bbc.co.uk bbc.com maps.apple.com goo.gl what3words.com " +
	// Network tracking hosts: a link through one is already earning.
	"awin1.com anrdoezrs.net dpbolvw.net jdoqocy.com kqzyfj.com tkqlhce.com prf.hn sjv.io pntra.com pntrs.com pntrac.com linksynergy.com shareasale.com amzn.to tidd.ly skimresources.com viglink.com";

const BUILT_IN = NOT_MERCHANTS.split(" ");

/** The `opportunityIgnore` setting: one host per line (or comma-separated); `name.*` for every country domain. */
export function ignoreRules(text: string): string[] {
	return String(text ?? "")
		.split(/[\n,]/)
		.map((l) => l.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, ""))
		.filter((h) => /^[a-z0-9.*-]+$/.test(h) && h.includes("."));
}

/** True for a host to leave out: our own, a search, social or webmail host, a public body, or the setting's. */
export function ignored(host: string, rules: string[] = [], own: string[] = []): boolean {
	if (own.includes(host)) return true;
	if (channelOfHost(host) !== "referral") return true;
	return [...BUILT_IN, ...rules].some((r) => matchLength(host, r) >= 0);
}

const TWO_PART = /^(co|com|org|net|ac|gov|ltd|plc|me|edu)$/;

/** The site a host belongs to: `secure.booking.com` → `booking.com`, `shop.example.co.uk` → `example.co.uk`. */
export function siteOf(host: string): string {
	const parts = host.split(".");
	if (parts.length <= 2) return host;
	const n = parts[parts.length - 1]!.length === 2 && TWO_PART.test(parts[parts.length - 2]!) ? 3 : 2;
	return parts.slice(-n).join(".");
}

export interface Opportunity {
	/** The merchant's site (`booking.com`). */
	site: string;
	/** The hosts linked to, most links first (at most 5). */
	hosts: string[];
	links: number;
	pages: number;
	/** A few entries (`collection:id`) and the link each has. */
	examples: Array<{ entry: string; url: string }>;
	/**
	 * A programme you already have for the host that isn't tracking these links: `paused`, `ended`,
	 * `scheduled` (starts later) or `managed` (active, but tracks managed links only).
	 */
	programme: { id: string; name: string; status: "paused" | "ended" | "scheduled" | "managed" } | null;
}

export interface ScanState {
	collections: string[];
	index: number;
	cursor: string | null;
	entries: number;
	startedAt: string;
	finishedAt: string | null;
	by: string;
}

function programmeStatus(p: Programme, today: string): "paused" | "ended" | "scheduled" {
	if (p.status !== "active") return "paused";
	return p.ends && p.ends < today ? "ended" : "scheduled";
}

/** Merchants linked to and not earning, most links first. Three host calls with the config cached. */
export async function opportunities(ctx: PluginContext, s: Settings, progs: Array<{ id: string; data: Programme }>, limit = 100) {
	const [config, rows, scan] = await Promise.all([publicConfig(ctx, s), ctx.kv.list("out:"), ctx.kv.get<ScanState>("scan:state")]);
	const list = rank(rows.map((r) => ({ entry: r.key.slice(4), urls: (r.value as Outbound | null)?.urls ?? [] })), config, progs, ignoreRules(s.opportunityIgnore), [new URL(ctx.site.url).hostname.replace(/^www\./, "")]);
	return { opportunities: list.slice(0, Math.max(1, Math.min(500, limit))), total: list.length, entries: rows.length, scan: scan ?? null };
}

/** Pure: entries' outbound links into ranked opportunities. */
export function rank(entries: Array<{ entry: string; urls: string[] }>, config: PublicConfig, progs: Array<{ id: string; data: Programme }>, rules: string[] = [], own: string[] = []): Opportunity[] {
	const today = day();
	const active = config.programmes.filter((p) => p.active);
	const any: PublicProgramme[] = config.programmes.map((p) => ({ ...p, active: true }));
	const byId = new Map(progs.map((p) => [p.id, p.data]));
	const sites = new Map<string, { hosts: Map<string, number>; links: number; pages: Set<string>; examples: Array<{ entry: string; url: string }>; programme: Opportunity["programme"] }>();
	for (const { entry, urls } of entries) {
		for (const url of urls) {
			const host = hostOf(url);
			if (!host || ignored(host, rules, own)) continue;
			// Tracked already: an active programme that marks every link to this host.
			const tracker = programmeForHost(active, host);
			if (tracker?.autoLink) continue;
			const site = siteOf(host);
			const o = sites.get(site) ?? { hosts: new Map<string, number>(), links: 0, pages: new Set<string>(), examples: [] as Array<{ entry: string; url: string }>, programme: null };
			sites.set(site, o);
			o.hosts.set(host, (o.hosts.get(host) ?? 0) + 1);
			o.links++;
			if (!o.pages.has(entry) && o.examples.length < 3) o.examples.push({ entry, url });
			o.pages.add(entry);
			if (!o.programme) {
				const known = tracker ?? programmeForHost(any, host);
				const full = known ? byId.get(known.id) : undefined;
				if (known && full) o.programme = { id: known.id, name: known.name, status: tracker ? "managed" : programmeStatus(full, today) };
			}
		}
	}
	return [...sites]
		.map(([site, o]) => ({ site, hosts: [...o.hosts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5).map(([h]) => h), links: o.links, pages: o.pages.size, examples: o.examples, programme: o.programme }))
		.sort((a, b) => b.links - a.links || b.pages - a.pages || a.site.localeCompare(b.site));
}

// ── The content scan: entries saved before the plugin (or before this version) ──────

/** Start a scan of every collection's published entries. Needs `schema:read`. */
export async function startScan(ctx: PluginContext, by: string): Promise<ScanState> {
	if (!ctx.schema) throw new Refusal("SCAN_UNAVAILABLE");
	const cols = (await ctx.schema.listCollections()).map((c) => c.slug).slice(0, 64);
	const state: ScanState = { collections: cols, index: 0, cursor: null, entries: 0, startedAt: new Date().toISOString(), finishedAt: cols.length ? null : new Date().toISOString(), by };
	await ctx.kv.set("scan:state", state);
	return state;
}

/** Migration 2: scan existing content once after upgrading, when the host grants `schema:read`. */
export async function scanOnUpgrade(ctx: PluginContext): Promise<boolean> {
	try {
		if (ctx.schema && !(await ctx.kv.get("scan:state"))) await startScan(ctx, "upgrade");
	} catch {
		/* the screen's Scan button starts it later */
	}
	return true;
}

/**
 * A page of the running scan, sized to the budget left: one call for the page and up to two per entry. A
 * collection the plugin can't list is skipped.
 */
export async function workScan(ctx: PluginContext, s: Settings) {
	const budget = budgetOf(ctx);
	if (!budget.fits(8)) return null;
	const state = await ctx.kv.get<ScanState>("scan:state");
	if (!state || state.finishedAt) return null;
	const content = ctx.content;
	if (!content) return null;
	const config = await publicConfig(ctx, s);
	while (state.index < state.collections.length && budget.fits(6)) {
		const collection = state.collections[state.index]!;
		const limit = Math.max(1, Math.min(50, Math.floor((budget.remaining() - 4) / 2)));
		let page: Awaited<ReturnType<typeof content.list>>;
		try {
			page = await content.list(collection, { where: { status: "published" }, limit, ...(state.cursor ? { cursor: state.cursor } : {}) });
		} catch {
			page = { items: [], hasMore: false, cursor: undefined };
		}
		for (const item of page.items) {
			await noteLinks(ctx, config, `${collection}:${item.id}`, hrefsIn((item as { data?: unknown }).data ?? item), false);
			state.entries++;
		}
		if (page.hasMore && page.cursor) state.cursor = page.cursor;
		else {
			state.index++;
			state.cursor = null;
		}
	}
	if (state.index >= state.collections.length) state.finishedAt = new Date().toISOString();
	await ctx.kv.set("scan:state", state);
	return state;
}
