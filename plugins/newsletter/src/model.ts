import type { StorageCollection } from "emdash";
import type { PluginContext } from "emdash/plugin";

import { list, loadSettings, sha256 } from "@cherwell/emdash-kit";

export type SubscriberStatus = "pending" | "confirmed" | "unsubscribed" | "paused";

export interface Consent {
	/** The exact words shown next to the form. */
	wording: string;
	at: string;
	/** Page or form the signup came from. */
	source: string | null;
	/** First three octets of the IPv4 address (or first four groups of IPv6): evidence without the full address. */
	network: string | null;
	method: "double-opt-in" | "imported" | "admin";
}

export interface Subscriber {
	email: string;
	name: string | null;
	status: SubscriberStatus;
	topics: string[];
	/** "all" every campaign; "digest" digests only. */
	frequency: "all" | "digest";
	pausedUntil: string | null;
	consent: Consent | null;
	/** SHA-256 of the current confirmation token; null once confirmed. */
	confirmHash: string | null;
	confirmSentAt: string | null;
	softBounces: number;
	createdAt: string;
	confirmedAt: string | null;
	unsubscribedAt: string | null;
	custom: Record<string, unknown>;
	/** The site origin they signed up on, so their links go back there (multisite). */
	origin?: string | null;
}

export type CampaignStatus = "draft" | "scheduled" | "sending" | "paused" | "sent" | "cancelled";

export interface Campaign {
	subject: string;
	/** Plain text with light Markdown: paragraphs, # headings, - lists, [links](https://…), **bold**. */
	body: string;
	/** Empty: every confirmed subscriber. Otherwise subscribers with any of these topics. */
	topics: string[];
	digest: boolean;
	status: CampaignStatus;
	sendAt: string | null;
	cursor: string | null;
	sent: number;
	failed: number;
	skipped: number;
	createdAt: string;
	startedAt: string | null;
	finishedAt: string | null;
	createdBy: string | null;
}

export interface Send {
	key: string;
	campaignId: string;
	subscriberId: string;
	/** "abandoned": failed for good (out of attempts, or the subscriber or campaign is gone), so retries move on. */
	status: "claimed" | "sent" | "failed" | "abandoned";
	attempts: number;
	at: string;
}

export interface Suppression {
	/** SHA-256 of the lowercased address: kept after erasure so the address is never mailed again. */
	hash: string;
	reason: "unsubscribed" | "bounce" | "complaint" | "erased" | "manual";
	at: string;
}

export function stores(ctx: PluginContext) {
	const s = ctx.storage as Record<string, StorageCollection<unknown>>;
	return {
		subscribers: s.subscribers as StorageCollection<Subscriber>,
		campaigns: s.campaigns as StorageCollection<Campaign>,
		sends: s.sends as StorageCollection<Send>,
		suppressions: s.suppressions as StorageCollection<Suppression>,
	};
}

export const SETTINGS = {
	senderName: "",
	postalAddress: "",
	replyTo: "",
	topics: "",
	consentWording: "Send me the newsletter. I can unsubscribe at any time.",
	publicOrigins: "",
	confirmPath: "/newsletter/confirm",
	managePath: "/newsletter/manage",
	thanksPath: "/newsletter/thanks",
	batchSize: 20,
	softBounceLimit: 3,
	pendingDays: 14,
	digestCollections: "",
	bounceSecret: "",
	turnstileSecret: "",
	webhookSecret: "",
	subscriberFields: "",
	callBudget: 28,
	auditDays: 365,
	confirmDays: 7,
	signupsPerIp: 20,
	timeZone: "UTC",
	confirmSubject: "",
	confirmEmail: "",
	unsubscribeText: "Change what you get, or unsubscribe",
	digestSubject: "What's new",
};
export type Settings = typeof SETTINGS;

/** loadSettings keeps the default for anything that isn't a finite number, so only the range needs checking. */
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, Math.floor(n)));
/** One line, no control characters: safe in an email subject or header. */
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching control characters is the point: they are removed.
export const oneLine = (v: string) => v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s{2,}/g, " ").trim();
const sitePath = (v: string, fallback: string) => {
	const p = oneLine(v);
	if (!p) return fallback;
	const out = p.startsWith("/") ? p : `/${p}`;
	return out.startsWith("//") || out.includes("\\") ? fallback : out;
};
export function validTimeZone(tz: string) {
	try {
		new Intl.DateTimeFormat("en-GB", { timeZone: tz });
		return true;
	} catch {
		return false;
	}
}

