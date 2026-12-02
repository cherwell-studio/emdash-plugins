import type { PluginContext } from "emdash/plugin";
import { z } from "zod";

import { Refusal, audit, emit } from "@cherwell/emdash-kit";
import { type Organisation, type Settings, permsFor, rankOf, roles, stores } from "./model";
import { addToOrganisation, createOrganisation, currentLinks, ensurePerson, linkOf, logActivity, orgForEntry, personByEmail, setRole, updateOrganisation } from "./records";

/**
 * The service API: what plugins built on the CRM (Memberships, listing
 * claims, a members area) use in place of the CRM's storage, which they
 * can't read. Every route is public and checked against the Service key.
 * See docs/crm-service.md for the contract.
 */

const ENTRY = /^[a-z][a-z0-9_]*:[A-Za-z0-9_-]{1,64}$/;
const Id = z.string().min(1).max(40);
const Actor = z.string().min(1).max(80);
const email = z.string().trim().toLowerCase().email().max(254);

/** Event names other plugins have sent through `record`, so the webhook screen offers them. */
const SEEN = "service:events";
/** Events Memberships sends, offered before the first one arrives. */
export const SIBLING_EVENTS = ["memberships.term.created", "memberships.term.activated", "memberships.term.lapsed", "memberships.term.cancelled"];

export async function knownEvents(ctx: PluginContext): Promise<string[]> {
	return [...new Set([...SIBLING_EVENTS, ...((await ctx.kv.get<string[]>(SEEN)) ?? [])])];
}

const orgOut = (id: string, o: Organisation) => ({ id, name: o.name, status: o.status, email: o.email, phone: o.phone, website: o.website, address: o.address, entries: o.entries, notifyEmails: o.notifyEmails, plans: o.plans ?? {}, renewals: o.renewals ?? {} });

// ── Reads ──────────────────────────────────────────────────────────────────

export function config(s: Settings) {
	const r = roles(s);
	return {
		roles: Object.fromEntries(Object.keys(r).map((role) => [role, permsFor(s, role)])),
		order: Object.keys(r),
		ownerRole: s.ownerRole,
		billingRole: s.billingRole,
		notifyPermission: s.notifyPermission,
		contactRole: s.contactRole,
		timeZone: s.timeZone,
	};
}

/** `withOrgs` adds each organisation's entries, plans and notification addresses, for a members area's pass. */
export const PersonQuery = z.union([z.object({ email, withOrgs: z.boolean().optional() }), z.object({ id: Id, withOrgs: z.boolean().optional() })]);

export async function person(ctx: PluginContext, s: Settings, q: z.infer<typeof PersonQuery>) {
	const found = "email" in q ? await personByEmail(ctx, q.email) : await stores(ctx).people.get(q.id).then((data) => (data ? { id: q.id, data } : null));
	// Both ways out are explicit: V8's coverage miscounts an early return with no else when test files are merged.
	return found ? withLinks(ctx, s, q, found) : { person: null, links: [] };
}

async function withLinks(ctx: PluginContext, s: Settings, q: z.infer<typeof PersonQuery>, found: { id: string; data: { name: string; email: string } }) {
	const links = await currentLinks(ctx, { personId: found.id });
	const orgs = await stores(ctx).orgs.getMany(links.map((l) => l.data.orgId));
	return {
		person: { id: found.id, name: found.data.name, email: found.data.email },
		links: links
			.filter((l) => orgs.has(l.data.orgId) && orgs.get(l.data.orgId)!.status !== "archived")
			.map((l) => {
				const org = orgs.get(l.data.orgId)!;
				const base = { orgId: l.data.orgId, orgName: org.name, orgStatus: org.status, role: l.data.role, perms: permsFor(s, l.data.role), jobTitle: l.data.jobTitle, primary: l.data.primary };
				return q.withOrgs ? { ...base, entries: org.entries, plans: org.plans ?? {}, renewals: org.renewals ?? {}, notifyEmails: org.notifyEmails } : base;
			}),
	};
}

export const OrgQuery = z.object({ id: Id, people: z.boolean().optional() });

