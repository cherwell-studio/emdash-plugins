import type { PluginContext } from "emdash/plugin";
import { z } from "zod";

import { Refusal, audit, budgetOf, emit, id, list, money } from "@cherwell/emdash-kit";
import { type Membership, type Settings, NEVER, addDays, addMonths, daysBetween, isDay, plansOf, scopesOf, stores, today } from "./model";
import { currentLinks, logActivity } from "./records";

/**
 * Membership terms. Recording a term never ends another until it's paid: an
 * unpaid renewal sits as "pending" beside the active term, and marking it
 * paid activates it and closes the old one. Reminders go out at the days
 * before renewal in settings, to the billing role, else the primary contact.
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

export async function recordTerm(ctx: PluginContext, s: Settings, input: TermInput, actor: string) {
	const { orgs, people, memberships } = stores(ctx);
	if (!plansOf(s).includes(input.plan)) throw new Refusal("PLAN_UNKNOWN");
	const scopes = scopesOf(s);
	if (input.scope && !scopes.includes(input.scope)) throw new Refusal("SCOPE_UNKNOWN");
	if (scopes.length && !input.scope) throw new Refusal("SCOPE_REQUIRED");
	const member = input.memberType === "organisation" ? await orgs.get(input.memberId) : await people.get(input.memberId);
	if (!member) throw new Refusal("NOT_FOUND");
	const startsOn = input.startsOn ?? today(new Date(), s.timeZone);
	const renewsOn = addMonths(startsOn, s.termMonths);
	const term: Membership = {
		memberType: input.memberType,
		memberId: input.memberId,
		scope: input.scope ?? "",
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
	const termId = id("mem");
	await memberships.put(termId, term);
	await audit(ctx, actor, "membership.create", termId, null, { plan: term.plan, scope: term.scope, startsOn, renewsOn });
	await emit(ctx, "crm.membership.created", { id: termId, ...term });
	if (input.paid) await markPaid(ctx, s, termId, actor);
	return termId;
}

/** Activate a pending term and close earlier ones for the same member and scope. */
export async function markPaid(ctx: PluginContext, s: Settings, termId: string, actor: string, paidOn = today(new Date(), s.timeZone)) {
	if (!isDay(paidOn)) throw new Refusal("INVALID_INPUT");
	const { orgs, memberships } = stores(ctx);
	const term = await memberships.get(termId);
	if (!term) throw new Refusal("NOT_FOUND");
	const res = await memberships.updateIf(termId, {
		where: { status: "pending" },
		set: { status: "active", paidOn, nextReminderOn: nextReminder(s, term.renewsOn, [], today(new Date(), s.timeZone)) },
	});
	if (!res.applied) throw new Refusal("NOT_PENDING");
	const others = await memberships.query({ where: { memberId: term.memberId }, limit: 50 });
	for (const m of others.items) {
		if (m.id !== termId && m.data.scope === term.scope && (m.data.status === "active" || m.data.status === "lapsed")) {
			await memberships.updateIf(m.id, { where: { status: m.data.status }, set: { status: "cancelled", nextReminderOn: NEVER } });
		}
	}
	if (term.memberType === "organisation") {
		await orgs.updateIf(term.memberId, { where: { status: { in: ["prospect", "lapsed"] } }, set: { status: "active", updatedAt: new Date().toISOString() } });
		await logActivity(ctx, term.memberId, { kind: "system", text: `Membership: ${term.plan}${term.scope ? ` (${term.scope})` : ""}, ${term.startsOn} to ${term.renewsOn}`, by: actor, byName: null, visibleToMember: true });
	}
	await audit(ctx, actor, "membership.paid", termId, { status: "pending" }, { status: "active", paidOn });
	await emit(ctx, "crm.membership.activated", { id: termId, ...term, status: "active", paidOn });
}

export async function cancelTerm(ctx: PluginContext, termId: string, actor: string) {
	const res = await stores(ctx).memberships.updateIf(termId, { where: { status: { in: ["pending", "active", "lapsed"] } }, set: { status: "cancelled", nextReminderOn: NEVER } });
	if (!res.applied) throw new Refusal("NOT_FOUND");
	await audit(ctx, actor, "membership.cancel", termId);
	await emit(ctx, "crm.membership.cancelled", { id: termId });
}

/** Active plan per scope ("" when scopes aren't used) for a member. */
export async function activePlans(ctx: PluginContext, memberId: string): Promise<Record<string, string>> {
	const out: Record<string, string> = {};
	for (const m of (await stores(ctx).memberships.query({ where: { memberId }, limit: 50 })).items) {
		if (m.data.status === "active") out[m.data.scope] = m.data.plan;
	}
	return out;
}

