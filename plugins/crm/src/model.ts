import type { StorageCollection } from "emdash";
import type { PluginContext } from "emdash/plugin";

import { type FieldDef, json, list, loadSettings } from "@cherwell/emdash-kit";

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
};
export type Settings = typeof SETTINGS;
export const settings = (ctx: PluginContext) => loadSettings(ctx, SETTINGS);

export const plansOf = (s: Settings) => list(s.plans);
export const scopesOf = (s: Settings) => list(s.scopes);
export const orgFieldDefs = (s: Settings) => json<FieldDef[]>(s.orgFields, []);
export const personFieldDefs = (s: Settings) => json<FieldDef[]>(s.personFields, []);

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
	const r = json<Record<string, string[]>>(s.roles, DEFAULT_ROLES);
	return r && typeof r === "object" && Object.keys(r).length ? r : DEFAULT_ROLES;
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

export const today = (now = new Date()) => now.toISOString().slice(0, 10);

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