export async function organisation(ctx: PluginContext, s: Settings, q: z.infer<typeof OrgQuery>) {
	const org = await stores(ctx).orgs.get(q.id);
	if (!org) return { organisation: null };
	if (!q.people) return { organisation: orgOut(q.id, org) };
	const links = await currentLinks(ctx, { orgId: q.id });
	const people = await stores(ctx).people.getMany(links.map((l) => l.data.personId));
	return {
		organisation: orgOut(q.id, org),
		people: links.map((l) => ({ personId: l.data.personId, name: people.get(l.data.personId)?.name ?? "", email: people.get(l.data.personId)?.email ?? "", role: l.data.role, perms: permsFor(s, l.data.role), jobTitle: l.data.jobTitle, primary: l.data.primary })),
	};
}

export const EntryQuery = z.object({ entry: z.string().regex(ENTRY) });

/** Who runs an entry, and that organisation's status (so a caller can refuse an archived one). */
export async function entryOwner(ctx: PluginContext, entry: string) {
	const orgId = await orgForEntry(ctx, entry);
	const org = orgId ? await stores(ctx).orgs.get(orgId) : null;
	return org ? { orgId, status: org.status } : { orgId: null, status: null };
}

export const TimelineQuery = z.object({ orgId: Id, memberOnly: z.boolean().optional(), limit: z.number().int().min(1).max(50).optional() });

/** An organisation's timeline, newest first; by default only the lines shown to its members. Staff appear by name, never by email. */
export async function timeline(ctx: PluginContext, q: z.infer<typeof TimelineQuery>) {
	const res = await stores(ctx).activities.query({ where: { orgId: q.orgId }, orderBy: { createdAt: "desc" }, limit: 100 });
	return {
		items: res.items
			.filter((a) => q.memberOnly === false || a.data.visibleToMember)
			.slice(0, q.limit ?? 30)
			.map((a) => ({ kind: a.data.kind, text: a.data.text, byName: a.data.byName, at: a.data.createdAt })),
	};
}

export const OrgSearch = z.object({ q: z.string().trim().max(80).optional(), cursor: z.string().max(500).optional() });

export async function organisations(ctx: PluginContext, q: z.infer<typeof OrgSearch>) {
	const res = await stores(ctx).orgs.query({ where: (q.q ? { nameKey: { startsWith: q.q.toLowerCase() } } : {}) as never, orderBy: { nameKey: "asc" }, limit: 50, cursor: q.cursor });
	return { organisations: res.items.map((o) => ({ id: o.id, name: o.data.name, status: o.data.status })), cursor: res.hasMore ? res.cursor! : null };
}

// ── Writes ─────────────────────────────────────────────────────────────────

export const OrgCreate = z.object({ name: z.string().trim().min(1).max(160), entries: z.array(z.string().regex(ENTRY)).max(50).optional(), actor: Actor });

export const OrgChange = z.object({
	id: Id,
	actor: Actor,
	email: email.optional().or(z.literal("")),
	phone: z.string().trim().max(40).optional(),
	website: z
		.string()
		.trim()
		.max(500)
		.refine((u) => u === "" || /^https?:\/\/[^\s]+$/i.test(u), "url")
		.optional(),
	notifyEmails: z.array(email).max(5).optional(),
	addEntries: z.array(z.string().regex(ENTRY)).max(50).optional(),
	plans: z.record(z.string().max(60), z.string().min(1).max(60)).optional(),
	renewals: z.record(z.string().max(60), z.string().regex(/^\d{4}-\d{2}-\d{2}$/)).optional(),
	status: z.enum(["prospect", "active", "lapsed", "archived"]).optional(),
	statusFrom: z.array(z.enum(["prospect", "active", "lapsed", "archived"])).max(4).optional(),
});

export async function changeOrganisation(ctx: PluginContext, s: Settings, input: z.infer<typeof OrgChange>) {
	const current = await stores(ctx).orgs.get(input.id);
	if (!current) throw new Refusal("NOT_FOUND");
	const { id, actor, addEntries, status, statusFrom, ...rest } = input;
	const changes: Parameters<typeof updateOrganisation>[3] = { ...rest };
	const added = (addEntries ?? []).filter((r) => !current.entries.includes(r));
	if (added.length) changes.entries = [...current.entries, ...added];
	if (status && (!statusFrom || statusFrom.includes(current.status))) changes.status = status;
	if (!Object.keys(changes).length) return { status: current.status };
	const next = await updateOrganisation(ctx, s, id, changes, actor);
	return { status: next.status };
}

