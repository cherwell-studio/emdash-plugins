import { translator } from "@cherwell/emdash-kit";
import { describe, expect, it, vi } from "vitest";

import { analyzePlan, checksText, futureValue, goalSummary, milestones, netWorthMinor, pct, projectionSeries, retirementAt, reviewState } from "../../src/finance";
import { type Plan, type Settings, addDays, addMonths, fromMinor, isDay, nameKey, roundRate, settings, toMinor, today, validTimeZone } from "../../src/model";
import { strings } from "../../src/strings";
import { setup, CRM_KEY } from "./helpers";

const t = translator(strings, "en");
const DAY = "2026-06-15";

const S: Settings = {
	crmKey: "k",
	currency: "GBP",
	returnRate: 5.5,
	inflationRate: 2.5,
	withdrawalRate: 4,
	emergencyMonths: 6,
	targetSavingsRate: 15,
	highDebtRate: 8,
	reviewMonths: 12,
	timeZone: "UTC",
};

function plan(overrides: Partial<Plan> = {}): Plan {
	return {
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
		nextReviewOn: "2027-06-15",
		lastReviewedOn: null,
		reviews: [],
		createdAt: "2026-01-01T00:00:00.000Z",
		updatedAt: "2026-01-01T00:00:00.000Z",
		...overrides,
	};
}

describe("model helpers", () => {
	it("loads settings with defaults, clamps numbers, normalises currency and rejects unknown time zones", async () => {
		const a = await setup();
		expect(await settings(a.ctx)).toEqual({ ...S, crmKey: CRM_KEY });

		const b = await setup({ returnRate: 99, inflationRate: -5, withdrawalRate: 0.5, emergencyMonths: 100, targetSavingsRate: 200, highDebtRate: -3, reviewMonths: 0.2, currency: " usd ", timeZone: "Europe/London" });
		expect(await settings(b.ctx)).toMatchObject({ returnRate: 20, inflationRate: 0, withdrawalRate: 1, emergencyMonths: 24, targetSavingsRate: 100, highDebtRate: 0, reviewMonths: 1, currency: "USD", timeZone: "Europe/London" });

		const c = await setup({ returnRate: -1, inflationRate: 99, withdrawalRate: 0.5, emergencyMonths: 0, reviewMonths: 99, currency: "bad!", timeZone: "Mars/Olympus" });
		expect(await settings(c.ctx)).toMatchObject({ returnRate: 0, inflationRate: 20, withdrawalRate: 1, emergencyMonths: 1, reviewMonths: 60, currency: "GBP", timeZone: "UTC" });
	});

	it("handles time zones and calendar dates", () => {
		expect(validTimeZone("UTC")).toBe(true);
		expect(validTimeZone("Not/AZone")).toBe(false);
		const at = new Date("2026-06-15T23:30:00Z");
		expect(today(at)).toBe("2026-06-15");
		expect(today(at, "Europe/London")).toBe("2026-06-16");
		expect(today(at, "Not/AZone")).toBe("2026-06-15");
		expect(today()).toMatch(/^\d{4}-\d{2}-\d{2}$/);

		expect(isDay("2026-06-15")).toBe(true);
		expect(isDay("15/06/2026")).toBe(false);
		expect(isDay("2026-13-01")).toBe(false);
		expect(isDay("2026-02-30")).toBe(false);

		expect(addDays("2026-12-30", 3)).toBe("2027-01-02");
		expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
		expect(addMonths("2024-01-31", 1)).toBe("2024-02-29");
		expect(addMonths("2026-03-15", -1)).toBe("2026-02-15");
	});

	it("converts money and names", () => {
		expect(toMinor(12.345)).toBe(1235);
		expect(fromMinor(1235)).toBe(12.35);
		expect(roundRate(5.555)).toBe(5.56);
		expect(nameKey("  Ｈook Norton ")).toBe("hook norton");
		expect(pct(15)).toBe("15%");
		expect(pct(6.666)).toBe("6.7%");
	});
});

