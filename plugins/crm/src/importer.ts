import type { PluginContext } from "emdash/plugin";

import { Refusal, budgetOf, parseCsv } from "@cherwell/emdash-kit";
import { type Settings, plansOf, rankOf, stores } from "./model";
import { recordTerm } from "./memberships";
import { OrgInput, addToOrganisation, createOrganisation, ensurePerson, linkOf, updateOrganisation } from "./records";

/**
 * CSV import as a background queue, a few rows per run inside the call
 * budget. Rows match an existing organisation by `id` or by exact email;
 * anything else is new. A membership column only records a term when the
 * organisation has none for that scope already, so importing twice never
 * restarts anyone's year.
 *
 * Columns: id, name, status, email, phone, website, line1, town, postcode,
 * country, tags (; separated), entry, plan, scope, starts_on, paid,
 * contact_name, contact_email, contact_role, contact_job_title,
 * and custom_<key> for custom fields.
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
/** Each row runs as up to three steps, with what each costs at most in host calls. */
type Step = "org" | "contact" | "plan";
const COST: Record<Step, number> = { org: 9, contact: 8, plan: 15 };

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

async function orgStep(ctx: PluginContext, s: Settings, r: Record<string, string>, actor: string): Promise<string> {
	const custom = Object.fromEntries(Object.entries(r).filter(([k, v]) => k.startsWith("custom_") && v).map(([k, v]) => [k.slice(7), v]));
	const fields = {
		name: r.name,
		...(r.status ? { status: r.status } : {}),
		...(r.email ? { email: r.email } : {}),
		...(r.phone ? { phone: r.phone } : {}),
		...(r.website ? { website: r.website } : {}),
		...(r.line1 || r.town || r.postcode ? { address: { line1: r.line1 || undefined, town: r.town || undefined, postcode: r.postcode || undefined, country: r.country || undefined } } : {}),
		...(r.tags ? { tags: r.tags.split(";").map((t) => t.trim()).filter(Boolean) } : {}),
		...(Object.keys(custom).length ? { custom } : {}),
	};
	const p = OrgInput.safeParse(fields);
	if (!p.success) throw new Refusal("INVALID_INPUT");
	const { orgs } = stores(ctx);
	let orgId = r.id && (await orgs.exists(r.id)) ? r.id : null;
	if (!orgId && p.data.email) orgId = (await orgs.query({ where: { email: p.data.email }, limit: 1 })).items[0]?.id ?? null;
	const entries = r.entry && /^[a-z][a-z0-9_]*:[A-Za-z0-9_-]{1,64}$/.test(r.entry) ? [r.entry] : [];
	if (orgId) {
		const current = await orgs.get(orgId);
		await updateOrganisation(ctx, s, orgId, { ...p.data, ...(entries.length && current && !current.entries.includes(entries[0]!) ? { entries: [...current.entries, ...entries] } : {}) }, actor);
	} else orgId = (await createOrganisation(ctx, s, { ...p.data, entries }, actor)).id;
	return orgId;
}

async function contactStep(ctx: PluginContext, s: Settings, r: Record<string, string>, orgId: string, actor: string) {
	const role = r.contact_role && rankOf(s, r.contact_role) !== Number.MAX_SAFE_INTEGER ? r.contact_role : s.contactRole;
	const email = r.contact_email!.toLowerCase();
	if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Refusal("INVALID_INPUT");
	const person = await ensurePerson(ctx, s, { email, name: r.contact_name || undefined }, actor, true);
	if (!(await linkOf(ctx, orgId, person.id))) await addToOrganisation(ctx, orgId, person.id, { role, jobTitle: r.contact_job_title || null, primary: true }, actor);
}

async function planStep(ctx: PluginContext, s: Settings, r: Record<string, string>, orgId: string, actor: string) {
	if (!plansOf(s).includes(r.plan!)) throw new Refusal("PLAN_UNKNOWN");
	const scope = r.scope ?? "";
	const existing = await stores(ctx).memberships.query({ where: { memberId: orgId }, limit: 20 });
	if (existing.items.some((m) => m.data.scope === scope && ["pending", "active"].includes(m.data.status))) return;
	await recordTerm(ctx, s, { memberType: "organisation", memberId: orgId, plan: r.plan!, scope, startsOn: /^\d{4}-\d{2}-\d{2}$/.test(r.starts_on ?? "") ? r.starts_on : undefined, paid: /^(yes|true|1)$/i.test(r.paid ?? "") }, actor);
}

export async function work(ctx: PluginContext, s: Settings) {
	const queue = await ctx.kv.get<Queue>(KEY);
	if (!queue?.rows.length) return { processed: 0, left: 0 };
	const budget = budgetOf(ctx);
	let processed = 0;
	while (queue.rows.length && budget.fits(COST[(queue.rows[0]!._step ?? "org") as Step] + 1)) {
		const row = queue.rows.shift()!;
		const step = (row._step ?? "org") as Step;
		const line = row._line ?? String(queue.done + queue.skipped + 2);
		try {
			if (step === "org") {
				if (!row.name) throw new Refusal("NAME_REQUIRED");
				const orgId = await orgStep(ctx, s, row, queue.actor);
				// Follow-up steps go to the front, so a row finishes before the next starts.
				const next: Array<Record<string, string>> = [];
				if (row.contact_email) next.push({ ...row, _step: "contact", _orgId: orgId, _line: line });
				if (row.plan) next.push({ ...row, _step: "plan", _orgId: orgId, _line: line });
				queue.rows.unshift(...next);
				if (!next.length) queue.done++;
			} else {
				if (step === "contact") await contactStep(ctx, s, row, row._orgId!, queue.actor);
				else await planStep(ctx, s, row, row._orgId!, queue.actor);
				const more = queue.rows[0]?._orgId === row._orgId && queue.rows[0]?._line === line;
				if (!more) queue.done++;
			}
		} catch (err) {
			queue.skipped++;
			if (step !== "org") queue.rows = queue.rows.filter((x) => !(x._orgId === row._orgId && x._line === line));
			if (queue.errors.length < 30) queue.errors.push(`Row ${line}: ${err instanceof Refusal ? err.code : "INTERNAL"}`);
		}
		processed++;
	}
	await ctx.kv.set(KEY, queue);
	return { processed, left: queue.rows.length };
}
