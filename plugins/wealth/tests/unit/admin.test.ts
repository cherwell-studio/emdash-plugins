import { validateBlockResponse } from "@cherwell/emdash-kit";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Plan } from "../../src/model";
import { BUDGET, admin, click, measured, page, seedPlan, setup, submit, text } from "./helpers";

afterEach(() => vi.useRealTimers());

const at = (iso = "2026-06-15T09:00:00Z") => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date(iso));
};

const valid = (v: any) => {
	expect(validateBlockResponse(v, {}).errors).toEqual([]);
	return v;
};

const stored = async (t: Awaited<ReturnType<typeof setup>>, id: string) => (await t.storage.plans!.get(id)) as Plan;

const editValues = (overrides: Record<string, unknown> = {}) => ({
	status: "active",
	age: 41,
	retireAge: 66,
	annualIncome: 160_000,
	annualExpenses: 60_000,
	annualSavings: 40_000,
	cash: 40_000,
	investments: 500_000,
	otherAssets: 300_000,
	debts: 0,
	debtRate: 0,
	nextReviewOn: "2027-06-15",
	...overrides,
});

describe("the Wealth dashboard", () => {
	it("shows book stats, findings sorted by severity, reviews and an open-plan picker, within the call budget", async () => {
		at();
		const t = await setup();
		await seedPlan(
			t,
			{
				clientName: "Alpha",
				annualIncomeMinor: 10_000_000,
				annualSavingsMinor: 0,
				annualExpensesMinor: 10_000_000,
				cashMinor: 0,
				investmentsMinor: 10_000_000,
				otherAssetsMinor: 0,
				debtsMinor: 10_000_000,
				debtRate: 12,
				goals: [{ id: "g1", name: "Big", targetMinor: 90_000_000, targetYear: 2030 }],
				nextReviewOn: "2026-06-01",
			},
			"pln_a",
		);
		await seedPlan(t, { clientName: "Bravo", nextReviewOn: "2026-07-10" }, "pln_b");
		await seedPlan(t, { clientName: "Charlie", status: "draft", nextReviewOn: "2026-06-15" }, "pln_c");
		await seedPlan(t, { clientName: "Delta", status: "archived", nextReviewOn: "2026-06-01" }, "pln_d");
		await seedPlan(t, { clientName: "Echo", nextReviewOn: "2026-06-15" }, "pln_e");

		const { result, calls } = await measured(t, () => page(t, "/dashboard"));
		expect(calls).toBeLessThanOrEqual(BUDGET);
		valid(result);
		const shown = text(result);
		expect(shown).toContain("Wealth dashboard");
		expect(shown).toContain("nothing is sent to an AI model");
		expect(shown).not.toContain("Add the CRM service key");
		// Active clients: Alpha, Bravo and Echo. Draft and archived plans don't count towards net worth under advice.
		expect(result.blocks.find((x: any) => x.type === "stats").items).toEqual([
			{ label: "Active clients", value: "3" },
			{ label: "Net worth under advice", value: "£1,680,000.00" },
			{ label: "Plans with errors", value: "1" },
			{ label: "Reviews due or overdue", value: "4" },
		]);
		expect(shown).toContain("Errors: 2 · Warnings: 4 · Info: 3");
		// Findings: errors first (Alpha's two, ordered by code), warnings, then info (Bravo, Charlie, Echo by client).
		const findings = result.blocks.filter((x: any) => x.type === "table")[0];
		expect(findings.rows.map((r: any) => `${r.client}/${r.severity}/${r.rule}`)).toEqual([
			"Alpha/Error/Costly debt",
			"Alpha/Error/Retirement funding",
			"Alpha/Warning/Goal funding",
			"Alpha/Warning/Emergency reserve",
			"Alpha/Warning/Review cadence",
			"Alpha/Warning/Savings rate",
			"Bravo/Info/Review cadence",
			"Charlie/Info/Review cadence",
			"Echo/Info/Review cadence",
		]);
		expect(findings.rows[0].finding).toContain("Debt of £100,000.00 costs 12% a year");
		// Reviews exclude archived Delta, and break a same-date tie by client name.
		const reviews = result.blocks.filter((x: any) => x.type === "table")[1];
		expect(reviews.rows).toEqual([
			{ client: "Alpha", next: "2026-06-01", state: "Overdue" },
			{ client: "Charlie", next: "2026-06-15", state: "Due today" },
			{ client: "Echo", next: "2026-06-15", state: "Due today" },
			{ client: "Bravo", next: "2026-07-10", state: "Due within 30 days" },
		]);
		const open = result.blocks.find((x: any) => x.type === "form")!;
		expect(open.fields[0].options.map((o: any) => o.label)).toEqual(["Alpha (Active)", "Bravo (Active)", "Charlie (Draft)", "Echo (Active)"]);

		valid(await click(t, "dashboard_page"));
		const widget = valid(await page(t, "widget:overview"));
		expect(widget.blocks[0].items.map((i: any) => [i.label, i.value])).toEqual([
			["Active clients", "3"],
			["Net worth", "£1,680,000.00"],
			["Plans with errors", "1"],
			["Reviews due", "4"],
		]);
	});

	it("shows an empty state with a no-key warning, and a zero widget", async () => {
		const t = await setup({ crmKey: "" });
		const empty = valid(await page(t, "/dashboard"));
		const shown = text(empty);
		expect(shown).toContain("Add the CRM service key in settings");
		expect(shown).toContain("No financial plans yet");
		expect(shown).not.toContain("Open a plan");
		expect(empty.blocks.find((x: any) => x.type === "stats").items.map((i: any) => i.value)).toEqual(["0", "£0.00", "0", "0"]);
		expect(valid(await page(t, "/")).blocks[0].text).toBe("Wealth dashboard");
		expect(valid(await page(t, "widget:overview")).blocks[0].items.map((i: any) => i.value)).toEqual(["0", "£0.00", "0", "0"]);
		const plans = valid(await page(t, "/plans"));
		expect(text(plans)).toContain("Add the CRM service key in settings");
		expect(text(plans)).toContain("No plans yet");
	});

	it("renders a book of only archived plans without findings, reviews or an open-plan form", async () => {
		at();
		const t = await setup();
		await seedPlan(t, { clientName: "Old", status: "archived", nextReviewOn: "2026-01-01" });
		const v = valid(await page(t, "/dashboard"));
		const shown = text(v);
		expect(shown).toContain("No findings. Every plan meets the rules.");
		expect(shown).toContain("No reviews scheduled.");
		expect(shown).not.toContain('"action_id":"open_plan"');
		expect(v.blocks.find((x: any) => x.type === "stats").items.map((i: any) => i.value)).toEqual(["0", "£0.00", "0", "0"]);
	});
});