describe("projection arithmetic", () => {
	it("compounds a pot with annual contributions, including zero years and a zero rate", () => {
		expect(futureValue(1000, 100, 0.1, 0)).toBe(1000);
		expect(futureValue(1000, 100, 0.1, -2)).toBe(1000);
		expect(futureValue(1000, 100, 0, 3)).toBe(1300);
		expect(futureValue(1000, 100, 0.1, 2)).toBe(1420);
	});

	it("values net worth, retirement and goals", () => {
		const p = plan();
		expect(netWorthMinor(p)).toBe(84_000_000);
		expect(netWorthMinor(plan({ debtsMinor: 20_000_000, cashMinor: 0, otherAssetsMinor: 0 }))).toBe(30_000_000);

		const r = retirementAt(p, S);
		expect(r.years).toBe(25);
		expect(r.projectedMinor).toBe(futureValue(50_000_000, 4_000_000, 0.055, 25));
		expect(r.spendingMinor).toBe(Math.round(6_000_000 * 1.025 ** 25));
		expect(r.requiredMinor).toBe(Math.round(r.spendingMinor / 0.04));
		expect(r.gapMinor).toBe(r.requiredMinor - r.projectedMinor);
		expect(r.incomeMinor).toBe(Math.round(r.projectedMinor * 0.04));
		expect(r.gapMinor).toBeLessThan(0);

		expect(goalSummary(p, S, 2026)).toBeNull();
		const funded = goalSummary(plan({ goals: [{ id: "g1", name: "Car", targetMinor: 1_000_000, targetYear: 2030 }] }), S, 2026);
		expect(funded).toMatchObject({ count: 1, totalMinor: 1_000_000, year: 2030 });
		expect(funded!.gapMinor).toBeLessThan(0);

		const unfunded = goalSummary(
			plan({
				goals: [
					{ id: "g1", name: "House", targetMinor: 60_000_000, targetYear: 2026 },
					{ id: "g2", name: "Education", targetMinor: 20_000_000, targetYear: 2030 },
				],
			}),
			S,
			2026,
		);
		expect(unfunded).toMatchObject({ count: 2, totalMinor: 80_000_000, year: 2030 });
		expect(unfunded!.gapMinor).toBeGreaterThan(0);

		const nowOnly = goalSummary(plan({ goals: [{ id: "g1", name: "Now", targetMinor: 1_000, targetYear: 2026 }] }), S, 2026);
		expect(nowOnly).toMatchObject({ year: 2026, projectedMinor: 50_000_000 });
	});

	it("lists milestones for short, medium and long horizons, and one chart point per year", () => {
		expect(milestones(plan({ age: 62, retireAge: 65 }), S, 2026).map((m) => m.years)).toEqual([0, 3]);
		expect(milestones(plan({ age: 55, retireAge: 65 }), S, 2026).map((m) => m.years)).toEqual([0, 5, 10]);
		expect(milestones(plan(), S, 2026).map((m) => m.years)).toEqual([0, 5, 10, 20, 25]);
		expect(milestones(plan(), S, 2026).at(-1)).toEqual({ years: 25, age: 65, year: 2051, projectedMinor: futureValue(50_000_000, 4_000_000, 0.055, 25) });
		const series = projectionSeries(plan({ age: 63, retireAge: 65 }), S);
		expect(series.map((x) => x.years)).toEqual([0, 1, 2]);
		expect(series[0]!.projectedMinor).toBe(50_000_000);
	});
});

