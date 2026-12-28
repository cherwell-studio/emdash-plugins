import { type T, money } from "@cherwell/emdash-kit";

import { type Plan, type Settings, type Severity, addDays } from "./model";

// ── Growth and retirement arithmetic ───────────────────────────────────────

/**
 * Future value of a starting pot plus an annual contribution paid at the end
 * of each year, at a fractional annual rate. Values are rounded to minor units.
 */
export function futureValue(principalMinor: number, annualContributionMinor: number, rate: number, years: number): number {
	if (years <= 0) return Math.round(principalMinor);
	if (rate === 0) return Math.round(principalMinor + annualContributionMinor * years);
	const growth = (1 + rate) ** years;
	return Math.round(principalMinor * growth + annualContributionMinor * ((growth - 1) / rate));
}

/** A percentage to one decimal place, without a trailing .0. */
export const pct = (v: number) => `${Number(v.toFixed(1))}%`;

export const netWorthMinor = (plan: Plan) => plan.cashMinor + plan.investmentsMinor + plan.otherAssetsMinor - plan.debtsMinor;

export interface Retirement {
	/** Years until the plan's retirement age. */
	years: number;
	projectedMinor: number;
	/** Annual spending at retirement, in future (inflated) money. */
	spendingMinor: number;
	requiredMinor: number;
	/** Positive when the plan falls short, negative when it has a surplus. */
	gapMinor: number;
	/** Sustainable annual income the projected pot supports at the withdrawal rate. */
	incomeMinor: number;
}

export function retirementAt(plan: Plan, s: Settings): Retirement {
	const years = plan.retireAge - plan.age;
	const projectedMinor = futureValue(plan.investmentsMinor, plan.annualSavingsMinor, s.returnRate / 100, years);
	const spendingMinor = Math.round(plan.annualExpensesMinor * (1 + s.inflationRate / 100) ** years);
	const withdrawal = s.withdrawalRate / 100;
	const requiredMinor = Math.round(spendingMinor / withdrawal);
	return { years, projectedMinor, spendingMinor, requiredMinor, gapMinor: requiredMinor - projectedMinor, incomeMinor: Math.round(projectedMinor * withdrawal) };
}

export interface GoalSummary {
	count: number;
	totalMinor: number;
	/** The latest goal year. */
	year: number;
	projectedMinor: number;
	/** Positive when projected investments fall short of every goal. */
	gapMinor: number;
}

/** All goals compared with the projected investment pot at the latest goal year, or null when there are none. */
export function goalSummary(plan: Plan, s: Settings, currentYear: number): GoalSummary | null {
	if (!plan.goals.length) return null;
	let totalMinor = 0;
	let year = currentYear;
	for (const goal of plan.goals) {
		totalMinor += goal.targetMinor;
		if (goal.targetYear > year) year = goal.targetYear;
	}
	const projectedMinor = futureValue(plan.investmentsMinor, plan.annualSavingsMinor, s.returnRate / 100, Math.max(0, year - currentYear));
	return { count: plan.goals.length, totalMinor, year, projectedMinor, gapMinor: totalMinor - projectedMinor };
}

export interface Milestone {
	years: number;
	age: number;
	year: number;
	projectedMinor: number;
}

/** Projected investments at today, every 5 and 10 years up to 20, and at retirement. */
export function milestones(plan: Plan, s: Settings, currentYear: number): Milestone[] {
	const years = plan.retireAge - plan.age;
	return [...new Set([0, 5, 10, 20, years])]
		.filter((y) => y <= years)
		.sort((a, b) => a - b)
		.map((y) => ({ years: y, age: plan.age + y, year: currentYear + y, projectedMinor: futureValue(plan.investmentsMinor, plan.annualSavingsMinor, s.returnRate / 100, y) }));
}

/** One projected value per year from today to retirement, for the chart. */
export function projectionSeries(plan: Plan, s: Settings): Array<{ years: number; projectedMinor: number }> {
	const years = plan.retireAge - plan.age;
	return Array.from({ length: years + 1 }, (_, y) => ({ years: y, projectedMinor: futureValue(plan.investmentsMinor, plan.annualSavingsMinor, s.returnRate / 100, y) }));
}

// ── Plan checks ────────────────────────────────────────────────────────────

export interface Finding {
	/** Stable code, e.g. "retirement.shortfall". */
	code: string;
	/** The plain-English name of the rule behind the finding. */
	rule: string;
	severity: Severity;
	/** What the numbers say, with the thresholds from settings. */
	detail: string;
}

export interface Analysis {
	netWorthMinor: number;
	/** Share of income saved each year (0 when income is zero). */
	savingsRate: number;
	findings: Finding[];
	errors: number;
	warnings: number;
	infos: number;
}

