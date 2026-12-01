import type { PluginContext, SandboxedPlugin } from "emdash/plugin";
import { z } from "zod";

import { type Interaction, Refusal, budgeted, emailInteraction, fail, localeOf, logFailure, migrate, ok, parse, setBudget, translator } from "@cherwell/emdash-kit";
import { handleAdmin } from "./admin";
import { crm, memberName } from "./crm";
import { EMAILS } from "./emails";
import { work } from "./importer";
import { settings, terms } from "./model";
import { strings } from "./strings";
import { TermInput, cancelTerm, markPaid, recordTerm, runRenewals } from "./terms";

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

/** Staff routes: editors and above. */
const staff = (name: string, handler: (r: RouteCtx, ctx: Ctx) => Promise<unknown>, post = false) => ({
	permission: "content:edit_any" as const,
	...(post ? { methods: ["POST" as const] } : {}),
	handler: route(name, handler),
});

const MIGRATIONS: Array<(ctx: Ctx) => Promise<boolean>> = [];

const Id = z.object({ id: z.string().min(1).max(40) });
const TermList = z.object({ memberId: z.string().min(1).max(40).optional(), status: z.enum(["pending", "active", "lapsed", "cancelled"]).optional(), cursor: z.string().max(500).optional(), limit: z.number().int().min(1).max(100).optional() });
const Pay = Id.extend({ paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() });

const plugin: SandboxedPlugin = {
	hooks: {
		"plugin:activate": async (_e, raw) => {
			const ctx = budgeted(raw, "activate");
			await ctx.cron!.schedule("minute", { schedule: "* * * * *" });
			await ctx.cron!.schedule("hourly", { schedule: "17 * * * *" });
			await ctx.cron!.schedule("daily", { schedule: "40 4 * * *" });
			await migrate(ctx, MIGRATIONS);
		},
		cron: async (event, raw) => {
			const ctx = budgeted(raw, `cron:${event.name}`);
			const s = await settings(ctx);
			setBudget(ctx, s.callBudget);
			if (event.name === "minute") await work(ctx, s);
			if (event.name === "hourly") await runRenewals(ctx, s);
			if (event.name === "daily") await migrate(ctx, MIGRATIONS);
		},
	},

	routes: {
		"terms/list": staff("terms/list", async (r, ctx) => {
			const p = parse(TermList, r.input);
			if (!p.ok) return p;
			const where: Record<string, string> = {};
			if (p.data.memberId) where.memberId = p.data.memberId;
			if (p.data.status) where.status = p.data.status;
			const res = await terms(ctx).query({ where, orderBy: { renewsOn: "desc" }, limit: p.data.limit ?? 50, cursor: p.data.cursor });
			return ok({ terms: res.items.map((m) => ({ id: m.id, ...m.data })), cursor: res.hasMore ? res.cursor : null });
		}),
		"terms/record": staff(
			"terms/record",
			async (r, ctx) => {
				const p = parse(TermInput, r.input);
				if (!p.ok) return p;
				return ok({ id: await recordTerm(ctx, await settings(ctx), p.data, actorOf(r)) });
			},
			true,
		),
		"terms/pay": staff(
			"terms/pay",
			async (r, ctx) => {
				const p = parse(Pay, r.input);
				if (!p.ok) return p;
				await markPaid(ctx, await settings(ctx), p.data.id, actorOf(r), p.data.paidOn);
				return ok({});
			},
			true,
		),
		"terms/cancel": staff(
			"terms/cancel",
			async (r, ctx) => {
				const p = parse(Id, r.input);
				if (!p.ok) return p;
				await cancelTerm(ctx, await settings(ctx), p.data.id, actorOf(r));
				return ok({});
			},
			true,
		),
		/** What's waiting on staff, in the shape a staff console reads across sites. */
		"fleet/waiting": {
			permission: "content:edit_any" as const,
			methods: ["GET" as const, "POST" as const],
			handler: route("fleet/waiting", async (r, ctx) => {
				const t = translator(strings, localeOf(r));
				const s = await settings(ctx);
				const store = terms(ctx);
				const [oldest, count] = await Promise.all([store.query({ where: { status: "pending" }, orderBy: { renewsOn: "asc" }, limit: 5 }), store.count({ status: "pending" })]);
				const c = crm(ctx, s);
				// Names come from the CRM (five calls at most); the name kept on the term stands in if it can't answer.
				const items = await Promise.all(
					oldest.items.map(async (m) => {
						const name = await memberName(c, m.data.memberType, m.data.memberId).catch(() => null);
						return { id: m.id, title: name ?? (m.data.memberName || m.data.memberId), detail: t("fleet.unpaid.detail", { plan: `${m.data.plan}${m.data.scope ? ` (${m.data.scope})` : ""}`, renewsOn: m.data.renewsOn }), at: m.data.createdAt };
					}),
				);
				return ok({ groups: [{ kind: "unpaid", label: t("fleet.unpaid.label"), help: t("fleet.unpaid.help"), page: "/renewals", count, items }] });
			}),
		},

		admin: {
			permission: "content:edit_any",
			handler: route("admin", async (r, ctx) => {
				const t = translator(strings, localeOf(r));
				// The Emails screen (kit email-screens.ts): the renewal reminder and the layout around it.
				const mail = await emailInteraction(ctx, t, r.input as Interaction, EMAILS, r.user);
				if (mail) return mail;
				return handleAdmin(ctx, t, await settings(ctx), r.input as Interaction, actorOf(r));
			}),
		},
	},

	mcp: {
		tools: {
			memberships_terms_list: { description: "List membership terms for one CRM organisation or person (memberId), or by status, newest renewal first, with cursor paging.", route: "terms/list", input: TermList, destructive: false },
			memberships_term_record: { description: "Record a membership term for a CRM organisation or person, awaiting payment or already paid.", route: "terms/record", input: TermInput, destructive: true },
			memberships_term_pay: { description: "Mark a term awaiting payment as paid: it becomes active and earlier terms for the same member and scope end.", route: "terms/pay", input: Pay, destructive: true },
		},
	},
};

export default plugin;
