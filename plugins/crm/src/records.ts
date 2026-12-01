import type { PluginContext } from "emdash/plugin";
import { z } from "zod";

import { Refusal, audit, diff, emit, id, validateFields } from "@cherwell/emdash-kit";
import { type Activity, type Link, type Organisation, type Person, type Settings, type Task, isDay, nameKey, orgFieldDefs, personFieldDefs, stores, today } from "./model";

// ── Input shapes ───────────────────────────────────────────────────────────

const email = z.string().trim().toLowerCase().email().max(254);
const optionalUrl = z
	.string()
	.trim()
	.max(500)
	.refine((u) => u === "" || /^https?:\/\/[^\s]+$/i.test(u), "url")
	.optional();
const address = z
	.object({
		line1: z.string().trim().max(120).optional(),
		line2: z.string().trim().max(120).optional(),
		town: z.string().trim().max(80).optional(),
		region: z.string().trim().max(80).optional(),
		postcode: z.string().trim().max(20).optional(),
		country: z.string().trim().max(2).optional(),
	})
	.optional();

export const OrgInput = z.object({
	name: z.string().trim().min(1).max(160),
	status: z.enum(["prospect", "active", "lapsed", "archived"]).optional(),
	email: email.optional().or(z.literal("")),
	phone: z.string().trim().max(40).optional(),
	website: optionalUrl,
	address,
	tags: z.array(z.string().trim().min(1).max(40)).max(30).optional(),
	entries: z.array(z.string().regex(/^[a-z][a-z0-9_]*:[A-Za-z0-9_-]{1,64}$/)).max(50).optional(),
	notifyEmails: z.array(email).max(5).optional(),
	custom: z.record(z.string(), z.unknown()).optional(),
});
export type OrgInput = z.infer<typeof OrgInput>;

export const PersonInput = z.object({
	name: z.string().trim().max(120).optional(),
	email,
	phone: z.string().trim().max(40).optional(),
	tags: z.array(z.string().trim().min(1).max(40)).max(30).optional(),
	consent: z.object({ marketing: z.boolean(), wording: z.string().max(1000), source: z.string().max(200) }).optional(),
	custom: z.record(z.string(), z.unknown()).optional(),
});
export type PersonInput = z.infer<typeof PersonInput>;

const blank = (v: string | undefined | null) => (v === undefined ? undefined : v === "" ? null : v);

/**
 * Errors that stop a save. Records made on someone's behalf (an import, a call from another plugin)
 * can't supply required custom fields, so for those only invalid values count; staff fill the rest in later.
 */
const blocking = (errors: Record<string, string>, automatic: boolean) => Object.values(errors).some((e) => !automatic || e !== "required");

// ── Organisations ──────────────────────────────────────────────────────────

export async function createOrganisation(ctx: PluginContext, s: Settings, input: OrgInput, actor: string, automatic = false): Promise<{ id: string; org: Organisation }> {
	const { values: custom, errors } = validateFields(orgFieldDefs(s), input.custom ?? {});
	if (blocking(errors, automatic)) throw new Refusal("INVALID_INPUT");
	const now = new Date().toISOString();
	const org: Organisation = {
		name: input.name,
		nameKey: nameKey(input.name),
		status: input.status ?? "prospect",
		email: blank(input.email) ?? null,
		phone: blank(input.phone) ?? null,
		website: blank(input.website) ?? null,
		address: input.address ?? null,
		tags: input.tags ?? [],
		entries: input.entries ?? [],
		notifyEmails: input.notifyEmails ?? [],
		custom,
		createdAt: now,
		updatedAt: now,
	};
	const orgId = id("org");
	await stores(ctx).orgs.put(orgId, org);
	if (org.entries.length) await indexEntries(ctx, orgId, [], org.entries);
	await audit(ctx, actor, "organisation.create", orgId, null, { name: org.name });
	await emit(ctx, "crm.organisation.created", { id: orgId, ...org });
	return { id: orgId, org };
}

