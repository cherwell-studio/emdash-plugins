import type { StorageCollection } from "emdash";
import type { PluginContext } from "emdash/plugin";

import { type FieldDef, fieldDefs, json, list, loadSettings } from "@cherwell/emdash-kit";

// ── Records ────────────────────────────────────────────────────────────────

export type OrgStatus = "prospect" | "active" | "lapsed" | "archived";

export interface Address {
	line1?: string;
	line2?: string;
	town?: string;
	region?: string;
	postcode?: string;
	country?: string;
}

export interface Organisation {
	name: string;
	nameKey: string;
	status: OrgStatus;
	email: string | null;
	phone: string | null;
	website: string | null;
	address: Address | null;
	tags: string[];
	/** Content entries this organisation runs, as "collection:id". */
	entries: string[];
	/** Where notifications for its entries go; empty means its people with the notify permission. */
	notifyEmails: string[];
	custom: Record<string, unknown>;
	createdAt: string;
	updatedAt: string;
}

export interface Consent {
	marketing: boolean;
	/** The exact words the person agreed to. */
	wording: string;
	at: string;
	source: string;
}

export interface Person {
	name: string;
	nameKey: string;
	email: string;
	phone: string | null;
	tags: string[];
	consent: Consent | null;
	custom: Record<string, unknown>;
	createdAt: string;
	updatedAt: string;
}

/** A person's place in an organisation, dated so history survives. */
export interface Link {
	key: string;
	orgId: string;
	personId: string;
	role: string;
	jobTitle: string | null;
	primary: boolean;
	since: string;
	until: string | null;
}

export type MembershipStatus = "pending" | "active" | "lapsed" | "cancelled";

