import { fileURLToPath } from "node:url";

import { EDITOR, type TestContext, type TestContextOptions, callRoute, createTestContext } from "@cherwell/emdash-kit/testing";
import { afterEach, expect } from "vitest";

import plugin from "../../src/plugin";

export { EDITOR, plugin };
export const dir = fileURLToPath(new URL("../..", import.meta.url));
export const CRM_KEY = "crm-service-key-0123456789abcdef";
export const BUDGET = 28;

// ── A fake CRM service ─────────────────────────────────────────────────────

export interface FakeOrg {
	id: string;
	name: string;
	status: string;
}

/** The CRM's service routes Wealth uses, answered from memory for `createTestContext({ fetch })`. */
export function fakeCrm(key = CRM_KEY) {
	const orgs = new Map<string, FakeOrg>();
	const activities: Array<Record<string, any>> = [];
	const records: Array<Record<string, any>> = [];
	const calls: string[] = [];
	let n = 0;
	const crm = {
		key,
		orgs,
		activities,
		records,
		calls,
		down: false,
		refuse: null as string | null,
		/** Answer the next call to this route with an error, once. */
		failNext: new Map<string, string>(),
		addOrg(name: string, status = "active") {
			const id = `org_${++n}`;
			orgs.set(id, { id, name, status });
			return id;
		},
		answer(route: string, body: Record<string, any>): Record<string, unknown> {
			switch (route) {
				case "organisation":
					return { organisation: orgs.get(body.id) ?? null };
				case "organisations": {
					const q = String(body.q ?? "").toLowerCase();
					return { organisations: [...orgs.values()].filter((o) => o.name.toLowerCase().startsWith(q)).map((o) => ({ id: o.id, name: o.name, status: o.status })), cursor: null };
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

afterEach(() => {
	const over = open.flatMap((t) => t.kv.keys("kit:over:"));
	open.length = 0;
	expect(over).toEqual([]);
});

export type Setup = TestContext & { crm: FakeCrm };

export async function setup(settings: Record<string, unknown> = {}, opts: Omit<TestContextOptions, "dir" | "settings"> & { crm?: FakeCrm } = {}): Promise<Setup> {
	const crm = opts.crm ?? fakeCrm();
	const t = createTestContext({ dir, settings: { crmKey: CRM_KEY, ...settings }, fetch: crm.fetch, ...opts });
	open.push(t);
	return Object.assign(t, { crm });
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

/** Build a full create payload from a few overrides. */
export const planInput = (orgId: string, overrides: Record<string, unknown> = {}) => ({
	orgId,
	age: 40,
	retireAge: 65,
	annualIncome: 100_000,
	annualExpenses: 60_000,
	annualSavings: 20_000,
	cash: 35_000,
	investments: 250_000,
	otherAssets: 300_000,
	debts: 150_000,
	debtRate: 4,
	...overrides,
});

/** Store a plan directly, for tests about views and checks. */
export async function seedPlan(t: Setup, overrides: Record<string, unknown> = {}, id = "pln_test") {
	const orgId = t.crm.addOrg(String(overrides.clientName ?? "Hook Norton Brewery"));
	const now = "2026-06-15T09:00:00.000Z";
	const plan = {
		orgId,
		clientName: "Hook Norton Brewery",
		clientNameKey: "hook norton brewery",
		status: "active",
		age: 40,
		retireAge: 65,
		annualIncomeMinor: 15_000_000,
		annualExpensesMinor: 6_000_000,
		annualSavingsMinor: 4_000_000,
		cashMinor: 4_000_000,
		investmentsMinor: 50_000_000,
		otherAssetsMinor: 30_000_000,
		debtsMinor: 0,
		debtRate: 0,
		goals: [],
		nextReviewOn: "2027-06-15",
		lastReviewedOn: null,
		reviews: [],
		createdAt: now,
		updatedAt: now,
		...overrides,
	};
	plan.clientNameKey = String(plan.clientName).toLowerCase();
	await t.storage.plans!.put(id, plan);
	return { id, orgId, plan };
}