/** `plans` and `renewals` are set only by the Memberships plugin, through the service API. */
export async function updateOrganisation(ctx: PluginContext, s: Settings, orgId: string, input: Partial<OrgInput> & { plans?: Record<string, string>; renewals?: Record<string, string> }, actor: string): Promise<Organisation> {
	const { orgs } = stores(ctx);
	const current = await orgs.get(orgId);
	if (!current) throw new Refusal("NOT_FOUND");
	const next: Organisation = { ...current, updatedAt: new Date().toISOString() };
	if (input.name !== undefined) {
		next.name = input.name;
		next.nameKey = nameKey(input.name);
	}
	if (input.status !== undefined) next.status = input.status;
	if (input.email !== undefined) next.email = blank(input.email) ?? null;
	if (input.phone !== undefined) next.phone = blank(input.phone) ?? null;
	if (input.website !== undefined) next.website = blank(input.website) ?? null;
	if (input.address !== undefined) next.address = input.address;
	if (input.tags !== undefined) next.tags = input.tags;
	if (input.notifyEmails !== undefined) next.notifyEmails = input.notifyEmails;
	if (input.plans !== undefined) next.plans = input.plans;
	if (input.renewals !== undefined) next.renewals = input.renewals;
	if (input.custom !== undefined) {
		const { values, errors } = validateFields(orgFieldDefs(s), { ...current.custom, ...input.custom });
		if (Object.keys(errors).length) throw new Refusal("INVALID_INPUT");
		next.custom = values;
	}
	if (input.entries !== undefined) {
		next.entries = input.entries;
		await indexEntries(ctx, orgId, current.entries, input.entries);
	}
	await orgs.put(orgId, next);
	const d = diff(current as unknown as Record<string, unknown>, next as unknown as Record<string, unknown>);
	await audit(ctx, actor, "organisation.update", orgId, d.before, d.after);
	await emit(ctx, next.status === "archived" && current.status !== "archived" ? "crm.organisation.archived" : "crm.organisation.updated", { id: orgId, ...next });
	return next;
}

/**
 * Which organisation runs an entry. Kept in KV, since storage can't index
 * inside arrays. An entry belongs to one organisation; linking it elsewhere
 * is refused rather than silently moved.
 */
export async function orgForEntry(ctx: PluginContext, ref: string) {
	return (await ctx.kv.get<string>(`entry:${ref}`)) ?? null;
}

async function indexEntries(ctx: PluginContext, orgId: string, before: string[], after: string[]) {
	for (const ref of after.filter((r) => !before.includes(r))) {
		const owner = await orgForEntry(ctx, ref);
		if (owner && owner !== orgId) throw new Refusal("ENTRY_TAKEN");
		await ctx.kv.set(`entry:${ref}`, orgId);
	}
	for (const ref of before.filter((r) => !after.includes(r))) {
		if ((await orgForEntry(ctx, ref)) === orgId) await ctx.kv.delete(`entry:${ref}`);
	}
}

// ── People ─────────────────────────────────────────────────────────────────

export async function personByEmail(ctx: PluginContext, address: string) {
	return (await stores(ctx).people.query({ where: { email: address.trim().toLowerCase() }, limit: 1 })).items[0] ?? null;
}

/**
 * Find a person by email, or add them. An existing person is never changed
 * here: details belong to the person, not to whichever organisation adds them.
 * Every caller adds someone on their behalf (staff adding a contact, an import,
 * another plugin), so there are no custom values to give: required fields wait
 * for staff to fill in.
 */
export async function ensurePerson(ctx: PluginContext, s: Settings, input: { email: string; name?: string }, actor: string): Promise<{ id: string; person: Person; created: boolean }> {
	const existing = await personByEmail(ctx, input.email);
	if (existing) return { id: existing.id, person: existing.data, created: false };
	const now = new Date().toISOString();
	const person: Person = {
		name: input.name || input.email,
		nameKey: nameKey(input.name || input.email),
		email: input.email,
		phone: null,
		tags: [],
		consent: null,
		custom: validateFields(personFieldDefs(s), {}).values,
		createdAt: now,
		updatedAt: now,
	};
	const personId = id("per");
	const res = await stores(ctx).people.compareAndSet(personId, null, person);
	if (!res.applied) throw new Refusal("CONFLICT");
	await audit(ctx, actor, "person.create", personId, null, { name: person.name });
	await emit(ctx, "crm.person.created", { id: personId, name: person.name, email: person.email, tags: person.tags, custom: person.custom });
	return { id: personId, person, created: true };
}

