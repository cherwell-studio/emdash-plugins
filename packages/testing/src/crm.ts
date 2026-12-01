/**
 * A fake CRM service API (emdash-plugins/docs/crm-service.md), answering
 * `POST {site}/_emdash/api/plugins/crm/service/<route>` from memory. Give
 * `crm.fetch` to `createTestContext({ fetch })` and a plugin built on the
 * CRM (claims, members) talks to it as it would to the real one: the same
 * key header, the same `{ data: { ok, ... } }` answers and the same refusals
 * (SERVICE_KEY, NOT_FOUND, ENTRY_TAKEN, LAST_OWNER, ROLE_UNKNOWN, ALREADY_MEMBER).
 *
 *   import { fakeCrm } from "@cherwell/emdash-testing/crm";
 */

export const CRM_KEY = "crm-service-key-0123456789";
const HEADER = "x-crm-service-key";
const ENTRY = /^[a-z][a-z0-9_]*:[A-Za-z0-9_-]{1,64}$/;

export type OrgStatus = "prospect" | "active" | "lapsed" | "archived";

export interface FakeOrg {
	id: string;
	name: string;
	status: OrgStatus;
	email: string | null;
	phone: string | null;
	website: string | null;
	address: Record<string, string> | null;
	entries: string[];
	notifyEmails: string[];
	plans: Record<string, string>;
	renewals: Record<string, string>;
}
export interface FakePerson {
	id: string;
	name: string;
	email: string;
}
export interface FakeLink {
	orgId: string;
	personId: string;
	role: string;
	jobTitle: string | null;
	primary: boolean;
	/** Set when the place ended. */
	ended: boolean;
}
export interface FakeActivity {
	orgId: string;
	kind: string;
	text: string;
	by: string | null;
	byName: string | null;
	visibleToMember: boolean;
	at: string;
}
export interface FakeRecord {
	actor: string;
	action: string;
	target: string;
	before?: unknown;
	after?: unknown;
	event?: string;
	data?: Record<string, unknown>;
}

export const DEFAULT_ROLES: Record<string, string[]> = {
	owner: ["*"],
	manager: ["profile.update", "organisation.update", "entries.update", "people.invite", "membership.view", "report.view", "notify"],
	billing: ["profile.update", "membership.view", "billing.view"],
	contact: ["profile.update", "report.view"],
};
const BASE_PERMISSIONS = ["profile.update", "organisation.update", "entries.update", "people.invite", "people.manage", "membership.view", "billing.view", "report.view", "notify"];

export interface FakeCrmOptions {
	key?: string;
	site?: string;
	roles?: Record<string, string[]>;
	ownerRole?: string;
	billingRole?: string;
	notifyPermission?: string;
	contactRole?: string;
}

class Refused extends Error {
	constructor(readonly code: string) {
		super(code);
	}
}

