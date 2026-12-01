import type { PluginContext } from "emdash/plugin";

import { Refusal, budgetOf, parseCsv } from "@cherwell/emdash-kit";
import { type Settings, LinkInput, createLink } from "./links";

/**
 * CSV import as a queue: rows wait in KV and are created a few at a time,
 * from cron or the admin's "Process more" button, inside the call budget.
 */

interface Queue {
	rows: Array<Record<string, string>>;
	done: number;
	skipped: number;
	total: number;
	actor: string | null;
	errors: string[];
}

const KEY = "import:queue";
const CALLS_PER_ROW = 5;
const MAX_ROWS = 5000;

export async function enqueue(ctx: PluginContext, csv: string, actor: string | null) {
	const existing = await ctx.kv.get<Queue>(KEY);
	// The whole queue is one KV value, so it's capped, not just each paste.
	const waiting = existing?.rows.length ?? 0;
	const rows = parseCsv(csv).slice(0, Math.max(0, MAX_ROWS - waiting));
	const queue: Queue = existing && existing.rows.length ? { ...existing, rows: [...existing.rows, ...rows], total: existing.total + rows.length } : { rows, done: 0, skipped: 0, total: rows.length, actor, errors: [] };
	await ctx.kv.set(KEY, queue);
	return rows.length;
}

export async function progress(ctx: PluginContext) {
	return ctx.kv.get<Queue>(KEY);
}

/** Create as many queued links as the budget allows. */
export async function work(ctx: PluginContext, s: Settings) {
	const queue = await ctx.kv.get<Queue>(KEY);
	if (!queue || !queue.rows.length) return { processed: 0, left: 0 };
	const budget = budgetOf(ctx);
	let processed = 0;
	while (queue.rows.length && budget.fits(CALLS_PER_ROW + 1)) {
		const row = queue.rows.shift()!;
		const parsed = LinkInput.safeParse({
			target: row.target,
			code: row.code,
			scope: row.scope,
			title: row.title,
			campaign: row.campaign,
			utmSource: row.utm_source,
			utmMedium: row.utm_medium,
			utmCampaign: row.utm_campaign,
			expiresOn: row.expires,
		});
		try {
			if (!parsed.success) throw new Refusal("INVALID_INPUT");
			await createLink(ctx, s, parsed.data, queue.actor);
			queue.done++;
		} catch (err) {
			queue.skipped++;
			if (queue.errors.length < 20) queue.errors.push(`${row.code || row.target || "row"}: ${err instanceof Refusal ? err.code : "INTERNAL"}`);
		}
		processed++;
	}
	await ctx.kv.set(KEY, queue);
	return { processed, left: queue.rows.length };
}

export async function clear(ctx: PluginContext) {
	await ctx.kv.delete(KEY);
}
