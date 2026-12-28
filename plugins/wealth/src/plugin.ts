import type { PluginContext, SandboxedPlugin } from "emdash/plugin";

import { type Interaction, Refusal, budgeted, fail, localeOf, logFailure, ok, parse, translator } from "@cherwell/emdash-kit";
import { handleAdmin } from "./admin";
import { analyzePlan, retirementAt } from "./finance";
import { nameKey, plans, settings, today } from "./model";
import { GoalAdd, GoalRef, Id, PlanCreate, PlanList, PlanPatch, ReviewPatch, addGoal, createPlan, getPlan, recordReview, removeGoal, updatePlan } from "./plans";
import { strings } from "./strings";

type RouteCtx = { input: unknown; request: { url: string; method: string; headers: Record<string, string> }; user?: { id: string; email: string; name: string | null; role?: number }; ui?: { locale?: string } };
type Ctx = PluginContext;

function route(name: string, handler: (r: RouteCtx, ctx: Ctx) => Promise<unknown>) {
	return async (r: RouteCtx, raw: Ctx) => {
		const ctx = budgeted(raw, `route:${name}`);
		try {
			return await handler(r, ctx);
		} catch (err) {
			if (err instanceof Refusal) return fail(err.code);
			logFailure(ctx.log, `route:${name}`, err);
			return fail("INTERNAL");
		}
	};
}

/** The CRM's audit trail takes an EmDash user id or "system". */
const actorOf = (r: RouteCtx) => r.user?.id ?? "system";

/** Staff routes: editors and above. Writes take POST only. */
const staff = (name: string, handler: (r: RouteCtx, ctx: Ctx) => Promise<unknown>, post = false) => ({
	permission: "content:edit_any" as const,
	...(post ? { methods: ["POST" as const] } : {}),
	handler: route(name, handler),
});

/**
 * Wealth: financial plans for CRM clients. Clients and their people stay in
 * the CRM; every plan, finding, projection and review lives here and reaches
 * the CRM through its service routes.
 */
const plugin: SandboxedPlugin = {
	routes: {
		"plans/list": staff("plans/list", async (r, ctx) => {
			const p = parse(PlanList, r.input);
			if (!p.ok) return p;
			const where: Record<string, unknown> = {};
			if (p.data.status) where.status = p.data.status;
			if (p.data.orgId) where.orgId = p.data.orgId;
			if (p.data.q) where.clientNameKey = { startsWith: nameKey(p.data.q) };
			const res = await plans(ctx).query({ where: where as never, orderBy: { clientNameKey: "asc" }, limit: p.data.limit ?? 50, cursor: p.data.cursor });
			return ok({ plans: res.items.map((m) => ({ id: m.id, ...m.data })), cursor: res.hasMore ? res.cursor : null });
		}),
		"plans/get": staff("plans/get", async (r, ctx) => {
			const p = parse(Id, r.input);
			if (!p.ok) return p;
			const plan = await getPlan(ctx, p.data.id);
			const s = await settings(ctx);
			const day = today(new Date(), s.timeZone);
			return ok({ plan: { id: p.data.id, ...plan }, analysis: analyzePlan(plan, s, day, translator(strings, localeOf(r))), retirement: retirementAt(plan, s) });
		}),
		"plans/create": staff(
			"plans/create",
			async (r, ctx) => {
				const p = parse(PlanCreate, r.input);
				if (!p.ok) return p;
				return ok({ id: await createPlan(ctx, await settings(ctx), p.data, actorOf(r)) });
			},
			true,
		),
		"plans/update": staff(
			"plans/update",
			async (r, ctx) => {
				const p = parse(PlanPatch, r.input);
				if (!p.ok) return p;
				const { id, ...input } = p.data;
				const plan = await updatePlan(ctx, await settings(ctx), id, input, actorOf(r));
				return ok({ plan: { id, ...plan } });
			},
			true,
		),
		"plans/review": staff(
			"plans/review",
			async (r, ctx) => {
				const p = parse(ReviewPatch, r.input);
				if (!p.ok) return p;
				const { id, ...input } = p.data;
				return ok({ nextReviewOn: await recordReview(ctx, await settings(ctx), id, input, actorOf(r)) });
			},
			true,
		),
		"goals/add": staff(
			"goals/add",
			async (r, ctx) => {
				const p = parse(GoalAdd, r.input);
				if (!p.ok) return p;
				const { id, ...input } = p.data;
				return ok({ id: await addGoal(ctx, await settings(ctx), id, input, actorOf(r)) });
			},
			true,
		),
		"goals/remove": staff(
			"goals/remove",
			async (r, ctx) => {
				const p = parse(GoalRef, r.input);
				if (!p.ok) return p;
				await removeGoal(ctx, await settings(ctx), p.data.id, p.data.goalId, actorOf(r));
				return ok({});
			},
			true,
		),
		admin: {
			permission: "content:edit_any",
			handler: route("admin", async (r, ctx) => {
				const t = translator(strings, localeOf(r));
				return handleAdmin(ctx, t, await settings(ctx), r.input as Interaction, actorOf(r));
			}),
		},
	},

	mcp: {
		tools: {
			wealth_plans_list: {
				description: "List financial plans, filtered by status, CRM organisation id or client name prefix, with cursor paging.",
				route: "plans/list",
				input: PlanList,
				destructive: false,
			},
			wealth_plan_get: {
				description: "Read one financial plan with its rule-based findings and retirement projection.",
				route: "plans/get",
				input: Id,
				destructive: false,
			},
			wealth_plan_create: {
				description: "Create a financial plan for an organisation in the CRM. The plan starts with no goals and a first review date unless given.",
				route: "plans/create",
				input: PlanCreate,
				destructive: true,
			},
			wealth_plan_update: {
				description: "Update a financial plan's status, ages, amounts, debt rate or next review date.",
				route: "plans/update",
				input: PlanPatch,
				destructive: true,
			},
			wealth_plan_review: {
				description: "Record a completed review with an optional note and roll the next review forward.",
				route: "plans/review",
				input: ReviewPatch,
				destructive: true,
			},
			wealth_goal_add: {
				description: "Add a savings goal to a plan (up to 8 goals per plan).",
				route: "goals/add",
				input: GoalAdd,
				destructive: true,
			},
			wealth_goal_remove: {
				description: "Remove a savings goal from a plan.",
				route: "goals/remove",
				input: GoalRef,
				destructive: true,
			},
		},
	},
};

export default plugin;
