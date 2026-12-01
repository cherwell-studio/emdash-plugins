import type { StorageCollection } from "emdash";
import type { PluginContext } from "emdash/plugin";

import { loadSettings } from "@cherwell/emdash-kit";
import type { Status } from "./networks";

export interface Programme {
	name: string;
	network: string;
	/** Merchant hosts without www. Empty means the network's own (Booking.com, Viator…). */
	hosts: string[];
	/** The network's programme settings (advertiser id, camref…). */
	params: Record<string, string>;
	/** Turn every link to its hosts into a tracked link, not only managed links. */
	autoLink: boolean;
	status: "active" | "paused";
	starts: string | null;
	ends: string | null;
	terms: string | null;
	/** Optional CRM organisation the merchant is. */
	organisationId: string | null;
	createdAt: string;
	updatedAt: string;
}

export interface Link {
	slug: string;
	programmeId: string;
	name: string | null;
	destination: string;
	retiredAt: string | null;
	createdAt: string;
	/** Link health: the last check's HTTP status and when. */
	health: { status: number | null; at: string } | null;
}

/** One click. No visitor identifier, address or cookie: only what the report needs. */
export interface Click {
	programmeId: string;
	linkId: string | null;
	/** Path on our own site the click came from. */
	page: string | null;
	device: "mobile" | "desktop" | "tablet" | null;
	country: string | null;
	day: string;
	at: string;
}

export interface Conversion {
	network: string;
	externalId: string;
	programmeId: string | null;
	clickId: string | null;
	page: string | null;
	status: Status;
	/** Minor units (pence). Negative for reversals. */
	amount: number;
	commission: number;
	currency: string;
	occurredAt: string;
	importId: string | null;
	updatedAt: string;
}

export interface ImportRun {
	network: string;
	source: "csv" | "postback" | "api";
	by: string;
	file: string | null;
	added: number;
	updated: number;
	unchanged: number;
	unmatched: number;
	problems: string[];
	at: string;
}

export function stores(ctx: PluginContext) {
	const s = ctx.storage as Record<string, StorageCollection<unknown>>;
	return {
		programmes: s.programmes as StorageCollection<Programme>,
		links: s.links as StorageCollection<Link>,
		clicks: s.clicks as StorageCollection<Click>,
		conversions: s.conversions as StorageCollection<Conversion>,
		imports: s.imports as StorageCollection<ImportRun>,
	};
}

export const SETTINGS = {
	prefix: "/go/",
	disclosure: "We earn a commission if you book through some links on this page, at no cost to you.",
	currency: "GBP",
	serverKey: "",
	postbackSecret: "",
	webhookSecret: "",
	clickDays: 400,
	auditDays: 365,
	callBudget: 28,
	healthChecks: true,
	syncDays: 30,
	awinApiToken: "",
	impactAuthToken: "",
	tiqetsApiToken: "",
};
export type Settings = typeof SETTINGS;
export const settings = (ctx: PluginContext) => loadSettings(ctx, SETTINGS);

export const EVENTS = ["affiliates.programme.saved", "affiliates.link.created", "affiliates.link.retired", "affiliates.conversion.created", "affiliates.conversion.updated", "affiliates.import.finished"];

/** Account settings per network live in KV: `account:<network>`. */
export const accountKey = (network: string) => `account:${network}`;

export const day = (d = new Date()) => d.toISOString().slice(0, 10);
export function daysAgo(n: number, from = new Date()): string {
	const d = new Date(from);
	d.setUTCDate(d.getUTCDate() - n);
	return day(d);
}

/** Active: status active and today (UTC) within its optional dates. */
export function isActive(p: Programme, today = day()): boolean {
	return p.status === "active" && (!p.starts || p.starts <= today) && (!p.ends || p.ends >= today);
}