export function fakeCrm(opts: FakeCrmOptions = {}) {
	const key = opts.key ?? CRM_KEY;
	const prefix = `${(opts.site ?? "https://example.com").replace(/\/$/, "")}/_emdash/api/plugins/crm/service/`;
	const roles = opts.roles ?? DEFAULT_ROLES;
	const ownerRole = opts.ownerRole ?? "owner";
	const notifyPermission = opts.notifyPermission ?? "notify";
	const orgs = new Map<string, FakeOrg>();
	const people = new Map<string, FakePerson>();
	const links: FakeLink[] = [];
	const activities: FakeActivity[] = [];
	const records: FakeRecord[] = [];
	const calls: Array<{ route: string; body: any }> = [];
	let seq = 0;
	let down = false;
	/** One-shot refusals by route, for testing how a caller passes them on. */
	const refusals = new Map<string, string>();

	const permsFor = (role: string) => {
		const p = roles[role] ?? [];
		return p.includes("*") ? [...new Set([...BASE_PERMISSIONS, ...Object.values(roles).flat().filter((x) => x !== "*")])] : p;
	};
	const current = (where: { orgId?: string; personId?: string }) => links.filter((l) => !l.ended && (!where.orgId || l.orgId === where.orgId) && (!where.personId || l.personId === where.personId));
	const ownerOf = (entry: string) => [...orgs.values()].find((o) => o.entries.includes(entry))?.id ?? null;
	const byEmail = (email: string) => [...people.values()].find((p) => p.email === email.trim().toLowerCase()) ?? null;
	const actor = (b: any) => {
		if (typeof b.actor !== "string" || !b.actor || b.actor.length > 80) throw new Refused("INVALID_INPUT");
	};
	const orgOut = (o: FakeOrg) => structuredClone(o);

	const api = {
		orgs,
		people,
		links,
		activities,
		records,
		calls,
		key,
		/** Answers every call with UNAVAILABLE-making junk while true. */
		set down(v: boolean) {
			down = v;
		},
		addOrg(o: Partial<FakeOrg> & { name: string }): string {
			const id = o.id ?? `org_${++seq}`;
			orgs.set(id, { id, status: "active", email: null, phone: null, website: null, address: null, entries: [], notifyEmails: [], plans: {}, renewals: {}, ...o });
			return id;
		},
		addPerson(email: string, name = email.split("@")[0]!): string {
			const found = byEmail(email);
			if (found) return found.id;
			const id = `per_${++seq}`;
			people.set(id, { id, name, email: email.toLowerCase() });
			return id;
		},
		link(orgId: string, personId: string, role: string, extra: Partial<FakeLink> = {}) {
			links.push({ orgId, personId, role, jobTitle: null, primary: false, ended: false, ...extra });
		},
		/** An organisation with one primary owner. */
		orgWithOwner(name: string, ownerEmail: string, extra: Partial<FakeOrg> = {}, ownerName = "Sam"): string {
			const id = api.addOrg({ name, ...extra });
			api.link(id, api.addPerson(ownerEmail, ownerName), ownerRole, { primary: true });
			return id;
		},
		roleOf(orgId: string, email: string) {
			const p = byEmail(email);
			return p ? (current({ orgId, personId: p.id })[0]?.role ?? null) : null;
		},
		routes: () => calls.map((c) => c.route),
		/** Refuse the next call to `route` with `code`. */
		refuseNext(route: string, code: string) {
			refusals.set(route, code);
		},

		answer(route: string, b: any): object {
			switch (route) {
				case "config":
					return { roles: Object.fromEntries(Object.keys(roles).map((r) => [r, permsFor(r)])), order: Object.keys(roles), ownerRole, billingRole: opts.billingRole ?? "billing", notifyPermission, contactRole: opts.contactRole ?? "contact", timeZone: "UTC" };
				case "person": {
					const p = typeof b.email === "string" ? byEmail(b.email) : typeof b.id === "string" ? (people.get(b.id) ?? null) : null;
					if (!p) return { person: null, links: [] };
					return {
						person: { ...p },
						links: current({ personId: p.id })
							.filter((l) => orgs.has(l.orgId) && orgs.get(l.orgId)!.status !== "archived")
							.map((l) => {
								const o = orgs.get(l.orgId)!;
								const link = { orgId: l.orgId, orgName: o.name, orgStatus: o.status, role: l.role, perms: permsFor(l.role), jobTitle: l.jobTitle, primary: l.primary };
								return b.withOrgs ? { ...link, entries: [...o.entries], plans: { ...o.plans }, renewals: { ...o.renewals }, notifyEmails: [...o.notifyEmails] } : link;
							}),
					};
				}
				case "organisation": {
					const o = orgs.get(b.id);
					if (!o) return { organisation: null };
					if (!b.people) return { organisation: orgOut(o) };
					return {
						organisation: orgOut(o),
						people: current({ orgId: o.id }).map((l) => ({ personId: l.personId, name: people.get(l.personId)?.name ?? "", email: people.get(l.personId)?.email ?? "", role: l.role, perms: permsFor(l.role), jobTitle: l.jobTitle, primary: l.primary })),
					};
				}
				case "entry-owner": {
					if (!ENTRY.test(String(b.entry))) throw new Refused("INVALID_INPUT");
					const orgId = ownerOf(b.entry);
					return { orgId, status: orgId ? orgs.get(orgId)!.status : null };
				}
				case "timeline": {
					const limit = b.limit ?? 30;
					if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Refused("INVALID_INPUT");
					const memberOnly = b.memberOnly ?? true;
					const items = activities.filter((a) => a.orgId === b.orgId && (!memberOnly || a.visibleToMember)).reverse();
					return { items: items.slice(0, limit).map((a) => ({ kind: a.kind, text: a.text, byName: a.byName, at: a.at })) };
				}
				case "organisations":
					return { organisations: [...orgs.values()].filter((o) => !b.q || o.name.toLowerCase().startsWith(String(b.q).toLowerCase())).map((o) => ({ id: o.id, name: o.name, status: o.status })), cursor: null };
				case "organisation/create": {
					actor(b);
					const entries: string[] = b.entries ?? [];
					if (entries.some((e) => ownerOf(e))) throw new Refused("ENTRY_TAKEN");
					return { id: api.addOrg({ name: b.name, status: "prospect", entries }) };
				}
				case "organisation/update": {
					actor(b);
					const o = orgs.get(b.id);
					if (!o) throw new Refused("NOT_FOUND");
					const added = ((b.addEntries ?? []) as string[]).filter((e) => !o.entries.includes(e));
					if (added.some((e) => ownerOf(e))) throw new Refused("ENTRY_TAKEN");
					if (b.website !== undefined && b.website !== "" && !/^https?:\/\/[^\s]+$/i.test(b.website)) throw new Refused("INVALID_INPUT");
					for (const k of ["email", "phone", "website"] as const) if (b[k] !== undefined) o[k] = b[k] || null;
					if (b.notifyEmails) o.notifyEmails = b.notifyEmails.map((x: string) => x.toLowerCase());
					if (b.plans) o.plans = b.plans;
					if (b.renewals) o.renewals = b.renewals;
					o.entries.push(...added);
					if (b.status && (!b.statusFrom || b.statusFrom.includes(o.status))) o.status = b.status;
					return { status: o.status };
				}
				case "person/ensure": {
					actor(b);
					const found = byEmail(b.email);
					if (found) return { id: found.id, created: false };
					return { id: api.addPerson(b.email, b.name || String(b.email).split("@")[0]), created: true };
				}
				case "link": {
					actor(b);
					if (b.role !== null && !(b.role in roles)) throw new Refused("ROLE_UNKNOWN");
					if (!orgs.has(b.orgId)) throw new Refused("NOT_FOUND");
					const l = current({ orgId: b.orgId, personId: b.personId })[0];
					if (!l) {
						if (b.role === null || !people.has(b.personId)) throw new Refused("NOT_FOUND");
						const primary = b.primary === "ifNone" ? !current({ orgId: b.orgId }).some((x) => x.primary) : (b.primary ?? false);
						api.link(b.orgId, b.personId, b.role, { jobTitle: b.jobTitle ?? null, primary });
						return {};
					}
					if (b.mode === "add") throw new Refused("ALREADY_MEMBER");
					if (b.role === l.role) return {};
					if (l.role === ownerRole && current({ orgId: b.orgId }).filter((x) => x.role === ownerRole).length <= 1) throw new Refused("LAST_OWNER");
					if (b.role === null) {
						l.ended = true;
						l.primary = false;
					} else l.role = b.role;
					return {};
				}
				case "activity": {
					if (!["note", "call", "email", "meeting", "system", "member"].includes(b.kind) || typeof b.text !== "string" || !b.text.trim() || b.text.length > 4000 || (b.by !== null && String(b.by).length > 80)) throw new Refused("INVALID_INPUT");
					if (!orgs.has(b.orgId)) throw new Refused("NOT_FOUND");
					activities.push({ orgId: b.orgId, kind: b.kind, text: b.text, by: b.by, byName: b.byName ?? null, visibleToMember: b.visibleToMember ?? false, at: new Date(Date.UTC(2026, 0, 1, 0, 0, activities.length)).toISOString() });
					return {};
				}
				case "record": {
					actor(b);
					if (!/^[a-z][a-z0-9_.]{0,79}$/.test(b.action) || (b.event && (String(b.event).startsWith("crm.") || !/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/.test(b.event)))) throw new Refused("INVALID_INPUT");
					records.push(structuredClone(b));
					return {};
				}
			}
			throw new Refused("NOT_FOUND");
		},

		/** For `createTestContext({ fetch })`. */
		async fetch(url: string, init?: RequestInit): Promise<Response> {
			if (down) throw new Error("CRM down");
			if (!url.startsWith(prefix)) return new Response("Not found", { status: 404 });
			const route = url.slice(prefix.length);
			const body = JSON.parse(String(init?.body ?? "{}"));
			calls.push({ route, body });
			const given = (init?.headers as Record<string, string> | undefined)?.[HEADER];
			let data: object;
			if (!key || given !== key) data = { ok: false, error: "SERVICE_KEY" };
			else if (refusals.has(route)) {
				data = { ok: false, error: refusals.get(route)! };
				refusals.delete(route);
			} else {
				try {
					data = { ok: true, ...api.answer(route, body) };
				} catch (e) {
					if (!(e instanceof Refused)) throw e;
					data = { ok: false, error: e.code };
				}
			}
			return Response.json({ data });
		},
	};
	return api;
}

export type FakeCrm = ReturnType<typeof fakeCrm>;
