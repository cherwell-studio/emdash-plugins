import { createPluginRuntimeTestHost, type PluginRuntimeTestHost } from "@emdash-cms/plugin-test";
import { afterEach, describe, expect, it } from "vitest";

import { addDays, today } from "../src/model";

let host: PluginRuntimeTestHost | undefined;

afterEach(async () => {
	if (host) {
		// The call budget: no route or hook may need more host calls than a sandbox allows.
		const over = (await host.inspect.kv.list()).filter((e) => e.id.startsWith("kit:over:"));
		await host.dispose();
		host = undefined;
		expect(over.map((o) => o.id)).toEqual([]);
	}
});

const CRM_KEY = "crm-service-key-0123456789abcdef";
const STAFF = { id: "user_staff", email: "staff@example.com", name: "Sam Staff", role: 40, createdAt: "2026-01-01" };
const SERVICE = "https://example.com/_emdash/api/plugins/crm/service";
const ORG = { id: "org_1", name: "Hook Norton Brewery", status: "active" };

async function setup(extra: Record<string, unknown> = {}) {
	host = await createPluginRuntimeTestHost({ site: { name: "Example", url: "https://example.com" } });
	for (const [k, v] of Object.entries({ crmKey: CRM_KEY, ...extra })) await host.fixtures.plugin.setting(k, v);
	await host.actions.plugin.activate();
	return host;
}

/** Queue the CRM's answer to one service call, wrapped as EmDash wraps route answers. */
const crm = (h: PluginRuntimeTestHost, route: string, result: Record<string, unknown> = {}) => h.http.respond(`${SERVICE}/${route}`, new Response(JSON.stringify({ data: { ok: true, ...result } }), { headers: { "content-type": "application/json" } }));
const staff = (h: PluginRuntimeTestHost, route: string, body: unknown = {}) => h.transport.invokeRoute(route, body, { method: "POST", user: STAFF }) as Promise<Record<string, any>>;
const sentTo = (h: PluginRuntimeTestHost, route: string) => h.http.requests().filter((r) => r.url === `${SERVICE}/${route}`);
const bodyOf = (r: { body: Uint8Array }) => JSON.parse(new TextDecoder().decode(r.body));

/** A plan record stored through the host's plugin storage, without touching the CRM. */
const planRecord = (overrides: Record<string, unknown> = {}) => ({
	orgId: "org_1",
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
	nextReviewOn: addDays(today(), 10),
	lastReviewedOn: null,
	reviews: [],
	createdAt: "2026-01-01T00:00:00.000Z",
	updatedAt: "2026-01-01T00:00:00.000Z",
	...overrides,
});

describe("plans through the sandbox", () => {
	it("creates, reads, updates, reviews and lists a plan, and adds and removes goals, through the CRM's service routes", async () => {
		const h = await setup();
		await crm(h, "organisation", { organisation: ORG });
		await crm(h, "record");
		await crm(h, "activity");
		const { id } = await staff(h, "plans/create", {
			orgId: "org_1",
			age: 40,
			retireAge: 65,
			annualIncome: 100_000,
			annualExpenses: 60_000,
			annualSavings: 20_000,
			cash: 35_000,
			investments: 250_000,
			otherAssets: 300_000,
			debts: 150_000,
			debtRate: 4.5,
		});
		expect(id).toMatch(/^pln_/);
		const [lookup] = sentTo(h, "organisation");
		expect(lookup!.headers["x-crm-service-key"]).toBe(CRM_KEY);
		expect(bodyOf(lookup!)).toEqual({ id: "org_1" });

		const read = await staff(h, "plans/get", { id });
		expect(read.plan).toMatchObject({ id, clientName: "Hook Norton Brewery", status: "active", annualIncomeMinor: 10_000_000, debtRate: 4.5 });
		expect(read.analysis.findings.length).toBeGreaterThan(0);
		expect(read.retirement.years).toBe(25);

		await crm(h, "record");
		expect((await staff(h, "plans/update", { id, age: 41, cash: 50_000 })).plan).toMatchObject({ age: 41, cashMinor: 5_000_000, status: "active" });

		await crm(h, "record");
		await crm(h, "activity");
		expect(await staff(h, "plans/review", { id, reviewedOn: "2026-06-01", note: "Annual review" })).toEqual({ ok: true, nextReviewOn: "2027-06-01" });

		await crm(h, "record");
		const { id: goalId } = await staff(h, "goals/add", { id, name: "House deposit", target: 40_000, targetYear: 2030 });
		expect(goalId).toMatch(/^goal_/);
		await crm(h, "record");
		expect(await staff(h, "goals/remove", { id, goalId })).toEqual({ ok: true });

		const list = await staff(h, "plans/list", { q: "hook" });
		expect(list.plans.map((p: any) => p.id)).toEqual([id]);
		expect(sentTo(h, "record").map((r) => bodyOf(r).event)).toEqual(["wealth.plan.created", "wealth.plan.updated", "wealth.plan.reviewed", "wealth.goal.added", "wealth.goal.removed"]);
		expect(sentTo(h, "activity").map((r) => bodyOf(r).text)).toEqual([
			"Wealth plan created (active)",
			"Wealth plan reviewed: Annual review. Next review 2027-06-01.",
		]);
		const plans = await h.inspect.storage.list<Record<string, unknown>>("plans");
		expect(plans[0]!.data).toMatchObject({ status: "active", age: 41, lastReviewedOn: "2026-06-01", goals: [], reviews: [{ reviewedOn: "2026-06-01", note: "Annual review" }] });
	});

	it("refuses a client the CRM doesn't have, a missing plan and bad input", async () => {
		const h = await setup();
		await crm(h, "organisation", { organisation: null });
		expect(await staff(h, "plans/create", { orgId: "org_x", age: 40, retireAge: 65, annualIncome: 1, annualExpenses: 1, annualSavings: 1, cash: 1, investments: 1, otherAssets: 1, debts: 0, debtRate: 0 })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await staff(h, "plans/get", { id: "pln_x" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await staff(h, "plans/list", { limit: 0 })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
	});

	it("draws valid Block Kit pages and a widget, and finds a CRM client from the admin", async () => {
		const h = await setup();
		await h.fixtures.plugin.storage("plans", "pln_seed", planRecord());
		const dashboard = JSON.stringify(await h.admin.loadPage("/dashboard", { user: STAFF }));
		expect(dashboard).toContain("Wealth dashboard");
		expect(dashboard).toContain("Hook Norton Brewery");
		expect(dashboard).toContain("Due within 30 days");
		expect(JSON.stringify(await h.admin.loadPage("/plans", { user: STAFF }))).toContain("Financial plans");
		expect(JSON.stringify(await h.admin.loadWidget("overview", { user: STAFF }))).toContain("Active clients");
		const opened = JSON.stringify(await h.admin.submit("/plans", "open_plan", { planId: "pln_seed" }, { user: STAFF }));
		expect(opened).toContain("Projection");
		expect(opened).toContain("Surplus at retirement");

		await crm(h, "organisations", { organisations: [{ id: "org_1", name: "Hook Norton Brewery", status: "active" }], cursor: null });
		expect(JSON.stringify(await h.admin.submit("/plans", "find_org", { q: "hook" }, { user: STAFF }))).toContain("Hook Norton Brewery");
	});
});
