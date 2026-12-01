import type { PluginContext } from "emdash/plugin";
import { z } from "zod";

import { Refusal, type RenderedEmail, budgetOf, list, money, prepareEmail } from "@cherwell/emdash-kit";
import { type Crm, crm, memberName, quietly } from "./crm";
import { EMAILS } from "./emails";
import { type Membership, type Settings, NEVER, addDays, addMonths, daysBetween, isDay, plansOf, scopesOf, terms, today } from "./model";

/**
 * Membership terms. Recording a term never ends another until it's paid: an
 * unpaid renewal sits as "pending" beside the active term, and marking it
 * paid activates it and closes the old one. Reminders go out at the days
 * before renewal in settings, to the billing role, else the primary
 * contacts. The organisation itself lives in the CRM: after a term is paid,
 * lapses or ends, its active plans are sent there.
 */

export const TermInput = z.object({
	memberType: z.enum(["organisation", "person"]).default("organisation"),
	memberId: z.string().min(1).max(40),
	plan: z.string().trim().min(1).max(60),
	scope: z.string().trim().max(60).optional().default(""),
	startsOn: z.string().refine(isDay, "date").optional(),
	amount: z.number().min(0).max(1_000_000).optional(),
	invoiceRef: z.string().trim().max(80).optional(),
	paid: z.boolean().optional(),
});
export type TermInput = z.infer<typeof TermInput>;

const EVENT = "memberships.term";

function reminderDays(s: Settings) {
	return list(s.reminderDays)
		.map(Number)
		.filter((d) => Number.isInteger(d) && d >= 0 && d <= 365)
		.sort((a, b) => b - a);
}

/** The next reminder day for a term, given the reminders already sent. */
export function nextReminder(s: Settings, renewsOn: string, sent: number[], from = today()): string {
	for (const d of reminderDays(s)) {
		if (sent.includes(d)) continue;
		const on = addDays(renewsOn, -d);
		return on < from ? from : on;
	}
	return NEVER;
}

const describe = (m: Pick<Membership, "plan" | "scope">) => `${m.plan}${m.scope ? ` (${m.scope})` : ""}`;

