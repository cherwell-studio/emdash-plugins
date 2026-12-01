import type { StorageCollection } from "emdash";
import type { PluginContext } from "emdash/plugin";

import { loadSettings } from "@cherwell/emdash-kit";
import type { Status } from "./networks";
import type { Channel, Utm } from "./source";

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

/** Where a geo or split-test destination goes, and the programme that tracks it (null: sent untracked). */
export interface Target {
	url: string;
	programmeId: string | null;
}

/** One arm of a split test. */
export interface Variant extends Target {
	/** `a` to `d`. */
	key: string;
	/** Share of clicks, relative to the other arms (1–100). */
	weight: number;
}

export interface Split {
	/** Numbers each test on a link, so a later test's clicks never mix with an earlier one's. */
	id: number;
	startedAt: string;
	variants: Variant[];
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
	/** Labels for filtering and reports (`cottages`, `newsletter`). Optional; absent on older links and clicks. */
	tags?: string[];
	/** Per-country destinations (ISO 3166 alpha-2 → target); the default destination serves everyone else. Optional; absent on older links and clicks. */
	geo?: Record<string, Target> | null;
	/** A running split test. Optional; absent on older links and clicks. */
	split?: Split | null;
	/** The last split test ended, and the arm kept. */
	lastSplit?: (Split & { endedAt: string; kept: string | null }) | null;
	updatedAt?: string;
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
	/** Where on the page the link sat (`hero`, `inline`…). Absent on clicks recorded before 1.1. */
	placement?: string | null;
	/** How the visitor reached the page. Absent on clicks recorded before 1.1. */
	channel?: Channel | null;
	/** The referring site's host (never a path), for search, social, email and referral clicks. */
	referrer?: string | null;
	/** The page URL's (or link's) UTM tags, for campaign clicks. */
	utm?: Utm | null;
	/** Which of a geo or split link's destinations served: `geo:DE`, `split2:b` or `default`. Optional; absent on older links and clicks. */
	served?: string | null;
	/** The managed link's tags when clicked. Optional; absent on older links and clicks. */
	tags?: string[] | null;
}

/** What a conversion inherits from the click it was matched to, so earnings can be split the same ways. */
export interface Attribution {
	linkId?: string | null;
	placement?: string | null;
	channel?: Channel | null;
	utm?: Utm | null;
	served?: string | null;
	tags?: string[] | null;
}

export interface Conversion extends Attribution {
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
	/** Set once the conversion's current values are counted in the daily report totals (1.1 and later). */
	rolled?: number | null;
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
	/** How a date written with slashes reads: "mdy" (02/11/2026 is 11 February) or "dmy" (2 November). */
	dateOrder: "mdy",
	/** Days between checks of one managed link's destination. */
	healthDays: 7,
	/** Days to keep delivered and failed webhook records. */
	deliveryDays: 30,
	/** Extra traffic sources, one `host=channel` per line; they win over the built-in lists. */
	sourceHosts: "",
	/** Hosts never listed as opportunities, one per line (`name.*` for every country domain). */
	opportunityIgnore: "",
	/** The weekly summary and alerts, by email and webhook. Off by default. */
	weeklySummary: false,
	/** Who gets the weekly summary: email addresses, one per line or comma-separated (at most 5). */
	summaryTo: "",
	/** The day (UTC) the weekly summary goes: mon … sun. */
	summaryDay: "mon",
	/** Alert when a programme has had clicks but no conversions for this many days. */
	quietDays: 30,
	/** Alert when a week's clicks fall by at least this percentage on the week before. */
	dropPercent: 50,
	/** One currency to convert report totals into, at the rates below. Empty: original currencies only. */
	reportCurrency: "",
	/** Manual rates into the reporting currency: `CODE=rate` lines or a JSON object. Never looked up. */
	exchangeRates: "",
	/** The date the rates are from, shown with every converted total. */
	ratesDate: "",
};
export type Settings = typeof SETTINGS;

const clamp = (n: number, min: number, max: number, fallback: number) => (Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback);

/** Settings with defaults, held to the ranges the manifest declares (a value stored through the API isn't checked). */
export async function settings(ctx: PluginContext): Promise<Settings> {
	const s = await loadSettings(ctx, SETTINGS);
	const prefix = String(s.prefix).trim();
	const currency = String(s.currency).trim().toUpperCase();
	return {
		...s,
		prefix: /^\/?[A-Za-z0-9._~-]+(\/[A-Za-z0-9._~-]+)*\/?$/.test(prefix) ? `/${prefix.replace(/^\/|\/$/g, "")}/` : SETTINGS.prefix,
		currency: /^[A-Z]{3}$/.test(currency) ? currency : SETTINGS.currency,
		clickDays: clamp(s.clickDays, 30, 800, SETTINGS.clickDays),
		auditDays: clamp(s.auditDays, 30, 3650, SETTINGS.auditDays),
		syncDays: clamp(s.syncDays, 1, 90, SETTINGS.syncDays),
		healthDays: clamp(s.healthDays, 1, 90, SETTINGS.healthDays),
		deliveryDays: clamp(s.deliveryDays, 1, 365, SETTINGS.deliveryDays),
		dateOrder: s.dateOrder === "dmy" ? "dmy" : "mdy",
		summaryDay: WEEKDAYS.includes(String(s.summaryDay)) ? String(s.summaryDay) : SETTINGS.summaryDay,
		quietDays: clamp(s.quietDays, 7, 180, SETTINGS.quietDays),
		dropPercent: clamp(s.dropPercent, 10, 95, SETTINGS.dropPercent),
		reportCurrency: /^[A-Z]{3}$/.test(String(s.reportCurrency).trim().toUpperCase()) ? String(s.reportCurrency).trim().toUpperCase() : "",
		ratesDate: /^\d{4}-\d{2}-\d{2}$/.test(String(s.ratesDate).trim()) ? String(s.ratesDate).trim() : "",
	};
}

/** `summaryDay` values, Monday first; index + 1 is the ISO weekday. */
export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

export const ALERT_EVENTS = ["affiliates.alert.link_failing", "affiliates.alert.programme_ending", "affiliates.alert.no_conversions", "affiliates.alert.clicks_dropped"] as const;

export const EVENTS = [
	"affiliates.programme.saved",
	"affiliates.link.created",
	"affiliates.link.updated",
	"affiliates.link.retired",
	"affiliates.split.ended",
	"affiliates.conversion.created",
	"affiliates.conversion.updated",
	"affiliates.import.finished",
	"affiliates.summary.weekly",
	...ALERT_EVENTS,
];

/** Account settings per network live in KV: `account:<network>`. */
export const accountKey = (network: string) => `account:${network}`;

export const day = (d = new Date()) => d.toISOString().slice(0, 10);

/** Active: status active and today (UTC) within its optional dates. */
export function isActive(p: Programme, today = day()): boolean {
	return p.status === "active" && (!p.starts || p.starts <= today) && (!p.ends || p.ends >= today);
}