export const SEVERITY_RANK: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

/**
 * The plan checks. Each is a fixed rule with a threshold from settings and an
 * explanation built from the plan's own numbers. Nothing is inferred or sent
 * anywhere: the same plan and settings always give the same findings.
 */
export function analyzePlan(plan: Plan, s: Settings, day: string, t: T): Analysis {
	const findings: Finding[] = [];
	const monthlyExpenses = plan.annualExpensesMinor / 12;
	const reserveTarget = Math.round(monthlyExpenses * s.emergencyMonths);
	if (plan.cashMinor < reserveTarget) {
		const covered = Math.floor(plan.cashMinor / monthlyExpenses);
		findings.push({
			code: "reserve.short",
			rule: t("rule.reserve"),
			severity: "warning",
			detail: t("finding.reserve.short", { cash: money(plan.cashMinor, s.currency), covered, months: s.emergencyMonths, target: money(reserveTarget, s.currency) }),
		});
	}
	if (plan.debtsMinor > 0 && plan.debtRate > s.highDebtRate) {
		const rate = pct(plan.debtRate);
		findings.push({
			code: "debt.costly",
			rule: t("rule.debt"),
			severity: "error",
			detail: t("finding.debt.costly", { debt: money(plan.debtsMinor, s.currency), rate, limit: pct(s.highDebtRate) }),
		});
	}
	const savingsRate = plan.annualIncomeMinor > 0 ? plan.annualSavingsMinor / plan.annualIncomeMinor : 0;
	if (plan.annualIncomeMinor > 0 && savingsRate < s.targetSavingsRate / 100) {
		findings.push({
			code: "savings.low",
			rule: t("rule.savings"),
			severity: "warning",
			detail: t("finding.savings.low", { saved: money(plan.annualSavingsMinor, s.currency), rate: pct(savingsRate * 100), target: pct(s.targetSavingsRate) }),
		});
	}
	const retirement = retirementAt(plan, s);
	if (retirement.gapMinor > 0) {
		findings.push({
			code: "retirement.shortfall",
			rule: t("rule.retirement"),
			severity: "error",
			detail: t("finding.retirement.shortfall", {
				age: plan.retireAge,
				projected: money(retirement.projectedMinor, s.currency),
				spending: money(retirement.spendingMinor, s.currency),
				rate: pct(s.withdrawalRate),
				required: money(retirement.requiredMinor, s.currency),
				gap: money(retirement.gapMinor, s.currency),
			}),
		});
	}
	const goals = goalSummary(plan, s, Number(day.slice(0, 4)));
	if (goals && goals.gapMinor > 0) {
		findings.push({
			code: "goals.unfunded",
			rule: t("rule.goals"),
			severity: "warning",
			detail: t("finding.goals.unfunded", {
				count: goals.count,
				total: money(goals.totalMinor, s.currency),
				year: goals.year,
				projected: money(goals.projectedMinor, s.currency),
				gap: money(goals.gapMinor, s.currency),
			}),
		});
	}
	if (plan.status !== "archived") {
		if (plan.nextReviewOn < day) {
			findings.push({ code: "review.overdue", rule: t("rule.review"), severity: "warning", detail: t("finding.review.overdue", { date: plan.nextReviewOn }) });
		} else if (plan.nextReviewOn <= addDays(day, 30)) {
			findings.push({ code: "review.due", rule: t("rule.review"), severity: "info", detail: t("finding.review.due", { date: plan.nextReviewOn }) });
		}
	}
	findings.sort((a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.code.localeCompare(b.code));
	const errors = findings.filter((f) => f.severity === "error").length;
	const warnings = findings.filter((f) => f.severity === "warning").length;
	return { netWorthMinor: netWorthMinor(plan), savingsRate, findings, errors, warnings, infos: findings.length - errors - warnings };
}

// ── Presentation helpers ───────────────────────────────────────────────────

/** Where a plan's next review stands relative to today. */
export function reviewState(nextReviewOn: string, day: string, t: T): string {
	if (nextReviewOn < day) return t("review.overdue");
	if (nextReviewOn === day) return t("review.today");
	if (nextReviewOn <= addDays(day, 30)) return t("review.soon");
	return t("review.scheduled");
}

/** "Clear" or the error and warning counts, for tables. */
export function checksText(a: Pick<Analysis, "errors" | "warnings">, t: T): string {
	if (!a.errors && !a.warnings) return t("checks.clear");
	const parts: string[] = [];
	if (a.errors) parts.push(t("checks.errors", { n: a.errors }));
	if (a.warnings) parts.push(t("checks.warnings", { n: a.warnings }));
	return parts.join(", ");
}