/** Staff edit of a person's own record. */
export async function updatePerson(ctx: PluginContext, s: Settings, personId: string, input: Partial<PersonInput>, actor: string) {
	const { people } = stores(ctx);
	const current = await people.get(personId);
	if (!current) throw new Refusal("NOT_FOUND");
	const next: Person = { ...current, updatedAt: new Date().toISOString() };
	if (input.name !== undefined && input.name) {
		next.name = input.name;
		next.nameKey = nameKey(input.name);
	}
	if (input.email !== undefined && input.email !== current.email) {
		if (await personByEmail(ctx, input.email)) throw new Refusal("EMAIL_TAKEN");
		next.email = input.email;
	}
	if (input.phone !== undefined) next.phone = blank(input.phone) ?? null;
	if (input.tags !== undefined) next.tags = input.tags;
	if (input.consent !== undefined) next.consent = { ...input.consent, at: new Date().toISOString() };
	if (input.custom !== undefined) {
		const { values, errors } = validateFields(personFieldDefs(s), { ...current.custom, ...input.custom });
		if (Object.keys(errors).length) throw new Refusal("INVALID_INPUT");
		next.custom = values;
	}
	await people.put(personId, next);
	const d = diff(current as unknown as Record<string, unknown>, next as unknown as Record<string, unknown>);
	await audit(ctx, actor, "person.update", personId, d.before, d.after);
	await emit(ctx, "crm.person.updated", { id: personId, name: next.name, email: next.email, tags: next.tags, custom: next.custom });
	return next;
}

// ── Links ──────────────────────────────────────────────────────────────────

export const linkKey = (orgId: string, personId: string) => `${orgId}:${personId}`;

export async function linkOf(ctx: PluginContext, orgId: string, personId: string) {
	return (await stores(ctx).links.query({ where: { key: linkKey(orgId, personId) }, limit: 1 })).items[0] ?? null;
}

export async function currentLinks(ctx: PluginContext, where: { orgId: string } | { personId: string }) {
	return (await stores(ctx).links.query({ where, limit: 100 })).items.filter((l) => !l.data.until);
}

/** Add a person to an organisation. Refuses when they're already in it: changing a role is a separate, checked step. */
export async function addToOrganisation(ctx: PluginContext, orgId: string, personId: string, input: { role: string; jobTitle: string | null; primary: boolean }, actor: string) {
	const { links } = stores(ctx);
	const existing = await linkOf(ctx, orgId, personId);
	if (existing && !existing.data.until) throw new Refusal("ALREADY_MEMBER");
	const link: Link = { key: linkKey(orgId, personId), orgId, personId, role: input.role, jobTitle: input.jobTitle, primary: input.primary, since: today(), until: null };
	await links.put(existing?.id ?? id("lnk"), link);
	await audit(ctx, actor, "link.create", linkKey(orgId, personId), null, { role: input.role });
	await emit(ctx, "crm.person.joined", { orgId, personId, role: input.role });
}

export async function setRole(ctx: PluginContext, linkId: string, role: string | null, actor: string) {
	const { links } = stores(ctx);
	const current = await links.get(linkId);
	if (!current || current.until) throw new Refusal("NOT_FOUND");
	const next: Link = role === null ? { ...current, until: today() } : { ...current, role };
	await links.put(linkId, next);
	await audit(ctx, actor, role === null ? "link.end" : "link.role", current.key, { role: current.role }, role === null ? null : { role });
	await emit(ctx, role === null ? "crm.person.left" : "crm.person.role_changed", { orgId: current.orgId, personId: current.personId, role });
}

// ── Timeline and tasks ─────────────────────────────────────────────────────

export async function logActivity(ctx: PluginContext, orgId: string, a: Omit<Activity, "orgId" | "createdAt">) {
	await stores(ctx).activities.put(id("act"), { ...a, orgId, text: a.text.slice(0, 4000), createdAt: new Date().toISOString() });
}

export const TaskInput = z.object({
	title: z.string().trim().min(1).max(200),
	orgId: z.string().max(40).nullable().optional(),
	personId: z.string().max(40).nullable().optional(),
	assignee: z.string().max(80).nullable().optional(),
	dueOn: z.string().refine(isDay, "date"),
});

export async function addTask(ctx: PluginContext, input: z.infer<typeof TaskInput>, actor: string) {
	const task: Task = { title: input.title, orgId: input.orgId ?? null, personId: input.personId ?? null, assignee: input.assignee ?? null, dueOn: input.dueOn, done: false, createdAt: new Date().toISOString(), doneAt: null };
	const taskId = id("tsk");
	await stores(ctx).tasks.put(taskId, task);
	await audit(ctx, actor, "task.create", taskId, null, { title: task.title, dueOn: task.dueOn });
	await emit(ctx, "crm.task.created", { id: taskId, ...task });
	return taskId;
}

export async function completeTask(ctx: PluginContext, taskId: string, actor: string) {
	const res = await stores(ctx).tasks.updateIf(taskId, { where: { done: false }, set: { done: true, doneAt: new Date().toISOString() } });
	if (!res.applied) throw new Refusal("NOT_FOUND");
	await audit(ctx, actor, "task.complete", taskId);
}
