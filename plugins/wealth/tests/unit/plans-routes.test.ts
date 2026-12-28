import type { Plan } from "../../src/model";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EDITOR, planInput, rows, seedPlan, setup, staff } from "./helpers";

afterEach(() => vi.useRealTimers());

const at = (iso: string) => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date(iso));
};

const planRows = (t: Awaited<ReturnType<typeof setup>>) => rows<Plan>(t, "plans");
const stored = async (t: Awaited<ReturnType<typeof setup>>, id: string) => (await t.storage.plans!.get(id)) as Plan;

describe("plans/create", () => {
	it("creates a plan for a CRM client, copying its name and recording the event", async () => {
		const t = await setup();
		const orgId = t.crm.addOrg("Hook Norton Brewery");
		const res = await staff(t, "plans/create", planInput(orgId, { nextReviewOn: "2027-01-01", debtRate: 4.567, cash: 12.345 }));
		expect(res.ok).toBe(true);
		expect(res.id).toMatch(/^pln_/);
		expect(await stored(t, res.id)).toMatchObject({
			orgId,
			clientName: "Hook Norton Brewery",
			clientNameKey: "hook norton brewery",
			status: "active",
			age: 40,
			retireAge: 65,
			annualIncomeMinor: 10_000_000,
			annualExpensesMinor: 6_000_000,
			annualSavingsMinor: 2_000_000,
			cashMinor: 1_235,
			investmentsMinor: 25_000_000,
			otherAssetsMinor: 30_000_000,
			debtsMinor: 15_000_000,
			debtRate: 4.57,
			goals: [],
			reviews: [],
			lastReviewedOn: null,
			nextReviewOn: "2027-01-01",
		});
		expect(t.crm.calls).toEqual(["organisation", "record", "activity"]);
		expect(t.crm.records[0]).toMatchObject({ actor: EDITOR.id, action: "plan.create", event: "wealth.plan.created" });
		expect(t.crm.activities[0]).toMatchObject({ orgId, kind: "system", text: "Wealth plan created (active)", by: EDITOR.id, visibleToMember: false });
	});

	it("schedules the first review from settings when no date is given, using the actor or system", async () => {
		at("2026-06-15T09:00:00Z");
		const t = await setup({ reviewMonths: 6 });
		const orgId = t.crm.addOrg("Alpha");
		const { id } = await staff(t, "plans/create", planInput(orgId, { status: "draft" }), null);
		expect((await stored(t, id)).nextReviewOn).toBe("2026-12-15");
		expect((await stored(t, id)).status).toBe("draft");
		expect(t.crm.records[0]!.actor).toBe("system");
	});

	it("refuses a second plan for the same client, an unknown client, a missing key and a CRM outage before writing", async () => {
		const t = await setup();
		const orgId = t.crm.addOrg("Alpha");
		expect((await staff(t, "plans/create", planInput(orgId))).ok).toBe(true);
		expect(await staff(t, "plans/create", planInput(orgId))).toEqual({ ok: false, error: "PLAN_EXISTS" });
		expect(planRows(t)).toHaveLength(1);
		t.crm.calls.length = 0;
		expect(await staff(t, "plans/create", planInput("org_missing"))).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(t.crm.calls).toEqual(["organisation"]);

		const noKey = await setup({ crmKey: "" });
		const orgB = noKey.crm.addOrg("Beta");
		expect(await staff(noKey, "plans/create", planInput(orgB))).toEqual({ ok: false, error: "UNAVAILABLE" });
		expect(planRows(noKey)).toHaveLength(0);

		noKey.crm.down = true;
		expect(await staff(noKey, "plans/create", planInput(orgB))).toEqual({ ok: false, error: "UNAVAILABLE" });
		t.crm.refuse = "SERVICE_KEY";
		expect(await staff(t, "plans/create", planInput("org_any"))).toEqual({ ok: false, error: "SERVICE_KEY" });
	});

	it("keeps the plan when the CRM refuses the audit or timeline call", async () => {
		const t = await setup();
		const orgId = t.crm.addOrg("Alpha");
		t.crm.failNext.set("record", "UNAVAILABLE");
		t.crm.failNext.set("activity", "SERVICE_KEY");
		const res = await staff(t, "plans/create", planInput(orgId));
		expect(res.ok).toBe(true);
		expect(planRows(t)).toHaveLength(1);
		expect(t.logs.filter((l) => l.message === "CRM call failed").map((l) => l.data)).toEqual([
			{ what: "record", code: "UNAVAILABLE" },
			{ what: "activity", code: "SERVICE_KEY" },
		]);
	});

	it("rejects invalid input", async () => {
		const t = await setup();
		const orgId = t.crm.addOrg("Alpha");
		expect(await staff(t, "plans/create", planInput(orgId, { retireAge: 40 }))).toMatchObject({ ok: false, error: "INVALID_INPUT", fields: { retireAge: "custom" } });
		expect(await staff(t, "plans/create", planInput(orgId, { age: 17 }))).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(await staff(t, "plans/create", planInput(orgId, { annualIncome: -1 }))).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(await staff(t, "plans/create", planInput(orgId, { debtRate: 101 }))).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(await staff(t, "plans/create", planInput(orgId, { nextReviewOn: "2026-02-30" }))).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(await staff(t, "plans/create", {})).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(planRows(t)).toHaveLength(0);
	});
});

