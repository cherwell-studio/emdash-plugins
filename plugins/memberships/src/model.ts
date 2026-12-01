import type { StorageCollection } from "emdash";
import type { PluginContext } from "emdash/plugin";

import { list, loadSettings } from "@cherwell/emdash-kit";

// ── Records ────────────────────────────────────────────────────────────────

export type MembershipStatus = "pending" | "active" | "lapsed" | "cancelled";
export type MemberType = "organisation" | "person";

/** A membership term for an organisation or a person held in the CRM. */
export interface Membership {
	memberType: MemberType;
	/** The CRM's id for the organisation or person. */
	memberId: string;
	/** The member's name when the term was recorded or last reminded, for lists. The CRM holds the record. */
	memberName: string;
	/** Optional: what the membership covers (a site, a branch, a programme). "" when unused. */
	scope: string;
	plan: string;
	status: MembershipStatus;
	startsOn: string;
	renewsOn: string;
	amountMinor: number;
	currency: string;
	invoiceRef: string | null;
	paidOn: string | null;
	/** The next day a renewal reminder is due; "9999-12-31" when none are left. */
	nextReminderOn: string;
	remindersSent: number[];
	createdAt: string;
}

export const terms = (ctx: PluginContext) => (ctx.storage as Record<string, StorageCollection<unknown>>).memberships as StorageCollection<Membership>;

// ── Settings ───────────────────────────────────────────────────────────────

export const SETTINGS = {
	crmKey: "",
	plans: "standard",
	scopes: "",
	currency: "GBP",
	termMonths: 12,
	reminderDays: "60,30,7,0",
	graceDays: 30,
	timeZone: "UTC",
	senderName: "",
	replyTo: "",
	reminderNote: "",
	callBudget: 28,
};
export type Settings = typeof SETTINGS;

/** Ranges for number settings, as in the manifest: an out-of-range stored value is clamped, never trusted. */
const RANGES: Partial<Record<keyof Settings, [number, number]>> = {
	termMonths: [1, 60],
	graceDays: [0, 180],
	callBudget: [10, 10_000],
};

/** Settings with defaults, numbers clamped to their ranges and an unknown time zone replaced by UTC. */
export async function settings(ctx: PluginContext): Promise<Settings> {
	const s = await loadSettings(ctx, SETTINGS);
	for (const [k, [min, max]] of Object.entries(RANGES) as Array<[keyof Settings, [number, number]]>) {
		(s as Record<string, unknown>)[k] = Math.min(max, Math.max(min, Math.round(s[k] as number)));
	}
	if (!validTimeZone(s.timeZone)) s.timeZone = "UTC";
	return s;
}

export const plansOf = (s: Settings) => list(s.plans);
export const scopesOf = (s: Settings) => list(s.scopes);

// ── Dates ──────────────────────────────────────────────────────────────────

export function validTimeZone(tz: string): boolean {
	try {
		new Intl.DateTimeFormat("en", { timeZone: tz });
		return true;
	} catch {
		return false;
	}
}

/** Today's date (YYYY-MM-DD), in a time zone when given (UTC otherwise). */
export function today(now = new Date(), timeZone = "UTC"): string {
	if (timeZone === "UTC" || !validTimeZone(timeZone)) return now.toISOString().slice(0, 10);
	const parts = Object.fromEntries(new Intl.DateTimeFormat("en", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now).map((p) => [p.type, p.value]));
	return `${parts.year}-${parts.month}-${parts.day}`;
}

/** A real calendar date in YYYY-MM-DD form (not 2026-02-30 or 2026-13-01). */
export function isDay(v: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
	const d = new Date(`${v}T00:00:00Z`);
	return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
}

export function addDays(day: string, n: number): string {
	const d = new Date(`${day}T00:00:00Z`);
	d.setUTCDate(d.getUTCDate() + n);
	return today(d);
}

export function addMonths(day: string, n: number): string {
	const d = new Date(`${day}T00:00:00Z`);
	const want = d.getUTCDate();
	d.setUTCDate(1);
	d.setUTCMonth(d.getUTCMonth() + n);
	const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
	d.setUTCDate(Math.min(want, last));
	return today(d);
}

export const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export const NEVER = "9999-12-31";