/** A membership term for an organisation or an individual. */
export interface Membership {
	memberType: "organisation" | "person";
	memberId: string;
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

export interface Activity {
	orgId: string;
	kind: "note" | "call" | "email" | "meeting" | "system" | "member";
	text: string;
	/** EmDash user id or "member:<personId>". */
	by: string | null;
	byName: string | null;
	visibleToMember: boolean;
	createdAt: string;
}

export interface Task {
	title: string;
	orgId: string | null;
	personId: string | null;
	/** EmDash user id. */
	assignee: string | null;
	dueOn: string;
	done: boolean;
	createdAt: string;
	doneAt: string | null;
}

export type ClaimStatus = "pending" | "verified" | "held" | "approved" | "rejected" | "withdrawn";

export interface Claim {
	entryRef: string;
	entryTitle: string;
	scope: string;
	orgId: string | null;
	name: string;
	email: string;
	jobTitle: string | null;
	message: string | null;
	status: ClaimStatus;
	/** SHA-256 of the confirmation token: the token itself is never stored. */
	tokenHash: string;
	score: number;
	signals: string[];
	reason: string | null;
	createdAt: string;
	verifiedAt: string | null;
	decidedAt: string | null;
	decidedBy: string | null;
}

export function stores(ctx: PluginContext) {
	const s = ctx.storage as Record<string, StorageCollection<unknown>>;
	return {
		orgs: s.organisations as StorageCollection<Organisation>,
		people: s.people as StorageCollection<Person>,
		links: s.links as StorageCollection<Link>,
		memberships: s.memberships as StorageCollection<Membership>,
		activities: s.activities as StorageCollection<Activity>,
		tasks: s.tasks as StorageCollection<Task>,
		claims: s.claims as StorageCollection<Claim>,
	};
}

// ── Settings ───────────────────────────────────────────────────────────────

export const SETTINGS = {
	plans: "standard",
	scopes: "",
	currency: "GBP",
	termMonths: 12,
	roles: "",
	ownerRole: "owner",
	billingRole: "billing",
	notifyPermission: "notify",
	reminderDays: "60,30,7,0",
	graceDays: 30,
	senderName: "",
	replyTo: "",
	membersUrl: "/members/sign-in",
	memberHosts: "",
	claimCollections: "",
	claimAutoApprove: 0,
	freeMailDomains: "gmail.com,googlemail.com,hotmail.com,hotmail.co.uk,outlook.com,live.com,live.co.uk,yahoo.com,yahoo.co.uk,icloud.com,me.com,aol.com,btinternet.com,proton.me,protonmail.com,gmx.com",
	passKey: "",
	serverKey: "",
	webhookSecret: "",
	turnstileSecret: "",
	callBudget: 28,
	auditDays: 730,
	claimDays: 365,
	orgFields: "",
	personFields: "",
	timeZone: "UTC",
	contactRole: "contact",
	reminderNote: "",
	claimConfirmUrl: "/claim/confirm",
	claimLinkDays: 7,
	claimIpLimit: 20,
	passMinutes: 15,
	signInMinutes: 15,
	inviteLimit: 20,
	contactLimit: 10,
	deliveryDays: 30,
};
export type Settings = typeof SETTINGS;

/** Ranges for number settings, as in the manifest: an out-of-range stored value is clamped, never trusted. */
const RANGES: Partial<Record<keyof Settings, [number, number]>> = {
	termMonths: [1, 60],
	graceDays: [0, 180],
	claimAutoApprove: [0, 300],
	callBudget: [10, 10_000],
	auditDays: [30, 3650],
	claimDays: [30, 3650],
	claimLinkDays: [1, 30],
	claimIpLimit: [1, 1000],
	passMinutes: [1, 1440],
	signInMinutes: [1, 1440],
	inviteLimit: [1, 1000],
	contactLimit: [1, 1000],
	deliveryDays: [1, 365],
};

/** Settings with defaults, numbers clamped to their ranges and an unknown time zone replaced by UTC. */
export async function settings(ctx: PluginContext): Promise<Settings> {
	const s = await loadSettings(ctx, SETTINGS);
	for (const [k, [min, max]] of Object.entries(RANGES) as Array<[keyof Settings, [number, number]]>) {
		(s as Record<string, unknown>)[k] = Math.min(max, Math.max(min, Math.round(s[k] as number)));
	}
	if (!validTimeZone(s.timeZone)) s.timeZone = "UTC";
	if (!s.claimConfirmUrl.startsWith("/") && !/^https:\/\//.test(s.claimConfirmUrl)) s.claimConfirmUrl = SETTINGS.claimConfirmUrl;
	return s;
}

export const plansOf = (s: Settings) => list(s.plans);
export const scopesOf = (s: Settings) => list(s.scopes);
/** Custom field definitions; malformed JSON or definitions are dropped rather than breaking every save. */
export const orgFieldDefs = (s: Settings): FieldDef[] => fieldDefs(s.orgFields);
export const personFieldDefs = (s: Settings): FieldDef[] => fieldDefs(s.personFields);

// ── Roles ──────────────────────────────────────────────────────────────────

/**
 * Roles in rank order, highest first, with their permissions. "*" means all.
 * Permission names are free text: other plugins check the ones they need
 * (e.g. "listing.update"), so an install adds them here.
 */
export const DEFAULT_ROLES: Record<string, string[]> = {
	owner: ["*"],
	manager: ["profile.update", "organisation.update", "entries.update", "people.invite", "membership.view", "report.view", "notify"],
	billing: ["profile.update", "membership.view", "billing.view"],
	contact: ["profile.update", "report.view"],
};

export const BASE_PERMISSIONS = ["profile.update", "organisation.update", "entries.update", "people.invite", "people.manage", "membership.view", "billing.view", "report.view", "notify"];

export function roles(s: Settings): Record<string, string[]> {
	const r = json<unknown>(s.roles, DEFAULT_ROLES);
	if (!r || typeof r !== "object" || Array.isArray(r) || !Object.keys(r).length) return DEFAULT_ROLES;
	// Every role must list its permissions as strings; anything else means the JSON is wrong, so use the defaults.
	const ok = Object.values(r).every((p) => Array.isArray(p) && p.every((x) => typeof x === "string"));
	return ok ? (r as Record<string, string[]>) : DEFAULT_ROLES;
}

export function permsFor(s: Settings, role: string): string[] {
	const r = roles(s);
	const p = r[role] ?? [];
	return p.includes("*") ? [...new Set([...BASE_PERMISSIONS, ...Object.values(r).flat().filter((x) => x !== "*")])] : p;
}

export function rankOf(s: Settings, role: string): number {
	const i = Object.keys(roles(s)).indexOf(role);
	return i === -1 ? Number.MAX_SAFE_INTEGER : i;
}

// ── Helpers ────────────────────────────────────────────────────────────────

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

export const nameKey = (s: string) => s.normalize("NFKC").trim().toLowerCase();
export const NEVER = "9999-12-31";
