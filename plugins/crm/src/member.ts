import type { PluginContext } from "emdash/plugin";
import { z } from "zod";

import { Refusal, allow, audit, emit } from "@cherwell/emdash-kit";
import { type MemberPass, signPass } from "./assertion";
import { activePlans } from "./memberships";
import { type Settings, permsFor, rankOf, stores } from "./model";
import { addToOrganisation, currentLinks, ensurePerson, linkOf, logActivity, personByEmail, setRole, updateOrganisation } from "./records";

/**
 * Member self-service, scoped to the caller's own email. Routes need only
 * `content:read` (every EmDash Subscriber), so everything here checks that
 * the caller belongs to the organisation and holds the permission.
 */

export interface Caller {
	userId: string;
	email: string;
	name: string | null;
}

/**
 * The caller's link to one organisation, or a refusal. Three host calls.
 * An archived organisation is closed to its members, as `me` already hides it.
 */
async function membership(ctx: PluginContext, s: Settings, caller: Caller, orgId: string) {
	const person = await personByEmail(ctx, caller.email);
	if (!person) throw new Refusal("FORBIDDEN");
	const [link, org] = await Promise.all([linkOf(ctx, orgId, person.id), stores(ctx).orgs.get(orgId)]);
	if (!link || link.data.until || !org || org.status === "archived") throw new Refusal("FORBIDDEN");
	return { person, link, org, perms: permsFor(s, link.data.role) };
}

function need(perms: string[], perm: string) {
	if (!perms.includes(perm)) throw new Refusal("FORBIDDEN");
}

async function notifyList(ctx: PluginContext, s: Settings, orgId: string, explicit: string[]) {
	if (explicit.length) return explicit;
	const links = (await currentLinks(ctx, { orgId })).filter((l) => permsFor(s, l.data.role).includes(s.notifyPermission));
	return [...(await stores(ctx).people.getMany(links.slice(0, 5).map((l) => l.data.personId))).values()].map((p) => p.email);
}

/** Every organisation the caller belongs to, each with a signed pass for other plugins. */
export async function me(ctx: PluginContext, s: Settings, caller: Caller) {
	const person = await personByEmail(ctx, caller.email);
	if (!person) return { known: false, orgs: [] as unknown[] };
	const links = (await currentLinks(ctx, { personId: person.id })).slice(0, 5);
	const orgs = await stores(ctx).orgs.getMany(links.map((l) => l.data.orgId));
	const now = Math.floor(Date.now() / 1000);
	const out = [];
	for (const l of links) {
		const org = orgs.get(l.data.orgId);
		if (!org || org.status === "archived") continue;
		const perms = permsFor(s, l.data.role);
		const plans = await activePlans(ctx, l.data.orgId);
		const notify = perms.includes(s.notifyPermission) ? await notifyList(ctx, s, l.data.orgId, org.notifyEmails) : [];
		const pass: MemberPass = { aud: "crm-member", v: 1, sub: caller.email, org: l.data.orgId, orgName: org.name, role: l.data.role, perms, plans, entries: org.entries, notify, iat: now, exp: now + s.passMinutes * 60 };
		out.push({ orgId: l.data.orgId, orgName: org.name, role: l.data.role, perms, plans, entries: org.entries, pass: s.passKey ? await signPass(pass, s.passKey) : null });
	}
	return { known: true, person: { name: person.data.name, email: person.data.email }, orgs: out };
}

export async function organisation(ctx: PluginContext, s: Settings, caller: Caller, orgId: string) {
	const { perms, link, org } = await membership(ctx, s, caller, orgId);
	const { people, memberships, activities } = stores(ctx);
	const canPeople = perms.includes("people.manage") || perms.includes("people.invite");
	const [links, terms, timeline] = await Promise.all([
		canPeople ? currentLinks(ctx, { orgId }) : Promise.resolve([]),
		perms.includes("membership.view") ? memberships.query({ where: { memberId: orgId }, limit: 20 }) : Promise.resolve({ items: [] }),
		activities.query({ where: { orgId }, orderBy: { createdAt: "desc" }, limit: 30 }),
	]);
	const persons = canPeople ? await people.getMany(links.map((l) => l.data.personId)) : new Map();
	return {
		organisation: { id: orgId, name: org.name, email: org.email, phone: org.phone, website: org.website, address: org.address, entries: org.entries, notifyEmails: perms.includes("organisation.update") ? org.notifyEmails : [] },
		you: { role: link.data.role, perms },
		people: links.map((l) => ({ personId: l.data.personId, name: persons.get(l.data.personId)?.name ?? "", email: persons.get(l.data.personId)?.email ?? "", role: l.data.role, jobTitle: l.data.jobTitle, primary: l.data.primary })),
		memberships: terms.items.map((m) => ({ plan: m.data.plan, scope: m.data.scope, status: m.data.status, startsOn: m.data.startsOn, renewsOn: m.data.renewsOn })),
		// Staff names only, never staff emails.
		timeline: timeline.items.filter((a) => a.data.visibleToMember).map((a) => ({ kind: a.data.kind, text: a.data.text, by: a.data.kind === "member" ? a.data.byName : (a.data.byName ?? "The team"), at: a.data.createdAt })),
	};
}