export const PersonEnsure = z.object({ email, name: z.string().trim().max(120).optional(), actor: Actor });

/**
 * `mode: "add"` refuses with ALREADY_MEMBER rather than changing an existing place.
 * `primary: "ifNone"` makes a new place primary only when the organisation has no primary contact yet.
 */
export const LinkChange = z.object({
	orgId: Id,
	personId: Id,
	role: z.string().trim().min(1).max(40).nullable(),
	jobTitle: z.string().trim().max(80).nullable().optional(),
	primary: z.union([z.boolean(), z.literal("ifNone")]).optional(),
	mode: z.enum(["add", "set"]).optional(),
	actor: Actor,
});

/** Add, change or end a person's place in an organisation, never leaving it without an owner. */
export async function link(ctx: PluginContext, s: Settings, input: z.infer<typeof LinkChange>) {
	if (input.role !== null && rankOf(s, input.role) === Number.MAX_SAFE_INTEGER) throw new Refusal("ROLE_UNKNOWN");
	if (!(await stores(ctx).orgs.exists(input.orgId))) throw new Refusal("NOT_FOUND");
	const current = await linkOf(ctx, input.orgId, input.personId);
	if (!current || current.data.until) {
		if (input.role === null) throw new Refusal("NOT_FOUND");
		if (!(await stores(ctx).people.exists(input.personId))) throw new Refusal("NOT_FOUND");
		const primary = input.primary === "ifNone" ? !(await currentLinks(ctx, { orgId: input.orgId })).some((l) => l.data.primary) : (input.primary ?? false);
		await addToOrganisation(ctx, input.orgId, input.personId, { role: input.role, jobTitle: input.jobTitle ?? null, primary }, input.actor);
		return {};
	}
	if (input.mode === "add") throw new Refusal("ALREADY_MEMBER");
	if (input.role === current.data.role) return {};
	if (current.data.role === s.ownerRole) {
		const owners = (await currentLinks(ctx, { orgId: input.orgId })).filter((l) => l.data.role === s.ownerRole);
		if (owners.length <= 1) throw new Refusal("LAST_OWNER");
	}
	await setRole(ctx, current.id, input.role, input.actor);
	return {};
}

export const ActivityInput = z.object({
	orgId: Id,
	kind: z.enum(["note", "call", "email", "meeting", "system", "member"]),
	text: z.string().trim().min(1).max(4000),
	by: z.string().max(80).nullable(),
	byName: z.string().max(120).nullable().optional(),
	visibleToMember: z.boolean().optional(),
});

export async function activity(ctx: PluginContext, input: z.infer<typeof ActivityInput>) {
	if (!(await stores(ctx).orgs.exists(input.orgId))) throw new Refusal("NOT_FOUND");
	await logActivity(ctx, input.orgId, { kind: input.kind, text: input.text, by: input.by, byName: input.byName ?? null, visibleToMember: input.visibleToMember ?? false });
	return {};
}

export const RecordInput = z.object({
	actor: Actor,
	action: z.string().regex(/^[a-z][a-z0-9_.]{0,79}$/),
	target: z.string().min(1).max(120),
	before: z.unknown().optional(),
	after: z.unknown().optional(),
	event: z
		.string()
		.regex(/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/)
		.max(80)
		.refine((x) => !x.startsWith("crm."), "reserved")
		.optional(),
	data: z.record(z.string(), z.unknown()).optional(),
});

/** Another plugin's line in the CRM's audit trail, and its event to the CRM's webhooks. */
export async function record(ctx: PluginContext, input: z.infer<typeof RecordInput>) {
	await audit(ctx, input.actor, input.action, input.target, input.before ?? null, input.after ?? null);
	if (input.event) {
		await emit(ctx, input.event, input.data ?? {});
		const seen = (await ctx.kv.get<string[]>(SEEN)) ?? [];
		if (!seen.includes(input.event) && !SIBLING_EVENTS.includes(input.event) && seen.length < 50) await ctx.kv.set(SEEN, [...seen, input.event]);
	}
	return {};
}

export { createOrganisation, ensurePerson };
