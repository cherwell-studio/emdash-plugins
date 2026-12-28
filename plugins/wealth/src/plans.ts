import type { PluginContext } from "emdash/plugin";
import { z } from "zod";

import { Refusal } from "@cherwell/emdash-kit";
import { crm, quietly } from "./crm";
import { type Goal, type Plan, type Settings, MAX_GOALS, REVIEW_HISTORY, addMonths, isDay, nameKey, plans, roundRate, toMinor, today } from "./model";

// ── Input shapes ───────────────────────────────────────────────────────────

export const Id = z.object({ id: z.string().min(1).max(40) });
const Amount = z.number().min(0).max(1_000_000_000);
const Day = z.string().refine(isDay, "date");
const Status = z.enum(["draft", "active", "archived"]);

export const PlanList = z.object({
	status: Status.optional(),
	orgId: z.string().min(1).max(40).optional(),
	q: z.string().trim().max(80).optional(),
	cursor: z.string().max(4000).optional(),
	limit: z.number().int().min(1).max(100).optional(),
});

export const PlanCreate = z
	.object({
		orgId: z.string().min(1).max(40),
		status: Status.optional(),
		age: z.number().int().min(18).max(100),
		retireAge: z.number().int().min(19).max(100),
		annualIncome: Amount,
		annualExpenses: Amount,
		annualSavings: Amount,
		cash: Amount,
		investments: Amount,
		otherAssets: Amount,
		debts: Amount,
		debtRate: z.number().min(0).max(100),
		nextReviewOn: Day.optional(),
	})
	.refine((p) => p.retireAge > p.age, { path: ["retireAge"], message: "retireAge" });
export type PlanCreate = z.infer<typeof PlanCreate>;

export const PlanUpdate = z.object({
	status: Status.optional(),
	age: z.number().int().min(18).max(100).optional(),
	retireAge: z.number().int().min(19).max(100).optional(),
	annualIncome: Amount.optional(),
	annualExpenses: Amount.optional(),
	annualSavings: Amount.optional(),
	cash: Amount.optional(),
	investments: Amount.optional(),
	otherAssets: Amount.optional(),
	debts: Amount.optional(),
	debtRate: z.number().min(0).max(100).optional(),
	nextReviewOn: Day.optional(),
});
export type PlanUpdate = z.infer<typeof PlanUpdate>;
export const PlanPatch = z.object({ id: Id.shape.id, ...PlanUpdate.shape });

export const ReviewInput = z.object({
	reviewedOn: Day.optional(),
	note: z.string().trim().max(500).optional(),
});
export type ReviewInput = z.infer<typeof ReviewInput>;
export const ReviewPatch = z.object({ id: Id.shape.id, ...ReviewInput.shape });

export const GoalInput = z.object({
	name: z.string().trim().min(1).max(60),
	target: z.number().min(1).max(1_000_000_000),
	targetYear: z.number().int().min(2000).max(2200),
});
export type GoalInput = z.infer<typeof GoalInput>;
export const GoalAdd = z.object({ id: Id.shape.id, ...GoalInput.shape });
export const GoalRef = z.object({ id: Id.shape.id, goalId: z.string().min(1).max(40) });

// ── Plans ──────────────────────────────────────────────────────────────────

const newId = (prefix: string, length: number) => `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, length)}`;

/** One plan by id, or NOT_FOUND. */
export async function getPlan(ctx: PluginContext, id: string): Promise<Plan> {
	const plan = await plans(ctx).get(id);
	if (!plan) throw new Refusal("NOT_FOUND");
	return plan;
}

/**
 * Create a plan for a CRM organisation. The CRM must answer with the
 * organisation first, so a plan is never stored for a client that doesn't
 * exist. The name is copied from the CRM for lists.
 */
export async function createPlan(ctx: PluginContext, s: Settings, input: PlanCreate, actor: string) {
	const store = plans(ctx);
	const existing = await store.query({ where: { orgId: input.orgId }, limit: 1 });
	if (existing.items.length) throw new Refusal("PLAN_EXISTS");
	const c = crm(ctx, s);
	const org = (await c.organisation(input.orgId)).organisation;
	if (!org) throw new Refusal("NOT_FOUND");
	const now = new Date().toISOString();
	const day = today(new Date(), s.timeZone);
	const id = newId("pln", 20);
	const plan: Plan = {
		orgId: org.id,
		clientName: org.name,
		clientNameKey: nameKey(org.name),
		status: input.status ?? "active",
		age: input.age,
		retireAge: input.retireAge,
		annualIncomeMinor: toMinor(input.annualIncome),
		annualExpensesMinor: toMinor(input.annualExpenses),
		annualSavingsMinor: toMinor(input.annualSavings),
		cashMinor: toMinor(input.cash),
		investmentsMinor: toMinor(input.investments),
		otherAssetsMinor: toMinor(input.otherAssets),
		debtsMinor: toMinor(input.debts),
		debtRate: roundRate(input.debtRate),
		goals: [],
		nextReviewOn: input.nextReviewOn ?? addMonths(day, s.reviewMonths),
		lastReviewedOn: null,
		reviews: [],
		createdAt: now,
		updatedAt: now,
	};
	await store.put(id, plan);
	await quietly(ctx, "record", () => c.record({ actor, action: "plan.create", target: id, after: { orgId: plan.orgId, status: plan.status, nextReviewOn: plan.nextReviewOn }, event: "wealth.plan.created", data: { id, ...plan } }));
	await quietly(ctx, "activity", () => c.activity({ orgId: plan.orgId, kind: "system", text: `Wealth plan created (${plan.status})`, by: actor, visibleToMember: false }));
	return id;
}

