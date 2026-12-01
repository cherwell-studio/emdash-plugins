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
	status: "claimed" | "sent" | "failed";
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
};
export type Settings = typeof SETTINGS;
export const settings = (ctx: PluginContext) => loadSettings(ctx, SETTINGS);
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