describe("the Financial plans page", () => {
	it("lists plans with stats and checks, then filters by name and status, within the call budget", async () => {
		at();
		const t = await setup();
		await seedPlan(t, { clientName: "Alpha", status: "active" }, "pln_a");
		await seedPlan(t, { clientName: "Bravo", status: "draft", nextReviewOn: "2026-06-01", cashMinor: 0, annualExpensesMinor: 10_000_000, debtsMinor: 10_000_000, debtRate: 12 }, "pln_b");
		await seedPlan(t, { clientName: "Charlie", status: "archived" }, "pln_c");

		const { result, calls } = await measured(t, () => page(t, "/plans"));
		expect(calls).toBeLessThanOrEqual(BUDGET);
		valid(result);
		const shown = text(result);
		expect(shown).toContain("Financial plans");
		expect(shown).toContain("One plan per client organisation in your CRM, in GBP.");
		expect(result.blocks.find((x: any) => x.type === "stats").items.map((i: any) => [i.label, i.value])).toEqual([
			["Active", "1"],
			["Draft", "1"],
			["Archived", "1"],
		]);
		const table = result.blocks.find((x: any) => x.type === "table");
		expect(table.rows).toEqual([
			{ client: "Alpha", status: "Active", netWorth: "£840,000.00", retirement: expect.stringMatching(/^£/), checks: "Clear", next: "2027-06-15" },
			{ client: "Bravo", status: "Draft", netWorth: expect.stringMatching(/^£/), retirement: expect.stringMatching(/^£/), checks: "2 errors, 2 warnings", next: "2026-06-01" },
			{ client: "Charlie", status: "Archived", netWorth: "£840,000.00", retirement: expect.stringMatching(/^£/), checks: "Clear", next: "2027-06-15" },
		]);
		expect(shown).not.toContain('"next_cursor"');
		expect(shown).toContain("Open a plan");

		const filtered = valid(await submit(t, "filter", { q: "alp", status: "active" }));
		const filteredTable = filtered.blocks.find((x: any) => x.type === "table");
		expect(filteredTable.rows.map((r: any) => r.client)).toEqual(["Alpha"]);
		expect(text(filtered)).toContain('"initial_value":"alp"');
		expect(text(filtered)).toContain('"initial_value":"active"');
		expect(text(filtered)).toContain("Open a plan");

		const noRows = valid(await submit(t, "filter", { q: "zzz", status: "bogus" }));
		expect(noRows.blocks.find((x: any) => x.type === "table").rows).toEqual([]);
		expect(text(noRows)).not.toContain('"action_id":"open_plan"');
		expect(text(noRows)).toContain("No plans yet");

		const byStatus = valid(await submit(t, "filter", { q: "", status: "archived" }));
		expect(byStatus.blocks.find((x: any) => x.type === "table").rows.map((r: any) => r.client)).toEqual(["Charlie"]);
		expect(text(byStatus)).not.toContain('"initial_value":""'); // empty q has no initial value; status initial value is "archived"
		expect(text(byStatus)).toContain('"initial_value":"archived"');

		// Non-string values are treated as empty, and a submit without values doesn't fail.
		expect(valid(await submit(t, "filter", { q: 123, status: 456 })).blocks[0].text).toBe("Financial plans");
		expect(valid(await admin(t, { type: "form_submit", action_id: "filter" })).blocks[0].text).toBe("Financial plans");
		// Unknown form and block actions return the plans page.
		expect(valid(await submit(t, "something_else")).blocks[0].text).toBe("Financial plans");
		expect(valid(await click(t, "back_plans")).blocks[0].text).toBe("Financial plans");
		expect(valid(await click(t, "unknown_action", "value")).blocks[0].text).toBe("Financial plans");
	});

	it("pages more than 50 plans with a cursor", async () => {
		const t = await setup();
		for (let i = 0; i < 51; i++) {
			const n = String(i).padStart(3, "0");
			await seedPlan(t, { clientName: `Client ${n}`, orgId: `org_${n}` }, `pln_${n}`);
		}
		const first = valid(await page(t, "/plans"));
		const table = first.blocks.find((x: any) => x.type === "table");
		expect(table.rows).toHaveLength(50);
		expect(table.next_cursor).toBeTruthy();
		expect(table.rows[0].client).toBe("Client 000");
		const { result: next, calls } = await measured(t, () => click(t, "plans_page", { cursor: table.next_cursor }));
		expect(calls).toBeLessThanOrEqual(BUDGET);
		valid(next);
		const second = next.blocks.find((x: any) => x.type === "table");
		expect(second.rows.map((r: any) => r.client)).toEqual(["Client 050"]);
		expect(second.next_cursor).toBeUndefined();
	});

	it("finds a CRM client, creates a plan with string form values and defaults, and reports refusals", async () => {
		at();
		const t = await setup();
		const orgA = t.crm.addOrg("Hook Norton Brewery");
		const orgB = t.crm.addOrg("Banbury Cakes");

		const found = valid(await submit(t, "find_org", { q: "hook" }));
		const foundText = text(found);
		expect(foundText).toContain("Hook Norton Brewery");
		expect(foundText).not.toContain("Banbury Cakes");
		expect(foundText).toContain('"action_id":"create"');
		expect(foundText).toContain('"initial_value":"2027-06-15"');
		expect(foundText).toContain("The first review is scheduled 12 months from today");
		expect(t.crm.calls).toContain("organisations");

		const none = valid(await submit(t, "find_org", { q: "zzz" }));
		expect(text(none)).toContain("No CRM client starts with “zzz”.");
		expect(text(none)).not.toContain('"action_id":"create"');
		expect(text(valid(await submit(t, "find_org", { q: 42 })))).toContain("Hook Norton Brewery");

		const created = await measured(t, () =>
			submit(t, "create", {
				orgId: orgA,
				age: "40",
				retireAge: "65",
				annualIncome: "100000",
				annualExpenses: "60000",
				annualSavings: "20000",
				cash: "35000",
				investments: "250000",
				otherAssets: "300000",
				debts: "150000",
				debtRate: "4.5",
			}),
		);
		expect(created.calls).toBeLessThanOrEqual(BUDGET);
		const createdView = valid(created.result);
		expect(createdView.toast).toMatchObject({ type: "success", message: "Plan created" });
		expect(text(createdView)).toContain("Hook Norton Brewery");
		expect(text(createdView)).toContain("Shortfall at retirement");
		const plans = t.storage.plans!.all() as Array<{ id: string; data: Plan }>;
		expect(plans).toHaveLength(1);
		expect(plans[0]!.data).toMatchObject({ orgId: orgA, clientName: "Hook Norton Brewery", status: "active", nextReviewOn: "2027-06-15", annualIncomeMinor: 10_000_000, debtRate: 4.5 });

		const dup = valid(await submit(t, "create", { orgId: orgA, age: 40, retireAge: 65, annualIncome: 1, annualExpenses: 1, annualSavings: 1, cash: 1, investments: 1, otherAssets: 1, debts: 0, debtRate: 0 }));
		expect(dup.toast).toMatchObject({ type: "error", message: "This client already has a financial plan." });
		expect(dup.blocks[0].text).toBe("Financial plans");

		const bad = valid(await submit(t, "create", { orgId: orgB, age: "40", retireAge: "40", annualIncome: "1", annualExpenses: "1", annualSavings: "1", cash: "1", investments: "1", otherAssets: "1", debts: "1", debtRate: "1" }));
		expect(bad.toast).toMatchObject({ type: "error", message: "Check the fields and try again." });
		expect(bad.blocks[0].text).toBe("Financial plans");

		t.crm.refuse = "SERVICE_KEY";
		const refused = valid(await submit(t, "create", { orgId: orgB, age: 40, retireAge: 65, annualIncome: 1, annualExpenses: 1, annualSavings: 1, cash: 1, investments: 1, otherAssets: 1, debts: 0, debtRate: 0 }));
		expect(refused.toast).toMatchObject({ type: "error", message: "The CRM refused the service key. Use the same value in both plugins." });
		t.crm.refuse = null;
		t.crm.down = true;
		const down = valid(await submit(t, "find_org", { q: "hook" }));
		expect(down.toast).toMatchObject({ type: "error", message: "The CRM didn't answer. Check its service key and try again." });
		expect(down.blocks[0].text).toBe("Financial plans");

		// A missing number input counts as zero; numeric values instead of strings also work.
		t.crm.down = false;
		const zero = valid(await submit(t, "create", { orgId: orgB, age: 40, retireAge: 65, annualIncome: 100, annualExpenses: 50, annualSavings: 20, cash: 10, investments: 20, otherAssets: 0, debtRate: 0 }));
		expect(zero.toast).toMatchObject({ type: "success", message: "Plan created" });
		const orgBPlan = (t.storage.plans!.all() as Array<{ id: string; data: Plan }>).find((p) => p.data.orgId === orgB)!;
		expect(orgBPlan.data.debtsMinor).toBe(0);
	});
});