export async function recordTerm(ctx: PluginContext, s: Settings, input: TermInput, actor: string) {
	if (!plansOf(s).includes(input.plan)) throw new Refusal("PLAN_UNKNOWN");
	const scopes = scopesOf(s);
	if (input.scope && !scopes.includes(input.scope)) throw new Refusal("SCOPE_UNKNOWN");
	if (scopes.length && !input.scope) throw new Refusal("SCOPE_REQUIRED");
	const c = crm(ctx, s);
	const name = await memberName(c, input.memberType, input.memberId);
	if (name === null) throw new Refusal("NOT_FOUND");
	const startsOn = input.startsOn ?? today(new Date(), s.timeZone);
	const renewsOn = addMonths(startsOn, s.termMonths);
	const term: Membership = {
		memberType: input.memberType,
		memberId: input.memberId,
		memberName: name,
		scope: input.scope,
		plan: input.plan,
		status: "pending",
		startsOn,
		renewsOn,
		amountMinor: Math.round((input.amount ?? 0) * 100),
		currency: s.currency,
		invoiceRef: input.invoiceRef || null,
		paidOn: null,
		nextReminderOn: NEVER,
		remindersSent: [],
		createdAt: new Date().toISOString(),
	};
	const termId = `mem_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
	await terms(ctx).put(termId, term);
	await quietly(ctx, "record", () => c.record({ actor, action: "term.create", target: termId, after: { plan: term.plan, scope: term.scope, startsOn, renewsOn }, event: `${EVENT}.created`, data: { id: termId, ...term } }));
	if (input.paid) await markPaid(ctx, s, termId, actor, undefined, term);
	return termId;
}

/** An organisation's active plan per scope ("" when scopes aren't used), and when each renews. */
export interface Active {
	plans: Record<string, string>;
	renewals: Record<string, string>;
}

const add = (a: Active, m: Membership) => {
	a.plans[m.scope] = m.plan;
	a.renewals[m.scope] = m.renewsOn;
};

/** An organisation's active plans and renewal dates, from this plugin's own terms. */
export async function activePlans(ctx: PluginContext, orgId: string, except?: string): Promise<Active> {
	const out: Active = { plans: {}, renewals: {} };
	for (const m of (await terms(ctx).query({ where: { memberId: orgId }, limit: 50 })).items) {
		if (m.id !== except && m.data.memberType === "organisation" && m.data.status === "active") add(out, m.data);
	}
	return out;
}

// ── Keeping the CRM's plans in step ────────────────────────────────────────

const RESYNC = "state:resync";
type StatusChange = { status: string; statusFrom: string[] };
type Resync = Record<string, Partial<StatusChange>>;
const ACTIVATE: StatusChange = { status: "active", statusFrom: ["prospect", "lapsed"] };

/**
 * Send an organisation's active plans and renewal dates (and a status change) to the CRM. If
 * the CRM can't take it now, the organisation is queued and the hourly run
 * tries again, so the CRM's member pass never keeps a plan that ended.
 */
async function sendPlans(ctx: PluginContext, c: Crm, orgId: string, active: Active, change?: StatusChange) {
	try {
		await c.updateOrganisation({ id: orgId, actor: "system", ...active, ...change });
	} catch (err) {
		// The CRM client only ever throws a Refusal (a network failure is UNAVAILABLE).
		const code = (err as Refusal).code;
		if (code === "NOT_FOUND") return;
		ctx.log.warn("CRM plans not updated; queued", { code });
		const queue = (await ctx.kv.get<Resync>(RESYNC)) ?? {};
		queue[orgId] = { ...queue[orgId], ...change };
		await ctx.kv.set(RESYNC, queue);
	}
}

const CALLS_PER_RESYNC = 2;
/** Calls the renewals run still needs after a resync: the lapse and reminder queries and the run's record. */
const AFTER_RESYNC = 3;

/** Retry plan updates the CRM couldn't take. */
export async function resync(ctx: PluginContext, s: Settings) {
	const queue = await ctx.kv.get<Resync>(RESYNC);
	if (!queue || !Object.keys(queue).length) return 0;
	const c = crm(ctx, s);
	const budget = budgetOf(ctx);
	let done = 0;
	for (const [orgId, change] of Object.entries(queue)) {
		if (!budget.fits(CALLS_PER_RESYNC + 1 + AFTER_RESYNC)) break;
		try {
			await c.updateOrganisation({ id: orgId, actor: "system", ...(await activePlans(ctx, orgId)), ...change });
		} catch (err) {
			if (!(err instanceof Refusal && err.code === "NOT_FOUND")) break;
		}
		delete queue[orgId];
		done++;
	}
	if (done) await ctx.kv.set(RESYNC, queue);
	return done;
}

// ── Paying and ending terms ────────────────────────────────────────────────

/** Activate a pending term and close earlier ones for the same member and scope. */
export async function markPaid(ctx: PluginContext, s: Settings, termId: string, actor: string, paidOn = today(new Date(), s.timeZone), known?: Membership) {
	if (!isDay(paidOn)) throw new Refusal("INVALID_INPUT");
	const store = terms(ctx);
	const term = known ?? (await store.get(termId));
	if (!term) throw new Refusal("NOT_FOUND");
	const res = await store.updateIf(termId, {
		where: { status: "pending" },
		set: { status: "active", paidOn, nextReminderOn: nextReminder(s, term.renewsOn, [], today(new Date(), s.timeZone)) },
	});
	if (!res.applied) throw new Refusal("NOT_PENDING");
	const active: Active = { plans: {}, renewals: {} };
	const others = await store.query({ where: { memberId: term.memberId }, limit: 50 });
	for (const m of others.items) {
		if (m.id === termId || m.data.memberType !== term.memberType) continue;
		if (m.data.scope === term.scope && (m.data.status === "active" || m.data.status === "lapsed")) {
			await store.updateIf(m.id, { where: { status: m.data.status }, set: { status: "cancelled", nextReminderOn: NEVER } });
		} else if (m.data.status === "active") add(active, m.data);
	}
	add(active, term);
	const c = crm(ctx, s);
	if (term.memberType === "organisation") {
		await sendPlans(ctx, c, term.memberId, active, ACTIVATE);
		await quietly(ctx, "activity", () => c.activity({ orgId: term.memberId, kind: "system", text: `Membership: ${describe(term)}, ${term.startsOn} to ${term.renewsOn}`, by: actor, visibleToMember: true }));
	}
	await quietly(ctx, "record", () => c.record({ actor, action: "term.pay", target: termId, before: { status: "pending" }, after: { status: "active", paidOn }, event: `${EVENT}.activated`, data: { id: termId, ...term, status: "active", paidOn } }));
}

export async function cancelTerm(ctx: PluginContext, s: Settings, termId: string, actor: string) {
	const store = terms(ctx);
	const term = await store.get(termId);
	if (!term) throw new Refusal("NOT_FOUND");
	const res = await store.updateIf(termId, { where: { status: { in: ["pending", "active", "lapsed"] } }, set: { status: "cancelled", nextReminderOn: NEVER } });
	if (!res.applied) throw new Refusal("NOT_FOUND");
	const c = crm(ctx, s);
	if (term.memberType === "organisation" && term.status === "active") await sendPlans(ctx, c, term.memberId, await activePlans(ctx, term.memberId));
	await quietly(ctx, "record", () => c.record({ actor, action: "term.cancel", target: termId, before: { status: term.status }, after: { status: "cancelled" }, event: `${EVENT}.cancelled`, data: { id: termId, ...term, status: "cancelled" } }));
}

// ── Renewals ───────────────────────────────────────────────────────────────

/** Host calls one reminder can take: the CRM's config (once a run), the member, the claim, three emails and a timeline line. */
export const CALLS_PER_REMINDER = 8;
/** The reminder template (emails.ts) and layout, read once a run before the first reminder that sends. */
export const CALLS_FOR_TEMPLATE = 2;
/** One lapse: the organisation's other terms, the CRM update, the claim, a timeline line and the audit record. */
export const CALLS_PER_LAPSE = 5;

export interface RenewalRun {
	at: string;
	reminded: number;
	lapsed: number;
	/** The CRM refusal that stopped the run early, if one did. */
	crmError?: string;
}

/** A CRM failure that should stop this run (the work is retried next hour); NOT_FOUND isn't one. */
const stopper = (err: unknown) => (err instanceof Refusal && err.code !== "NOT_FOUND" ? err.code : null);

/** One budgeted pass of reminders and lapses. Run from cron every hour; safe to run more often. */
export async function runRenewals(ctx: PluginContext, s: Settings, now = new Date()) {
	const store = terms(ctx);
	const c = crm(ctx, s);
	const day = today(now, s.timeZone);
	const budget = budgetOf(ctx);
	let reminded = 0;
	let lapsed = 0;
	let crmError: string | undefined;

	await resync(ctx, s);

	const lapsing = await store.query({ where: { status: "active", renewsOn: { lt: addDays(day, -s.graceDays) } }, orderBy: { renewsOn: "asc" }, limit: 5 });
	for (const m of lapsing.items) {
		if (!budget.fits(CALLS_PER_LAPSE)) break;
		const org = m.data.memberType === "organisation";
		if (org) {
			// The CRM first: if it can't be reached, the term stays active and lapses on a later run.
			const active = await activePlans(ctx, m.data.memberId, m.id);
			try {
				await c.updateOrganisation({ id: m.data.memberId, actor: "system", ...active, ...(Object.keys(active.plans).length ? {} : { status: "lapsed", statusFrom: ["active"] }) });
			} catch (err) {
				crmError = stopper(err) ?? undefined;
				if (crmError) break;
			}
		}
		const res = await store.updateIf(m.id, { where: { status: "active" }, set: { status: "lapsed", nextReminderOn: NEVER } });
		if (!res.applied) continue;
		lapsed++;
		if (org) await quietly(ctx, "activity", () => c.activity({ orgId: m.data.memberId, kind: "system", text: `Membership lapsed (renewal was ${m.data.renewsOn})`, by: "system", visibleToMember: true }));
		await quietly(ctx, "record", () => c.record({ actor: "system", action: "term.lapse", target: m.id, before: { status: "active" }, after: { status: "lapsed" }, event: `${EVENT}.lapsed`, data: { id: m.id, ...m.data, status: "lapsed" } }));
	}

	const due = crmError ? { items: [] } : await store.query({ where: { status: "active", nextReminderOn: { lte: day } }, orderBy: { nextReminderOn: "asc" }, limit: 3 });
	let billingRole: string | null = null;
	let render: ((vars: Record<string, string | number>) => RenderedEmail) | undefined;
	for (const m of due.items) {
		if (!budget.fits(CALLS_PER_REMINDER + (render ? 0 : CALLS_FOR_TEMPLATE))) break;
		const left = daysBetween(day, m.data.renewsOn);
		// Every threshold already passed counts as sent, so a late first run sends one reminder, not four.
		const sent = [...new Set([...m.data.remindersSent, ...reminderDays(s).filter((d) => left <= d)])];
		let to: Array<{ name: string; email: string }> = [];
		let name = m.data.memberName;
		if (ctx.email) {
			try {
				if (m.data.memberType === "person") {
					const p = (await c.person(m.data.memberId)).person;
					if (p) to = [p];
					name = p?.name ?? name;
				} else {
					billingRole ??= (await c.config()).billingRole;
					const found = await c.organisation(m.data.memberId, true);
					name = found.organisation?.name ?? name;
					const people = found.people ?? [];
					const billing = people.filter((p) => p.role === billingRole);
					to = (billing.length ? billing : people.filter((p) => p.primary)).slice(0, 3);
				}
			} catch (err) {
				crmError = stopper(err) ?? "INTERNAL";
				break;
			}
		}
		// The template is read before the claim, so a failed read leaves the reminder for the next run.
		if (to.length) render ??= (await prepareEmail(ctx, EMAILS, "renewal-reminder"))!;
		const claimed = await store.updateIf(m.id, { where: { status: "active", nextReminderOn: m.data.nextReminderOn }, set: { remindersSent: sent, nextReminderOn: nextReminder(s, m.data.renewsOn, sent, addDays(day, 1)), memberName: name } });
		if (!claimed.applied || !ctx.email) continue;
		const vars = {
			member: name,
			plan: m.data.plan,
			scope: m.data.scope,
			renewsOn: m.data.renewsOn,
			daysLeft: left > 0 ? left : "",
			dueToday: left === 0 ? "yes" : "",
			overdue: left < 0 ? -left : "",
			amount: m.data.amountMinor ? money(m.data.amountMinor, m.data.currency) : "",
			note: s.reminderNote.trim(),
			sender: s.senderName,
		};
		for (const p of to) {
			await ctx.email.send({ to: p.email, ...(s.replyTo ? { replyTo: s.replyTo } : {}), ...render!({ ...vars, name: p.name }) });
			reminded++;
		}
		if (m.data.memberType === "organisation") await quietly(ctx, "activity", () => c.activity({ orgId: m.data.memberId, kind: "email", text: `Renewal reminder sent (${left} days before)`, by: "system", visibleToMember: false }));
	}
	const run: RenewalRun = { at: now.toISOString(), reminded, lapsed, ...(crmError ? { crmError } : {}) };
	await ctx.kv.set("state:renewals", run);
	return { reminded, lapsed, ...(crmError ? { crmError } : {}) };
}