const CALLS_PER_REMINDER = 8;
const CALLS_PER_LAPSE = 5;

/** One budgeted pass of reminders and lapses. Run from cron every hour; safe to run more often. */
export async function runRenewals(ctx: PluginContext, s: Settings, now = new Date()) {
	const { orgs, people, memberships } = stores(ctx);
	const day = today(now, s.timeZone);
	const budget = budgetOf(ctx);
	let reminded = 0;
	let lapsed = 0;

	const lapsing = await memberships.query({ where: { status: "active", renewsOn: { lt: addDays(day, -s.graceDays) } }, orderBy: { renewsOn: "asc" }, limit: 5 });
	for (const m of lapsing.items) {
		if (!budget.fits(CALLS_PER_LAPSE)) break;
		const res = await memberships.updateIf(m.id, { where: { status: "active" }, set: { status: "lapsed", nextReminderOn: NEVER } });
		if (!res.applied) continue;
		lapsed++;
		if (m.data.memberType === "organisation") {
			const stillActive = Object.keys(await activePlans(ctx, m.data.memberId)).length > 0;
			if (!stillActive) await orgs.updateIf(m.data.memberId, { where: { status: "active" }, set: { status: "lapsed", updatedAt: new Date().toISOString() } });
			await logActivity(ctx, m.data.memberId, { kind: "system", text: `Membership lapsed (renewal was ${m.data.renewsOn})`, by: "system", byName: null, visibleToMember: true });
		}
		await emit(ctx, "crm.membership.lapsed", { id: m.id, ...m.data, status: "lapsed" });
	}

	const due = await memberships.query({ where: { status: "active", nextReminderOn: { lte: day } }, orderBy: { nextReminderOn: "asc" }, limit: 3 });
	for (const m of due.items) {
		if (!budget.fits(CALLS_PER_REMINDER)) break;
		const left = daysBetween(day, m.data.renewsOn);
		// Every threshold already passed counts as sent, so a late first run sends one reminder, not four.
		const sent = [...new Set([...m.data.remindersSent, ...reminderDays(s).filter((d) => left <= d)])];
		const claimed = await memberships.updateIf(m.id, { where: { status: "active", nextReminderOn: m.data.nextReminderOn }, set: { remindersSent: sent, nextReminderOn: nextReminder(s, m.data.renewsOn, sent, addDays(day, 1)) } });
		if (!claimed.applied || !ctx.email) continue;
		let to: Array<{ name: string; email: string }> = [];
		let memberName = "";
		if (m.data.memberType === "person") {
			const p = await people.get(m.data.memberId);
			if (p) to = [p];
			memberName = p?.name ?? "";
		} else {
			const [org, links] = await Promise.all([orgs.get(m.data.memberId), currentLinks(ctx, { orgId: m.data.memberId })]);
			memberName = org?.name ?? "";
			const billing = links.filter((l) => l.data.role === s.billingRole);
			const chosen = (billing.length ? billing : links.filter((l) => l.data.primary)).slice(0, 3);
			to = [...(await people.getMany(chosen.map((l) => l.data.personId))).values()];
		}
		const amount = m.data.amountMinor ? ` (${money(m.data.amountMinor, m.data.currency)} last term)` : "";
		for (const p of to) {
			await ctx.email.send({
				to: p.email,
				...(s.replyTo ? { replyTo: s.replyTo } : {}),
				subject: left > 0 ? `${memberName}: membership renews in ${left} days` : left === 0 ? `${memberName}: membership renews today` : `${memberName}: membership renewal is overdue`,
				text: `Hello ${p.name},\n\nYour ${m.data.plan} membership${m.data.scope ? ` (${m.data.scope})` : ""} ${left >= 0 ? "renews" : "was due to renew"} on ${m.data.renewsOn}${amount}.\n\n${s.reminderNote.trim() ? `${s.reminderNote.trim()}\n\n` : ""}Reply to this email if anything has changed.\n${s.senderName ? `\n${s.senderName}\n` : ""}`,
			});
			reminded++;
		}
		if (m.data.memberType === "organisation") await logActivity(ctx, m.data.memberId, { kind: "email", text: `Renewal reminder sent (${left} days before)`, by: "system", byName: null, visibleToMember: false });
	}
	await ctx.kv.set("state:renewals", { at: now.toISOString(), reminded, lapsed });
	return { reminded, lapsed };
}