describe("a plan", () => {
	it("shows the overview, edit form, goals and projection for a clear plan", async () => {
		at();
		const t = await setup();
		await seedPlan(t);
		const res = await measured(t, () => submit(t, "open_plan", { planId: "pln_test" }));
		expect(res.calls).toBeLessThanOrEqual(BUDGET);
		const v = valid(res.result);
		const shown = text(v);
		expect(v.toast).toBeUndefined();
		expect(shown).toContain("Hook Norton Brewery");
		expect(shown).toContain("Last updated 15 Jun 2026");
		expect(shown).toContain("Next review");
		expect(shown).toContain("2027-06-15");
		expect(shown).toContain('"value":"—"');
		expect(shown).toContain("Surplus at retirement");
		expect(shown).toContain("£840,000.00");
		expect(shown).toContain("£500,000.00");
		expect(shown).toContain("No findings. Every check passes.");
		expect(shown).toContain("Record a review");
		expect(shown).toContain("No reviews recorded yet.");
		expect(shown).toContain('"label":"Goals (0)"');
		expect(shown).toContain('"action_id":"save_plan:pln_test"');
		expect(shown).toContain('"action_id":"add_goal:pln_test"');
		expect(shown).toContain('"initial_value":40');
		expect(shown).toContain('"initial_value":150000');
		expect(shown).toContain('"name":"Projected investments"');
		expect(shown).toContain('"name":"Nest egg needed"');
		expect(shown).toContain("Today");
		expect(shown).toContain("After 5 years");
		expect(shown).toContain("Retirement");
		expect(shown).toContain("Sustainable income");
		expect(shown).not.toContain("This plan is archived");
		// The open-plan submit from the plans page has its own default error view; a known plan opens directly.
		expect(valid(await click(t, "back_plans")).blocks[0].text).toBe("Financial plans");
	});

	it("records reviews, saves edits, adds and removes goals, and shows findings with the shortfall label", async () => {
		at();
		const t = await setup();
		const seeded = await seedPlan(t, {
			nextReviewOn: "2026-06-01",
			cashMinor: 0,
			annualExpensesMinor: 10_000_000,
			debtsMinor: 10_000_000,
			debtRate: 12,
		});
		const opened = valid(await submit(t, "open_plan", { planId: "pln_test" }));
		const openedText = text(opened);
		expect(openedText).toContain("Shortfall at retirement");
		expect(openedText).toContain("Costly debt");
		expect(openedText).toContain("Retirement funding");
		expect(openedText).toContain("Emergency reserve");
		expect(openedText).toContain("Review cadence");
		expect(openedText).toContain('"label":"Errors"');

		const reviewed = valid(await submit(t, "record_review:pln_test", { reviewedOn: "2026-06-15", note: "Talked through debt" }));
		expect(reviewed.toast).toMatchObject({ type: "success", message: "Review recorded. Next review 2027-06-15." });
		expect(text(reviewed)).toContain("Talked through debt");
		expect(text(reviewed)).toContain("2026-06-15");
		expect(await stored(t, "pln_test")).toMatchObject({ lastReviewedOn: "2026-06-15", nextReviewOn: "2027-06-15", reviews: [{ reviewedOn: "2026-06-15", note: "Talked through debt" }] });
		expect(t.crm.records.at(-1)).toMatchObject({ event: "wealth.plan.reviewed" });
		expect(t.crm.activities.at(-1)).toMatchObject({ text: "Wealth plan reviewed: Talked through debt. Next review 2027-06-15." });

		const badReview = valid(await submit(t, "record_review:pln_test", { reviewedOn: "not-a-day" }));
		expect(badReview.toast).toMatchObject({ type: "error", message: "Check the fields and try again." });
		expect(badReview.blocks[0].text).toBe("Hook Norton Brewery");

		const saved = valid(await submit(t, "save_plan:pln_test", editValues()));
		expect(saved.toast).toMatchObject({ type: "success", message: "Plan saved" });
		const afterSave = await stored(t, "pln_test");
		expect(afterSave).toMatchObject({ age: 41, retireAge: 66, annualIncomeMinor: 16_000_000, cashMinor: 4_000_000, investmentsMinor: 50_000_000, debtsMinor: 0, debtRate: 0, nextReviewOn: "2027-06-15" });
		expect(text(saved)).toContain("No findings. Every check passes.");
		expect(text(saved)).not.toContain("Shortfall at retirement");
		expect(text(saved)).toContain("Surplus at retirement");

		// A review with only a note uses today's date.
		const quick = valid(await submit(t, "record_review:pln_test", { note: "Quick call" }));
		expect(quick.toast).toMatchObject({ type: "success", message: "Review recorded. Next review 2027-06-15." });
		expect((await stored(t, "pln_test")).reviews[0]).toEqual({ reviewedOn: "2026-06-15", note: "Quick call" });

		const badSave = valid(await submit(t, "save_plan:pln_test", editValues({ age: 10 })));
		expect(badSave.toast).toMatchObject({ type: "error", message: "Check the fields and try again." });
		expect((await stored(t, "pln_test")).age).toBe(41);

		const added = valid(await submit(t, "add_goal:pln_test", { name: "House deposit", target: 40_000, targetYear: 2030 }));
		expect(added.toast).toMatchObject({ type: "success", message: "Goal added" });
		expect(text(added)).toContain("House deposit");
		expect(text(added)).toContain("£40,000.00");
		expect(text(added)).toContain('"label":"Goals (1)"');
		expect(text(added)).toContain('"action_id":"remove_goal"');
		const goalId = (await stored(t, "pln_test")).goals[0]!.id;
		expect(goalId).toMatch(/^goal_/);

		const badGoal = valid(await submit(t, "add_goal:pln_test", { name: "", target: 0, targetYear: 2030 }));
		expect(badGoal.toast).toMatchObject({ type: "error", message: "Check the fields and try again." });

		const removed = valid(await click(t, "remove_goal", `pln_test|${goalId}`));
		expect(removed.toast).toMatchObject({ type: "success", message: "Goal removed" });
		expect((await stored(t, "pln_test")).goals).toEqual([]);
		expect(text(removed)).toContain('"label":"Goals (0)"');

		const missingGoal = valid(await click(t, "remove_goal", "pln_test|goal_missing"));
		expect(missingGoal.toast).toMatchObject({ type: "error", message: "That record no longer exists." });
		expect(missingGoal.blocks[0].text).toBe("Hook Norton Brewery");

		// A goal that no longer exists on a plan that no longer exists falls back to the plans page.
		const gone = valid(await click(t, "remove_goal", "pln_gone|goal_missing"));
		expect(gone.toast).toMatchObject({ type: "error", message: "That record no longer exists." });
		expect(gone.blocks[0].text).toBe("Financial plans");
		expect(seeded.id).toBe("pln_test");
	});

	it("handles an archived plan, the 8-goal limit, and missing plans on actions", async () => {
		at();
		const t = await setup();
		await seedPlan(t, { clientName: "Old", status: "archived", nextReviewOn: "2026-01-01" }, "pln_arch");
		const archived = valid(await submit(t, "open_plan", { planId: "pln_arch" }));
		const archivedText = text(archived);
		expect(archivedText).toContain("This plan is archived. Change its status on the Plan tab");
		expect(archivedText).toContain("This plan is archived. Change its status to draft or active to record a review.");
		expect(archivedText).not.toContain('"action_id":"record_review:pln_arch"');
		expect(archivedText).toContain("Archived");
		const refused = valid(await submit(t, "record_review:pln_arch", { reviewedOn: "2026-06-15" }));
		expect(refused.toast).toMatchObject({ type: "error", message: "Archived plans can't be reviewed. Change the status to draft or active first." });
		expect(refused.blocks[0].text).toBe("Old");

		await seedPlan(
			t,
			{
				clientName: "Full",
				goals: Array.from({ length: 8 }, (_, i) => ({ id: `goal_${i}`, name: `Goal ${i}`, targetMinor: 1_000_000, targetYear: 2030 })),
			},
			"pln_full",
		);
		const full = valid(await submit(t, "open_plan", { planId: "pln_full" }));
		expect(text(full)).toContain("This plan has the maximum of 8 goals. Remove one to add another.");
		expect(text(full)).not.toContain('"action_id":"add_goal:pln_full"');
		const limit = valid(await submit(t, "add_goal:pln_full", { name: "One more", target: 100, targetYear: 2030 }));
		expect(limit.toast).toMatchObject({ type: "error", message: "A plan can hold up to 8 goals. Remove one first." });
		expect(limit.blocks[0].text).toBe("Full");

		const missing = valid(await submit(t, "open_plan", { planId: "pln_missing" }));
		expect(missing.toast).toMatchObject({ type: "error", message: "That record no longer exists." });
		expect(missing.blocks[0].text).toBe("Wealth dashboard");
		const missingSave = valid(await submit(t, "save_plan:pln_missing", editValues()));
		expect(missingSave.toast).toMatchObject({ type: "error", message: "That record no longer exists." });
		expect(missingSave.blocks[0].text).toBe("Financial plans");
	});
});