/**
 * Every setting in one host call, checked: numbers within the manifest's ranges (settings saved through the
 * API skip the admin form's checks), paths that stay on the site, one-line names and subjects, a real
 * reply-to address and time zone. Anything unusable falls back to its default.
 */
export async function settings(ctx: PluginContext): Promise<Settings> {
	const s = await loadSettings(ctx, SETTINGS);
	s.senderName = oneLine(s.senderName);
	s.postalAddress = oneLine(s.postalAddress);
	s.replyTo = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s.replyTo.trim()) ? s.replyTo.trim() : "";
	s.confirmPath = sitePath(s.confirmPath, SETTINGS.confirmPath);
	s.managePath = sitePath(s.managePath, SETTINGS.managePath);
	s.thanksPath = sitePath(s.thanksPath, SETTINGS.thanksPath);
	s.batchSize = clamp(s.batchSize, 1, 500);
	s.softBounceLimit = clamp(s.softBounceLimit, 1, 20);
	s.pendingDays = clamp(s.pendingDays, 1, 90);
	// A link can't outlive the signup it confirms.
	s.confirmDays = Math.min(clamp(s.confirmDays, 1, 30), s.pendingDays);
	s.signupsPerIp = clamp(s.signupsPerIp, 1, 1000);
	s.auditDays = clamp(s.auditDays, 30, 3650);
	s.timeZone = validTimeZone(s.timeZone.trim()) ? s.timeZone.trim() : "UTC";
	s.confirmSubject = oneLine(s.confirmSubject).slice(0, 200);
	s.unsubscribeText = oneLine(s.unsubscribeText).slice(0, 200) || SETTINGS.unsubscribeText;
	s.digestSubject = oneLine(s.digestSubject).slice(0, 200) || SETTINGS.digestSubject;
	return s;
}

/**
 * A send time as an ISO instant. Times with a zone or offset are taken as given; a bare local time
 * ("2027-01-05T09:00" or "2027-01-05 09:00") is read in `timeZone`. Null when it isn't a date and time.
 */
export function parseSendAt(value: string, timeZone = "UTC"): string | null {
	const v = value.trim();
	const m = v.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:?\d{2})?$/i);
	if (!m) return null;
	const [, y, mo, d, h, mi, sec = "0", zone] = m;
	const fields = [Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(sec)] as const;
	const asUtc = Date.UTC(...fields);
	const check = new Date(asUtc);
	if (check.getUTCMonth() !== fields[1] || check.getUTCDate() !== fields[2] || fields[3] > 23 || fields[4] > 59 || fields[5] > 59) return null;
	if (zone) {
		const t = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${sec.padStart(2, "0")}${zone.toUpperCase() === "Z" ? "Z" : zone.length === 5 ? `${zone.slice(0, 3)}:${zone.slice(3)}` : zone}`);
		return Number.isFinite(t) ? new Date(t).toISOString() : null;
	}
	// The zone's offset at that moment, found by formatting the UTC guess in the zone (twice, for DST edges).
	const offsetAt = (t: number) => {
		const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(t)).map((p) => [p.type, p.value]));
		return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute), Number(parts.second)) - t;
	};
	let t = asUtc - offsetAt(asUtc);
	t = asUtc - offsetAt(t);
	return new Date(t).toISOString();
}
export const topicsOf = (s: Settings) => list(s.topics);

export const EVENTS = ["newsletter.subscriber.confirmed", "newsletter.subscriber.unsubscribed", "newsletter.subscriber.updated", "newsletter.subscriber.suppressed", "newsletter.campaign.started", "newsletter.campaign.sent"];

/** Stable id per address: two simultaneous signups for one address can't create two rows. */
export async function subscriberId(email: string) {
	return `sub_${(await sha256(email.trim().toLowerCase())).slice(0, 24)}`;
}

export const emailHash = (email: string) => sha256(`newsletter:${email.trim().toLowerCase()}`);

export function network(ip: string | null): string | null {
	if (!ip) return null;
	if (ip.includes(".")) return ip.split(".").slice(0, 3).join(".") + ".0";
	return ip.split(":").slice(0, 4).join(":") + "::";
}

/** The origin links in emails use: the signup's own origin if it's allowed, else the site URL. */
export function originFor(ctx: PluginContext, s: Settings, requested?: string | null): string {
	const site = ctx.site.url.replace(/\/$/, "");
	if (!requested) return site;
	try {
		const o = new URL(requested).origin;
		const allowed = new Set([new URL(site).origin, ...list(s.publicOrigins).map((x) => new URL(x.includes("://") ? x : `https://${x}`).origin)]);
		return allowed.has(o) ? o : site;
	} catch {
		return site;
	}
}
