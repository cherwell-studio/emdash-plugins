import { EDITOR, type TestContext, type TestContextOptions, callRoute, createTestContext, runHook } from "@cherwell/emdash-kit/testing";
import { afterEach, expect } from "vitest";

import plugin from "../../src/plugin";

export { EDITOR, plugin };
export const dir = new URL("../..", import.meta.url).pathname;
export const CRM_KEY = "crm-service-key-0123456789abcdef";
export const BUDGET = 28;

// ── A fake CRM ─────────────────────────────────────────────────────────────

export interface FakeOrg {
	id: string;
	name: string;
	status: string;
	plans: Record<string, string>;
	renewals?: Record<string, string>;
}
export interface FakeLink {
	orgId: string;
	personId: string;
	role: string;
	primary: boolean;
}

/**
 * The CRM's service API (docs/crm-service.md) answered from memory, for `createTestContext({ fetch })`.
 * Answers are wrapped as EmDash wraps route answers (`{ data: result }`). Set `down` to make every call fail
 * as a network error would, or `refuse` to answer every call with that error code.
 */
export function fakeCrm(key = CRM_KEY) {
	const orgs = new Map<string, FakeOrg>();
	const people = new Map<string, { id: string; name: string; email: string }>();
	const links: FakeLink[] = [];
	const activities: Array<Record<string, any>> = [];
	const records: Array<Record<string, any>> = [];
	const updates: Array<Record<string, any>> = [];
	const calls: string[] = [];
	const config = { roles: {}, order: [], ownerRole: "owner", billingRole: "billing", notifyPermission: "notify", contactRole: "contact", timeZone: "UTC" };
	let n = 0;
	const crm = {
		key,
		orgs,
		people,
		links,
		activities,
		records,
		updates,
		calls,
		config,
		down: false,
		refuse: null as string | null,
		/** Answer the next calls to this route with an error, once each. */
		failNext: new Map<string, string>(),
		addOrg(name: string, status = "prospect") {
			const id = `org_${++n}`;
			orgs.set(id, { id, name, status, plans: {} });
			return id;
		},
		addPerson(name: string, email: string, orgId?: string, role = "owner", primary = true) {
			const id = `per_${++n}`;
			people.set(id, { id, name, email });
			if (orgId) links.push({ orgId, personId: id, role, primary });
			return id;
		},
		answer(route: string, body: Record<string, any>): Record<string, unknown> {
			switch (route) {
				case "config":
					return config;
				case "person":
					return { person: (body.id ? people.get(body.id) : [...people.values()].find((p) => p.email === body.email)) ?? null, links: [] };
				case "organisation": {
					const org = orgs.get(body.id) ?? null;
					const members = body.people && org ? links.filter((l) => l.orgId === org.id).map((l) => ({ personId: l.personId, name: people.get(l.personId)!.name, email: people.get(l.personId)!.email, role: l.role, perms: [], jobTitle: null, primary: l.primary })) : undefined;
					return { organisation: org ? { ...org, email: null, phone: null, website: null, address: null, entries: [], notifyEmails: [] } : null, ...(members ? { people: members } : {}) };
				}
				case "organisations": {
					const q = String(body.q ?? "").toLowerCase();
					return { organisations: [...orgs.values()].filter((o) => o.name.toLowerCase().startsWith(q)).map((o) => ({ id: o.id, name: o.name, status: o.status })), cursor: null };
				}
				case "organisation/update": {
					const org = orgs.get(body.id);
					if (!org) return { ok: false, error: "NOT_FOUND" };
					updates.push(body);
					if (body.plans) org.plans = body.plans;
					if (body.renewals) org.renewals = body.renewals;
					if (body.status && (!body.statusFrom || body.statusFrom.includes(org.status))) org.status = body.status;
					return { status: org.status };
				}
				case "activity":
					activities.push(body);
					return {};
				case "record":
					if (String(body.event ?? "").startsWith("crm.")) return { ok: false, error: "INVALID_INPUT" };
					records.push(body);
					return {};
			}
			return { ok: false, error: "NOT_FOUND" };
		},
		fetch: async (url: string, init?: RequestInit) => {
			const route = url.replace(/^.*\/_emdash\/api\/plugins\/crm\/service\//, "");
			calls.push(route);
			if (crm.down) throw new TypeError("fetch failed");
			const headers = (init?.headers ?? {}) as Record<string, string>;
			const body = JSON.parse(String(init?.body ?? "{}"));
			const once = crm.failNext.get(route);
			if (once) crm.failNext.delete(route);
			const result = once || crm.refuse ? { ok: false, error: once ?? crm.refuse } : headers["x-crm-service-key"] !== key ? { ok: false, error: "SERVICE_KEY" } : crm.answer(route, body);
			return new Response(JSON.stringify({ data: "ok" in result ? result : { ok: true, ...result } }), { headers: { "content-type": "application/json" } });
		},
	};
	return crm;
}
export type FakeCrm = ReturnType<typeof fakeCrm>;

// ── Contexts ───────────────────────────────────────────────────────────────

const open: TestContext[] = [];

/** Every test fails if any invocation went over the call budget, as in the sandbox tests. */
afterEach(() => {
	const over = open.flatMap((t) => t.kv.keys("kit:over:"));
	open.length = 0;
	expect(over).toEqual([]);
});

export type Setup = TestContext & { crm: FakeCrm };

export async function setup(settings: Record<string, unknown> = {}, opts: Omit<TestContextOptions, "dir" | "settings"> & { crm?: FakeCrm; network?: boolean } = {}): Promise<Setup> {
	const crm = opts.crm ?? fakeCrm();
	const t = createTestContext({ dir, settings: { crmKey: CRM_KEY, plans: "bronze,silver,gold", ...settings }, ...(opts.network === false ? {} : { fetch: crm.fetch }), ...opts });
	open.push(t);
	await runHook(t, plugin, "plugin:activate");
	t.calls.reset();
	return Object.assign(t, { crm });
}

/** An organisation in the fake CRM with an owner, as the CRM's own admin would make one. */
export function orgWithOwner(t: Setup, name = "Hook Norton Brewery", owner = "sam@hooky.example") {
	const id = t.crm.addOrg(name);
	t.crm.addPerson(owner.split("@")[0]!.replace(/^./, (c) => c.toUpperCase()), owner, id);
	return id;
}

/** A staff route as an editor, unless another user is given. */
export const staff = (t: TestContext, route: string, input: unknown = {}, user: { id: string; email?: string; name?: string; role?: number } | null = EDITOR) => callRoute(t, plugin, route, input, user ? { user } : {});

/** The Block Kit admin route. */
export const admin = (t: TestContext, interaction: Record<string, unknown>) => callRoute(t, plugin, "admin", interaction, { user: EDITOR });
export const page = (t: TestContext, p: string) => admin(t, { type: "page_load", page: p });
export const submit = (t: TestContext, action_id: string, values: Record<string, unknown> = {}) => admin(t, { type: "form_submit", action_id, values });
export const click = (t: TestContext, action_id: string, value?: unknown) => admin(t, { type: "block_action", action_id, value });

/** All the text in a Block Kit view, for asserting what it shows. */
export const text = (v: unknown) => JSON.stringify(v);

/** Count host calls made by one call. */
export async function measured<T>(t: TestContext, fn: () => Promise<T>): Promise<{ result: T; calls: number }> {
	t.calls.reset();
	const result = await fn();
	return { result, calls: t.calls.count };
}

export const rows = <T = Record<string, any>>(t: TestContext, col: string) => t.storage[col]!.all() as Array<{ id: string; data: T }>;
export const terms = (t: TestContext) => rows<any>(t, "memberships").map((m) => ({ id: m.id, ...m.data }));

export const runCron = (t: TestContext, name: "minute" | "hourly" | "daily") => runHook(t, plugin, "cron", { name });