describe("unexpected failures", () => {
	it("turns a storage failure during an action into an error toast and logs it", async () => {
		at();
		const t = await setup();
		await seedPlan(t);
		t.ctx.storage.plans.put = async () => {
			throw new Error("disk full");
		};
		const res = valid(await submit(t, "save_plan:pln_test", editValues()));
		expect(res.toast).toMatchObject({ type: "error", message: "Something went wrong. Try again." });
		expect(res.blocks[0].text).toBe("Hook Norton Brewery");
		expect(t.logs.find((l) => l.level === "error" && l.message === "Wealth admin action failed")).toMatchObject({ data: { action: "save_plan:pln_test" } });
	});

	it("falls back to the plans page when the dashboard can't load and logs the page name", async () => {
		at();
		const t = await setup();
		await seedPlan(t);
		const query = t.ctx.storage.plans.query.bind(t.ctx.storage.plans);
		let first = true;
		t.ctx.storage.plans.query = (async (opts: any) => {
			if (first) {
				first = false;
				throw new Error("db down");
			}
			return query(opts);
		}) as typeof query;
		const res = valid(await page(t, "/dashboard"));
		expect(res.toast).toMatchObject({ type: "error", message: "Something went wrong. Try again." });
		expect(res.blocks[0].text).toBe("Financial plans");
		expect(t.logs.find((l) => l.level === "error" && l.message === "Wealth admin action failed")).toMatchObject({ data: { action: "/dashboard" } });
	});
});