/** Change any of a plan's fields. Ages are checked together after merging. */
export async function updatePlan(ctx: PluginContext, s: Settings, id: string, input: PlanUpdate, actor: string): Promise<Plan> {
	const store = plans(ctx);
	const existing = await getPlan(ctx, id);
	const updated: Plan = {
		...existing,
		status: input.status ?? existing.status,
		age: input.age ?? existing.age,
		retireAge: input.retireAge ?? existing.retireAge,
		annualIncomeMinor: input.annualIncome === undefined ? existing.annualIncomeMinor : toMinor(input.annualIncome),
		annualExpensesMinor: input.annualExpenses === undefined ? existing.annualExpensesMinor : toMinor(input.annualExpenses),
		annualSavingsMinor: input.annualSavings === undefined ? existing.annualSavingsMinor : toMinor(input.annualSavings),
		cashMinor: input.cash === undefined ? existing.cashMinor : toMinor(input.cash),
		investmentsMinor: input.investments === undefined ? existing.investmentsMinor : toMinor(input.investments),
		otherAssetsMinor: input.otherAssets === undefined ? existing.otherAssetsMinor : toMinor(input.otherAssets),
		debtsMinor: input.debts === undefined ? existing.debtsMinor : toMinor(input.debts),
		debtRate: input.debtRate === undefined ? existing.debtRate : roundRate(input.debtRate),
		nextReviewOn: input.nextReviewOn ?? existing.nextReviewOn,
		updatedAt: new Date().toISOString(),
	};
	if (updated.retireAge <= updated.age) throw new Refusal("INVALID_INPUT");
	await store.put(id, updated);
	const summary = (p: Plan) => ({ status: p.status, retireAge: p.retireAge, nextReviewOn: p.nextReviewOn });
	await quietly(ctx, "record", () => crm(ctx, s).record({ actor, action: "plan.update", target: id, before: summary(existing), after: summary(updated), event: "wealth.plan.updated", data: { id, ...updated } }));
	return updated;
}

/** Record a completed review, roll the next review forward and keep the newest reviews. */
export async function recordReview(ctx: PluginContext, s: Settings, id: string, input: ReviewInput, actor: string): Promise<string> {
	const store = plans(ctx);
	const plan = await getPlan(ctx, id);
	if (plan.status === "archived") throw new Refusal("ARCHIVED");
	const reviewedOn = input.reviewedOn ?? today(new Date(), s.timeZone);
	const nextReviewOn = addMonths(reviewedOn, s.reviewMonths);
	const updated: Plan = {
		...plan,
		lastReviewedOn: reviewedOn,
		nextReviewOn,
		reviews: [{ reviewedOn, note: input.note ?? "" }, ...plan.reviews].slice(0, REVIEW_HISTORY),
		updatedAt: new Date().toISOString(),
	};
	await store.put(id, updated);
	const c = crm(ctx, s);
	await quietly(ctx, "record", () =>
		c.record({ actor, action: "plan.review", target: id, before: { lastReviewedOn: plan.lastReviewedOn, nextReviewOn: plan.nextReviewOn }, after: { lastReviewedOn: reviewedOn, nextReviewOn }, event: "wealth.plan.reviewed", data: { id, ...updated } }),
	);
	await quietly(ctx, "activity", () => c.activity({ orgId: plan.orgId, kind: "note", text: `Wealth plan reviewed${input.note ? `: ${input.note}` : ""}. Next review ${nextReviewOn}.`, by: actor, visibleToMember: false }));
	return nextReviewOn;
}

// ── Goals ──────────────────────────────────────────────────────────────────

export async function addGoal(ctx: PluginContext, s: Settings, id: string, input: GoalInput, actor: string): Promise<string> {
	const store = plans(ctx);
	const plan = await getPlan(ctx, id);
	if (plan.goals.length >= MAX_GOALS) throw new Refusal("GOAL_LIMIT");
	const currentYear = Number(today(new Date(), s.timeZone).slice(0, 4));
	if (input.targetYear < currentYear || input.targetYear > currentYear + 50) throw new Refusal("INVALID_INPUT");
	const goal: Goal = { id: newId("goal", 12), name: input.name, targetMinor: toMinor(input.target), targetYear: input.targetYear };
	const updated: Plan = { ...plan, goals: [...plan.goals, goal], updatedAt: new Date().toISOString() };
	await store.put(id, updated);
	await quietly(ctx, "record", () => crm(ctx, s).record({ actor, action: "goal.add", target: id, after: goal, event: "wealth.goal.added", data: { id, goal } }));
	return goal.id;
}

export async function removeGoal(ctx: PluginContext, s: Settings, id: string, goalId: string, actor: string): Promise<void> {
	const store = plans(ctx);
	const plan = await getPlan(ctx, id);
	const goal = plan.goals.find((g) => g.id === goalId);
	if (!goal) throw new Refusal("NOT_FOUND");
	const updated: Plan = { ...plan, goals: plan.goals.filter((g) => g.id !== goalId), updatedAt: new Date().toISOString() };
	await store.put(id, updated);
	await quietly(ctx, "record", () => crm(ctx, s).record({ actor, action: "goal.remove", target: id, before: goal, event: "wealth.goal.removed", data: { id, goal } }));
}
