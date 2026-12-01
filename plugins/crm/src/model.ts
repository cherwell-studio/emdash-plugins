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
	/** Active plan per scope ("" when scopes aren't used), kept up to date by the Memberships plugin. */
	plans?: Record<string, string>;
	/** When each active plan renews (YYYY-MM-DD), per scope, also from Memberships. */
	renewals?: Record<string, string>;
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

export function stores(ctx: PluginContext) {
	const s = ctx.storage as Record<string, StorageCollection<unknown>>;
	return {
		orgs: s.organisations as StorageCollection<Organisation>,
		people: s.people as StorageCollection<Person>,
		links: s.links as StorageCollection<Link>,
		activities: s.activities as StorageCollection<Activity>,
		tasks: s.tasks as StorageCollection<Task>,
	};
}

// ── Settings ───────────────────────────────────────────────────────────────

export const SETTINGS = {
	roles: "",
	ownerRole: "owner",
	billingRole: "billing",
	notifyPermission: "notify",
	contactRole: "contact",
	serviceKey: "",
	webhookSecret: "",
	callBudget: 28,
	auditDays: 730,
	orgFields: "",
	personFields: "",
	timeZone: "UTC",
	deliveryDays: 30,
};
export type Settings = typeof SETTINGS;

/** Ranges for number settings, as in the manifest: an out-of-range stored value is clamped, never trusted. */
const RANGES: Partial<Record<keyof Settings, [number, number]>> = {
	callBudget: [10, 10_000],
	auditDays: [30, 3650],
	deliveryDays: [1, 365],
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

export const nameKey = (s: string) => s.normalize("NFKC").trim().toLowerCase();
export const NEVER = "9999-12-31";