export const OrgUpdate = z.object({
	orgId: z.string().min(1).max(40),
	email: z.string().trim().toLowerCase().email().optional().or(z.literal("")),
	phone: z.string().trim().max(40).optional(),
	website: z
		.string()
		.trim()
		.max(500)
		.refine((u) => u === "" || /^https?:\/\/[^\s]+$/i.test(u))
		.optional(),
	notifyEmails: z.array(z.string().trim().toLowerCase().email()).max(5).optional(),
});

export async function updateOwn(ctx: PluginContext, s: Settings, caller: Caller, input: z.infer<typeof OrgUpdate>) {
	const { perms, person } = await membership(ctx, s, caller, input.orgId);
	need(perms, "organisation.update");
	const { orgId, ...changes } = input;
	await updateOrganisation(ctx, s, orgId, changes, `member:${person.id}`);
	await logActivity(ctx, orgId, { kind: "member", text: "Contact details updated", by: `member:${person.id}`, byName: person.data.name, visibleToMember: true });
}

export const Invite = z.object({
	orgId: z.string().min(1).max(40),
	email: z.string().trim().toLowerCase().email(),
	name: z.string().trim().max(120).optional(),
	role: z.string().trim().min(1).max(40),
	jobTitle: z.string().trim().max(80).optional(),
});

/** Invite a colleague into a role no higher than the inviter's. Returns the email so the site can send a sign-in link. */
export async function invite(ctx: PluginContext, s: Settings, caller: Caller, input: z.infer<typeof Invite>) {
	const { perms, link: mine, person: inviter } = await membership(ctx, s, caller, input.orgId);
	need(perms, "people.invite");
	if (!(await allow(ctx, "invite", inviter.id, s.inviteLimit, 86_400))) throw new Refusal("RATE_LIMITED");
	if (rankOf(s, input.role) === Number.MAX_SAFE_INTEGER) throw new Refusal("ROLE_UNKNOWN");
	if (rankOf(s, input.role) < rankOf(s, mine.data.role)) throw new Refusal("ROLE_TOO_HIGH");
	const actor = `member:${inviter.id}`;
	const person = await ensurePerson(ctx, s, { email: input.email, name: input.name }, actor, true);
	await addToOrganisation(ctx, input.orgId, person.id, { role: input.role, jobTitle: input.jobTitle ?? null }, actor);
	await logActivity(ctx, input.orgId, { kind: "member", text: `${input.name || input.email} was invited as ${input.role}`, by: actor, byName: inviter.data.name, visibleToMember: true });
	return { email: input.email };
}

export const RoleChange = z.object({
	orgId: z.string().min(1).max(40),
	personId: z.string().min(1).max(40),
	role: z.string().trim().max(40).optional(),
	remove: z.boolean().optional(),
});

/** Change or end a colleague's role: never above your own, never someone above you, never the last owner. */
export async function changeRole(ctx: PluginContext, s: Settings, caller: Caller, input: z.infer<typeof RoleChange>) {
	const { perms, link: mine, person: me } = await membership(ctx, s, caller, input.orgId);
	need(perms, "people.manage");
	const target = await linkOf(ctx, input.orgId, input.personId);
	if (!target || target.data.until) throw new Refusal("NOT_FOUND");
	const role = input.remove ? null : (input.role ?? "");
	if (role !== null && rankOf(s, role) === Number.MAX_SAFE_INTEGER) throw new Refusal("ROLE_UNKNOWN");
	if (role !== null && rankOf(s, role) < rankOf(s, mine.data.role)) throw new Refusal("ROLE_TOO_HIGH");
	if (rankOf(s, target.data.role) < rankOf(s, mine.data.role)) throw new Refusal("ROLE_TOO_HIGH");
	if (target.data.role === s.ownerRole && role !== s.ownerRole) {
		const owners = (await currentLinks(ctx, { orgId: input.orgId })).filter((l) => l.data.role === s.ownerRole);
		if (owners.length <= 1) throw new Refusal("LAST_OWNER");
	}
	await setRole(ctx, target.id, role, `member:${me.id}`);
	await logActivity(ctx, input.orgId, { kind: "member", text: role === null ? "A colleague was removed" : `A colleague's role changed to ${role}`, by: `member:${me.id}`, byName: me.data.name, visibleToMember: true });
}

export const Contact = z.object({ orgId: z.string().min(1).max(40), message: z.string().trim().min(1).max(2000) });

/** "Contact the team": a message on the organisation's timeline, and a webhook so staff hear about it. */
export async function contactTeam(ctx: PluginContext, s: Settings, caller: Caller, input: z.infer<typeof Contact>) {
	const { person } = await membership(ctx, s, caller, input.orgId);
	if (!(await allow(ctx, "contact", person.id, s.contactLimit, 86_400))) throw new Refusal("RATE_LIMITED");
	await logActivity(ctx, input.orgId, { kind: "member", text: input.message, by: `member:${person.id}`, byName: person.data.name, visibleToMember: true });
	await audit(ctx, `member:${person.id}`, "member.contact", input.orgId);
	await emit(ctx, "crm.member.message", { orgId: input.orgId, personId: person.id, name: person.data.name, message: input.message });
}
