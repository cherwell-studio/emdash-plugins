import type { PluginContext } from "emdash/plugin";

import { Refusal, budgetOf, parseCsv } from "@cherwell/emdash-kit";
import { type Settings, isDay, plansOf, terms } from "./model";
import { recordTerm } from "./terms";

/**
 * CSV import of membership terms as a background queue, a few rows per run
 * inside the call budget. Each row names a CRM organisation by `org_id`. A
 * row only records a term when the organisation has no pending or active
 * term for that scope already, so importing twice never restarts anyone's
 * year.
 *
 * Columns: org_id, plan, scope, starts_on, paid, amount, invoice_ref.
 */

interface Queue {
	rows: Array<Record<string, string>>;
	total: number;
	done: number;
	skipped: number;
	errors: string[];
	actor: string;
	startedAt: string;
}

const KEY = "import:queue";
/**
 * Host calls one row can take: the existing-terms check, the CRM lookup, the write and its record, then for
 * a paid term the activation, the member's other terms, a cancellation or two, the CRM's plans, a timeline
 * line and a record.
 */
export const CALLS_PER_ROW = 14;

export async function enqueue(ctx: PluginContext, csv: string, actor: string) {
	// Columns starting "_" are the queue's own bookkeeping: a file mustn't be able to set them.
	const rows = parseCsv(csv)
		.slice(0, 5000)
		.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !k.startsWith("_"))));
	const existing = await ctx.kv.get<Queue>(KEY);
	const queue: Queue = existing?.rows.length ? { ...existing, rows: [...existing.rows, ...rows], total: existing.total + rows.length } : { rows, total: rows.length, done: 0, skipped: 0, errors: [], actor, startedAt: new Date().toISOString() };
	await ctx.kv.set(KEY, queue);
	return rows.length;
}

export const progress = (ctx: PluginContext) => ctx.kv.get<Queue>(KEY);

async function importRow(ctx: PluginContext, s: Settings, r: Record<string, string>, actor: string) {
	const orgId = (r.org_id ?? "").trim();
	if (!/^[A-Za-z0-9_-]{1,40}$/.test(orgId)) throw new Refusal("ORG_REQUIRED");
	const plan = (r.plan ?? "").trim();
	if (!plansOf(s).includes(plan)) throw new Refusal("PLAN_UNKNOWN");
	const startsOn = (r.starts_on ?? "").trim();
	if (startsOn && !isDay(startsOn)) throw new Refusal("INVALID_INPUT");
	const amountText = (r.amount ?? "").trim();
	const amount = amountText ? Number(amountText) : undefined;
	if (amount !== undefined && !(Number.isFinite(amount) && amount >= 0 && amount <= 1_000_000)) throw new Refusal("INVALID_INPUT");
	const scope = (r.scope ?? "").trim();
	const existing = await terms(ctx).query({ where: { memberId: orgId }, limit: 50 });
	if (existing.items.some((m) => m.data.memberType === "organisation" && m.data.scope === scope && ["pending", "active"].includes(m.data.status))) return;
	const invoiceRef = (r.invoice_ref ?? "").trim().slice(0, 80);
	await recordTerm(ctx, s, { memberType: "organisation", memberId: orgId, plan, scope, startsOn: startsOn || undefined, amount, invoiceRef: invoiceRef || undefined, paid: /^(yes|true|1)$/i.test((r.paid ?? "").trim()) }, actor);
}

export async function work(ctx: PluginContext, s: Settings) {
	const queue = await ctx.kv.get<Queue>(KEY);
	if (!queue?.rows.length) return { processed: 0, left: 0 };
	const budget = budgetOf(ctx);
	let processed = 0;
	while (queue.rows.length && budget.fits(CALLS_PER_ROW + 1)) {
		const row = queue.rows.shift()!;
		const line = queue.done + queue.skipped + 2;
		try {
			await importRow(ctx, s, row, queue.actor);
			queue.done++;
		} catch (err) {
			const code = err instanceof Refusal ? err.code : "INTERNAL";
			// The CRM couldn't be reached or refused the key: put the row back and stop until the next run.
			if (code === "UNAVAILABLE" || code === "SERVICE_KEY") {
				queue.rows.unshift(row);
				break;
			}
			queue.skipped++;
			if (queue.errors.length < 30) queue.errors.push(`Row ${line}: ${code}`);
		}
		processed++;
	}
	await ctx.kv.set(KEY, queue);
	return { processed, left: queue.rows.length };
}