describe("plan checks", () => {
	it("finds nothing when every rule passes and returns net worth", () => {
		const a = analyzePlan(plan(), S, DAY, t);
		expect(a.findings).toEqual([]);
		expect(a).toMatchObject({ netWorthMinor: 84_000_000, errors: 0, warnings: 0, infos: 0 });
		expect(a.savingsRate).toBeCloseTo(4 / 15);
	});

	it("flags a short reserve, with months covered and the target", () => {
		const a = analyzePlan(plan({ cashMinor: 1_000_000 }), S, DAY, t);
		expect(a.findings).toEqual([
			{
				code: "reserve.short",
				rule: "Emergency reserve",
				severity: "warning",
				detail: "Cash of £10,000.00 covers 2 months of spending. The rule asks for 6 months (£30,000.00).",
			},
		]);
		expect(a.warnings).toBe(1);
		// No spending means no reserve target, so no finding and no division by zero.
		expect(analyzePlan(plan({ annualExpensesMinor: 0, cashMinor: 0 }), S, DAY, t).findings).toEqual([]);
	});

	it("flags costly debt only above the threshold and with debt present", () => {
		const costly = analyzePlan(plan({ debtsMinor: 10_000_000, debtRate: 9.5 }), S, DAY, t);
		expect(costly.findings[0]).toMatchObject({ code: "debt.costly", rule: "Costly debt", severity: "error" });
		expect(costly.findings[0]!.detail).toBe("Debt of £100,000.00 costs 9.5% a year, above the 8% rule. Clearing it earns a guaranteed 9.5%.");
		expect(analyzePlan(plan({ debtsMinor: 10_000_000, debtRate: 8 }), S, DAY, t).findings.map((f) => f.code)).toEqual([]);
		expect(analyzePlan(plan({ debtsMinor: 0, debtRate: 20 }), S, DAY, t).findings.map((f) => f.code)).toEqual([]);
	});

	it("flags a low savings rate, skipping zero income", () => {
		const low = analyzePlan(plan({ annualSavingsMinor: 1_000_000, investmentsMinor: 70_000_000 }), S, DAY, t);
		expect(low.findings[0]).toMatchObject({ code: "savings.low", rule: "Savings rate", severity: "warning" });
		expect(low.findings[0]!.detail).toBe("Saving £10,000.00 a year is 6.7% of income. The rule asks for 15%.");
		const none = analyzePlan(plan({ annualIncomeMinor: 0, annualSavingsMinor: 0 }), S, DAY, t);
		expect(none.savingsRate).toBe(0);
		expect(none.findings.map((f) => f.code)).not.toContain("savings.low");
	});

	it("flags a retirement shortfall with the projected pot, spending and gap", () => {
		const a = analyzePlan(plan({ annualExpensesMinor: 10_000_000 }), S, DAY, t);
		const r = retirementAt(plan({ annualExpensesMinor: 10_000_000 }), S);
		expect(a.findings[0]).toMatchObject({ code: "retirement.shortfall", rule: "Retirement funding", severity: "error" });
		expect(a.findings[0]!.detail).toContain(`At age 65 the plan projects £${(r.projectedMinor / 100).toLocaleString("en-GB", { minimumFractionDigits: 2 })}`);
		expect(a.findings[0]!.detail).toContain("Spending £");
		expect(a.findings[0]!.detail).toContain("a year at 4% needs £");
		expect(a.findings[0]!.detail).toContain("a gap of £");
		expect(a.errors).toBe(1);
	});

	it("flags goals that exceed projected investments at the latest goal year", () => {
		const goals = [
			{ id: "g1", name: "House", targetMinor: 100_000_000, targetYear: 2030 },
			{ id: "g2", name: "Education", targetMinor: 80_000_000, targetYear: 2035 },
		];
		const a = analyzePlan(plan({ goals }), S, DAY, t);
		const g = goalSummary(plan({ goals }), S, 2026)!;
		expect(a.findings[0]).toMatchObject({ code: "goals.unfunded", rule: "Goal funding", severity: "warning" });
		expect(a.findings[0]!.detail).toContain("2 goals total £1,800,000.00 by 2035.");
		expect(a.findings[0]!.detail).toContain(`The plan projects £${(g.projectedMinor / 100).toLocaleString("en-GB", { minimumFractionDigits: 2 })} of investments by then, a gap of £`);
		expect(analyzePlan(plan({ goals: [{ id: "g1", name: "Car", targetMinor: 1_000_000, targetYear: 2030 }] }), S, DAY, t).findings.map((f) => f.code)).toEqual([]);
	});

	it("flags overdue reviews and notes reviews due within 30 days, but not archived plans", () => {
		const overdue = analyzePlan(plan({ nextReviewOn: "2026-06-01" }), S, DAY, t);
		expect(overdue.findings).toEqual([{ code: "review.overdue", rule: "Review cadence", severity: "warning", detail: "The review date passed on 2026-06-01." }]);
		const dueToday = analyzePlan(plan({ nextReviewOn: DAY }), S, DAY, t);
		expect(dueToday.findings).toEqual([{ code: "review.due", rule: "Review cadence", severity: "info", detail: "The next review is due on 2026-06-15." }]);
		expect(dueToday.infos).toBe(1);
		expect(analyzePlan(plan({ nextReviewOn: addDays(DAY, 30) }), S, DAY, t).findings.map((f) => f.code)).toEqual(["review.due"]);
		expect(analyzePlan(plan({ nextReviewOn: addDays(DAY, 31) }), S, DAY, t).findings).toEqual([]);
		expect(analyzePlan(plan({ status: "archived", nextReviewOn: "2026-06-01" }), S, DAY, t).findings).toEqual([]);
		expect(analyzePlan(plan({ status: "draft", nextReviewOn: addDays(DAY, 1) }), S, DAY, t).findings.map((f) => f.code)).toEqual(["review.due"]);
	});

	it("sorts findings by severity, then code, and counts each severity", () => {
		const a = analyzePlan(
			plan({
				annualIncomeMinor: 10_000_000,
				annualSavingsMinor: 0,
				annualExpensesMinor: 10_000_000,
				cashMinor: 0,
				investmentsMinor: 10_000_000,
				debtsMinor: 10_000_000,
				debtRate: 12,
				goals: [{ id: "g1", name: "Big", targetMinor: 90_000_000, targetYear: 2030 }],
				nextReviewOn: "2026-06-01",
			}),
			S,
			DAY,
			t,
		);
		expect(a.findings.map((f) => f.code)).toEqual(["debt.costly", "retirement.shortfall", "goals.unfunded", "reserve.short", "review.overdue", "savings.low"]);
		expect([a.errors, a.warnings, a.infos]).toEqual([2, 4, 0]);
		expect(a.findings.map((f) => f.severity)).toEqual(["error", "error", "warning", "warning", "warning", "warning"]);
	});
});

describe("presentation helpers", () => {
	it("names review states relative to today", () => {
		expect(reviewState("2026-06-14", DAY, t)).toBe("Overdue");
		expect(reviewState(DAY, DAY, t)).toBe("Due today");
		expect(reviewState(addDays(DAY, 30), DAY, t)).toBe("Due within 30 days");
		expect(reviewState(addDays(DAY, 31), DAY, t)).toBe("Scheduled");
	});

	it("summarises checks for tables", () => {
		expect(checksText({ errors: 0, warnings: 0 }, t)).toBe("Clear");
		expect(checksText({ errors: 1, warnings: 0 }, t)).toBe("1 error");
		expect(checksText({ errors: 0, warnings: 2 }, t)).toBe("2 warnings");
		expect(checksText({ errors: 2, warnings: 1 }, t)).toBe("2 errors, 1 warning");
	});
});

describe("dates are time-zone independent in tests", () => {
	it("uses fake timers only for today's date", () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-06-15T09:00:00Z"));
		expect(today()).toBe("2026-06-15");
		vi.useRealTimers();
	});
});