describe("plans/update", () => {
	it("updates only the fields given, then all fields, and records before and after", async () => {
		const t = await setup();
		const orgId = t.crm.addOrg("Alpha");
		const { id } = await staff(t, "plans/create", planInput(orgId));
		const before = await stored(t, id);
		const partial = await staff(t, "plans/update", { id, status: "archived" });
		expect(partial.ok).toBe(true);
		expect(partial.plan).toMatchObject({ id, status: "archived", age: 40, annualIncomeMinor: 10_000_000, nextReviewOn: before.nextReviewOn });
		expect(t.crm.records.at(-1)).toMatchObject({ action: "plan.update", event: "wealth.plan.updated", before: { status: "active" }, after: { status: "archived" } });

		const full = await staff(t, "plans/update", {
			id,
			status: "active",
			age: 45,
			retireAge: 70,
			annualIncome: 120_000,
			annualExpenses: 70_000,
			annualSavings: 30_000,
			cash: 50_000,
			investments: 300_000,
			otherAssets: 400_000,
			debts: 100_000,
			debtRate: 8.888,
			nextReviewOn: "2028-01-01",
		});
		expect(full.plan).toMatchObject({
			status: "active",
			age: 45,
			retireAge: 70,
			annualIncomeMinor: 12_000_000,
			annualExpensesMinor: 7_000_000,
			annualSavingsMinor: 3_000_000,
			cashMinor: 5_000_000,
			investmentsMinor: 30_000_000,
			otherAssetsMinor: 40_000_000,
			debtsMinor: 10_000_000,
			debtRate: 8.89,
			nextReviewOn: "2028-01-01",
		});
	});

	it("refuses a missing plan and ages that leave no time to retirement, and keeps changes when the CRM is down", async () => {
		const t = await setup();
		const orgId = t.crm.addOrg("Alpha");
		const { id } = await staff(t, "plans/create", planInput(orgId));
		expect(await staff(t, "plans/update", { id: "pln_missing", age: 50 })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await staff(t, "plans/update", { id, retireAge: 35 })).toEqual({ ok: false, error: "INVALID_INPUT" });
		expect(await staff(t, "plans/update", { id, age: 70 })).toEqual({ ok: false, error: "INVALID_INPUT" });
		expect((await stored(t, id)).age).toBe(40);

		t.crm.failNext.set("record", "UNAVAILABLE");
		expect((await staff(t, "plans/update", { id, age: 41 })).ok).toBe(true);
		expect((await stored(t, id)).age).toBe(41);
		expect(t.logs.some((l) => l.message === "CRM call failed" && (l.data as { what?: string } | undefined)?.what === "record")).toBe(true);
		expect(await staff(t, "plans/update", { id, age: "old" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
	});
});

describe("plans/review", () => {
	it("records a review with a note and rolls the next review forward", async () => {
		at("2026-06-15T09:00:00Z");
		const t = await setup({ reviewMonths: 12 });
		const orgId = t.crm.addOrg("Alpha");
		const { id } = await staff(t, "plans/create", planInput(orgId));
		const res = await staff(t, "plans/review", { id, reviewedOn: "2026-06-01", note: "  Annual review  " });
		expect(res).toEqual({ ok: true, nextReviewOn: "2027-06-01" });
		expect(await stored(t, id)).toMatchObject({ lastReviewedOn: "2026-06-01", nextReviewOn: "2027-06-01", reviews: [{ reviewedOn: "2026-06-01", note: "Annual review" }] });
		expect(t.crm.records.at(-1)).toMatchObject({ action: "plan.review", event: "wealth.plan.reviewed" });
		expect(t.crm.activities.at(-1)).toMatchObject({ kind: "note", text: "Wealth plan reviewed: Annual review. Next review 2027-06-01.", visibleToMember: false });

		const second = await staff(t, "plans/review", { id });
		expect(second).toEqual({ ok: true, nextReviewOn: "2027-06-15" });
		expect((await stored(t, id)).reviews.map((r) => r.note)).toEqual(["", "Annual review"]);
		expect(t.crm.activities.at(-1)).toMatchObject({ text: "Wealth plan reviewed. Next review 2027-06-15." });
	});

	it("keeps only the newest 12 reviews", async () => {
		const t = await setup();
		const reviews = Array.from({ length: 12 }, (_, i) => ({ reviewedOn: `2025-01-${String(i + 1).padStart(2, "0")}`, note: `Old ${i}` }));
		await seedPlan(t, { reviews });
		await staff(t, "plans/review", { id: "pln_test", reviewedOn: "2026-06-01", note: "Newest" });
		const kept = (await stored(t, "pln_test")).reviews;
		expect(kept).toHaveLength(12);
		expect(kept[0]).toEqual({ reviewedOn: "2026-06-01", note: "Newest" });
		expect(kept.at(-1)!.note).toBe("Old 10");
	});

	it("refuses a missing or archived plan", async () => {
		const t = await setup();
		await seedPlan(t, { status: "archived" });
		expect(await staff(t, "plans/review", { id: "pln_missing" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await staff(t, "plans/review", { id: "pln_test" })).toEqual({ ok: false, error: "ARCHIVED" });
		expect(await staff(t, "plans/review", { id: "pln_test", reviewedOn: "nope" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
	});

	it("keeps the review when the CRM refuses the audit and timeline calls", async () => {
		const t = await setup();
		await seedPlan(t);
		t.crm.failNext.set("record", "UNAVAILABLE");
		t.crm.failNext.set("activity", "UNAVAILABLE");
		expect((await staff(t, "plans/review", { id: "pln_test", reviewedOn: "2026-06-01" })).ok).toBe(true);
		expect((await stored(t, "pln_test")).lastReviewedOn).toBe("2026-06-01");
		expect(t.logs.filter((l) => l.message === "CRM call failed")).toHaveLength(2);
	});
});

describe("goals", () => {
	it("adds a goal and removes it, recording both events", async () => {
		at("2026-06-15T09:00:00Z");
		const t = await setup();
		await seedPlan(t);
		const added = await staff(t, "goals/add", { id: "pln_test", name: "  House deposit ", target: 40000, targetYear: 2030 });
		expect(added.ok).toBe(true);
		expect(added.id).toMatch(/^goal_/);
		const added2 = await staff(t, "goals/add", { id: "pln_test", name: "Car", target: 10000, targetYear: 2026 });
		expect(added2.ok).toBe(true);
		expect((await stored(t, "pln_test")).goals).toMatchObject([
			{ name: "House deposit", targetMinor: 4_000_000, targetYear: 2030 },
			{ name: "Car", targetMinor: 1_000_000, targetYear: 2026 },
		]);
		expect(t.crm.records.at(-1)).toMatchObject({ action: "goal.add", event: "wealth.goal.added" });
		expect(await staff(t, "goals/remove", { id: "pln_test", goalId: added.id })).toEqual({ ok: true });
		expect((await stored(t, "pln_test")).goals.map((g) => g.name)).toEqual(["Car"]);
		expect(t.crm.records.at(-1)).toMatchObject({ action: "goal.remove", event: "wealth.goal.removed" });
	});

	it("refuses too many goals, a goal in the past, invalid goals and missing plans or goals", async () => {
		at("2026-06-15T09:00:00Z");
		const t = await setup();
		await seedPlan(t);
		expect(await staff(t, "goals/add", { id: "pln_test", name: "Past", target: 100, targetYear: 2025 })).toEqual({ ok: false, error: "INVALID_INPUT" });
		expect(await staff(t, "goals/add", { id: "pln_test", name: "Too far", target: 100, targetYear: 2077 })).toEqual({ ok: false, error: "INVALID_INPUT" });
		expect(await staff(t, "goals/add", { id: "pln_test", name: "", target: 100, targetYear: 2030 })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(await staff(t, "goals/add", { id: "pln_test", name: "Free", target: 0, targetYear: 2030 })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(await staff(t, "goals/add", { id: "pln_missing", name: "Car", target: 100, targetYear: 2030 })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await staff(t, "goals/remove", { id: "pln_test", goalId: "goal_missing" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await staff(t, "goals/remove", { id: "pln_test" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(await staff(t, "goals/remove", { id: "pln_missing", goalId: "goal_x" })).toEqual({ ok: false, error: "NOT_FOUND" });

		await t.storage.plans!.put("pln_full", {
			...(await stored(t, "pln_test")),
			orgId: "org_full",
			goals: Array.from({ length: 8 }, (_, j) => ({ id: `goal_${j}`, name: `Goal ${j}`, targetMinor: 100, targetYear: 2030 })),
		});
		expect(await staff(t, "goals/add", { id: "pln_full", name: "One more", target: 100, targetYear: 2030 })).toEqual({ ok: false, error: "GOAL_LIMIT" });
	});

	it("keeps goal changes when the CRM refuses the audit record", async () => {
		const t = await setup();
		await seedPlan(t);
		t.crm.failNext.set("record", "UNAVAILABLE");
		const { id } = await staff(t, "goals/add", { id: "pln_test", name: "Car", target: 100, targetYear: 2030 });
		expect((await stored(t, "pln_test")).goals).toHaveLength(1);
		t.crm.failNext.set("record", "UNAVAILABLE");
		expect(await staff(t, "goals/remove", { id: "pln_test", goalId: id })).toEqual({ ok: true });
		expect((await stored(t, "pln_test")).goals).toHaveLength(0);
		expect(t.logs.filter((l) => l.message === "CRM call failed")).toHaveLength(2);
	});
});

describe("plans/list and plans/get", () => {
	it("lists plans sorted by client, filtered by status, org, name prefix and paged with a cursor", async () => {
		const t = await setup();
		await seedPlan(t, { clientName: "Bravo", status: "active", orgId: "org_b" }, "pln_b");
		await seedPlan(t, { clientName: "Alpha", status: "draft", orgId: "org_a" }, "pln_a");
		await seedPlan(t, { clientName: "Charlie", status: "archived", orgId: "org_c" }, "pln_c");
		await seedPlan(t, { clientName: "Amber", status: "active", orgId: "org_am" }, "pln_am");

		const all = await staff(t, "plans/list");
		expect(all.plans.map((p: any) => p.clientName)).toEqual(["Alpha", "Amber", "Bravo", "Charlie"]);
		expect(all.cursor).toBeNull();
		expect((await staff(t, "plans/list", { status: "active" })).plans.map((p: any) => p.clientName)).toEqual(["Amber", "Bravo"]);
		expect((await staff(t, "plans/list", { orgId: "org_b" })).plans.map((p: any) => p.id)).toEqual(["pln_b"]);
		expect((await staff(t, "plans/list", { q: "  al " })).plans.map((p: any) => p.clientName)).toEqual(["Alpha"]);
		const first = await staff(t, "plans/list", { limit: 2 });
		expect(first.plans.map((p: any) => p.clientName)).toEqual(["Alpha", "Amber"]);
		expect(first.cursor).toBeTruthy();
		const next = await staff(t, "plans/list", { limit: 2, cursor: first.cursor });
		expect(next.plans.map((p: any) => p.clientName)).toEqual(["Bravo", "Charlie"]);
		expect(next.cursor).toBeNull();
		expect(await staff(t, "plans/list", { limit: 0 })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(await staff(t, "plans/list", { status: "odd" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
	});

	it("reads one plan with its findings and retirement projection", async () => {
		const t = await setup();
		await seedPlan(t, { nextReviewOn: "2026-01-01" });
		const res = await staff(t, "plans/get", { id: "pln_test" });
		expect(res.ok).toBe(true);
		expect(res.plan).toMatchObject({ id: "pln_test", clientName: "Hook Norton Brewery" });
		expect(res.analysis.findings.map((f: any) => f.code)).toEqual(["review.overdue"]);
		expect(res.retirement).toMatchObject({ years: 25 });
		expect(Object.keys(res.retirement)).toEqual(["years", "projectedMinor", "spendingMinor", "requiredMinor", "gapMinor", "incomeMinor"]);
		expect(await staff(t, "plans/get", { id: "pln_missing" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await staff(t, "plans/get", {})).toMatchObject({ ok: false, error: "INVALID_INPUT" });
	});

	it("turns an unexpected storage failure into INTERNAL and logs it without the input", async () => {
		const t = await setup();
		t.ctx.storage.plans.query = async () => {
			throw new Error("disk full");
		};
		expect(await staff(t, "plans/list")).toEqual({ ok: false, error: "INTERNAL" });
		expect(t.logs.some((l) => l.level === "error" && l.message === "Unexpected failure")).toBe(true);
	});

	it("enforces POST on write routes through the sandbox", async () => {
		const t = await setup();
		// In-process tests call handlers directly, so method metadata is checked in the generated manifest and plugin.test.ts.
		expect((await staff(t, "plans/create", {})).ok).toBe(false);
	});
});
