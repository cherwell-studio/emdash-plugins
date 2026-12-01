import type { PluginContext } from "emdash/plugin";

import { type Block, type Interaction, type T, type View, Refusal, blocks as b, elements as e, list, money, when } from "@cherwell/emdash-kit";
import { crm } from "./crm";
import { enqueue, progress, work } from "./importer";
import { type Membership, type Settings, addDays, plansOf, scopesOf, terms, today } from "./model";
import { type RenewalRun, TermInput, cancelTerm, markPaid, recordTerm, runRenewals } from "./terms";

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const plan = (m: Pick<Membership, "plan" | "scope">) => `${m.plan}${m.scope ? ` (${m.scope})` : ""}`;
const nameOf = (m: Membership) => m.memberName || m.memberId;
const option = (t: T, x: { id: string; data: Membership }) => ({ label: `${nameOf(x.data)}: ${plan(x.data)}, ${x.data.startsOn} – ${x.data.renewsOn} (${t(`term.${x.data.status}`)})`, value: x.id });

interface Found {
	q: string;
	organisations: Array<{ id: string; name: string }>;
}

// ── Renewals ───────────────────────────────────────────────────────────────

function recordForm(t: T, s: Settings, found?: Found): Block[] {
	const plans = plansOf(s);
	const scopes = scopesOf(s);
	const out: Block[] = [b.context(t("terms.recordText")), b.form({ blockId: "find", fields: [e.textInput("q", t("terms.find"), found ? { initialValue: found.q } : {})], submit: { label: t("terms.findNow"), actionId: "find_org" } })];
	if (found && !found.organisations.length) out.push(b.banner({ title: t("terms.noMatch", { q: found.q }), variant: "alert" }));
	if (found?.organisations.length) {
		out.push(
			b.form({
				blockId: "record",
				fields: [
					e.combobox("orgId", t("field.organisation"), found.organisations.map((o) => ({ label: o.name, value: o.id })), { initialValue: found.organisations[0]!.id }),
					e.select("plan", t("field.plan"), plans.map((p) => ({ label: p, value: p })), { initialValue: plans[0] ?? "" }),
					...(scopes.length ? [e.select("scope", t("field.scope"), scopes.map((x) => ({ label: x, value: x })), { initialValue: scopes[0]! })] : []),
					e.dateInput("startsOn", t("field.startsOn"), { initialValue: today(new Date(), s.timeZone) }),
					e.numberInput("amount", `${t("field.amount")} (${s.currency})`, { min: 0 }),
					e.textInput("invoiceRef", t("field.invoiceRef")),
					e.toggle("paid", t("field.paid")),
				],
				submit: { label: t("terms.recordNow"), actionId: "record" },
			}),
		);
	}
	return out;
}

async function renewalsView(ctx: PluginContext, t: T, s: Settings, found?: Found): Promise<View> {
	const store = terms(ctx);
	const day = today(new Date(), s.timeZone);
	const [soon, pending, lapsedList, active, pendingCount, lapsedCount, last] = await Promise.all([
		store.query({ where: { status: "active", renewsOn: { lte: addDays(day, 90) } }, orderBy: { renewsOn: "asc" }, limit: 50 }),
		store.query({ where: { status: "pending" }, orderBy: { renewsOn: "asc" }, limit: 50 }),
		store.query({ where: { status: "lapsed" }, orderBy: { renewsOn: "desc" }, limit: 20 }),
		store.count({ status: "active" }),
		store.count({ status: "pending" }),
		store.count({ status: "lapsed" }),
		ctx.kv.get<RenewalRun>("state:renewals"),
	]);
	const live = [...pending.items, ...soon.items, ...lapsedList.items];
	const out: Block[] = [
		b.header(t("renewals.title")),
		b.context(t("renewals.intro", { days: list(s.reminderDays).join(", "), grace: s.graceDays })),
		...(s.crmKey ? [] : [b.banner({ title: t("renewals.noKey"), variant: "alert" })]),
		b.stats([
			{ label: t("renewals.stats.active"), value: String(active) },
			{ label: t("renewals.stats.soon"), value: String(soon.items.length) },
			{ label: t("renewals.stats.pending"), value: String(pendingCount) },
			{ label: t("renewals.stats.lapsed"), value: String(lapsedCount), trend: lapsedCount ? "down" : "neutral" },
		]),
		...(last ? [b.context(t("renewals.last", { when: when(last.at) }))] : []),
		...(last?.crmError ? [b.banner({ title: t("renewals.crmDown", { code: last.crmError }), variant: "alert" })] : []),
		b.actions([e.button("run_renewals", t("renewals.run"))]),
		b.header(t("renewals.pending")),
		b.table({
			columns: [
				{ key: "member", label: t("col.member") },
				{ key: "plan", label: t("col.plan") },
				{ key: "term", label: t("field.term") },
				{ key: "amount", label: t("col.amount") },
				{ key: "invoice", label: t("col.invoice") },
			],
			rows: pending.items.map(({ data }) => ({ member: nameOf(data), plan: plan(data), term: `${data.startsOn} – ${data.renewsOn}`, amount: data.amountMinor ? money(data.amountMinor, data.currency) : "", invoice: data.invoiceRef ?? "" })),
			pageActionId: "pending_page",
			emptyText: t("renewals.pending.empty"),
		}),
		...(pending.items.length
			? [
					b.form({
						blockId: "pay",
						fields: [e.combobox("termId", t("field.term"), pending.items.map((x) => option(t, x)), { initialValue: pending.items[0]!.id }), e.dateInput("paidOn", t("field.paidOn"), { initialValue: day })],
						submit: { label: t("terms.payNow"), actionId: "pay" },
					}),
				]
			: []),
		b.header(t("renewals.soon")),
		b.table({
			columns: [
				{ key: "member", label: t("col.member") },
				{ key: "plan", label: t("col.plan") },
				{ key: "renews", label: t("col.renews") },
				{ key: "reminded", label: t("col.reminded") },
			],
			rows: soon.items.map(({ data }) => ({ member: nameOf(data), plan: plan(data), renews: data.renewsOn, reminded: data.remindersSent.map((d) => `${d}d`).join(", ") })),
			pageActionId: "soon_page",
			emptyText: t("renewals.soon.empty"),
		}),
		b.header(t("renewals.lapsed")),
		b.table({
			columns: [
				{ key: "member", label: t("col.member") },
				{ key: "plan", label: t("col.plan") },
				{ key: "renews", label: t("col.renews") },
			],
			rows: lapsedList.items.map(({ data }) => ({ member: nameOf(data), plan: plan(data), renews: data.renewsOn })),
			pageActionId: "lapsed_page",
			emptyText: t("renewals.lapsed.empty"),
		}),
		b.accordion({ label: t("terms.record"), defaultOpen: !!found, blocks: recordForm(t, s, found) }),
	];
	if (live.length) {
		out.push(
			b.accordion({
				label: t("terms.end"),
				blocks: [b.context(t("terms.endText")), b.form({ blockId: "end", fields: [e.combobox("termId", t("field.term"), live.map((x) => option(t, x)))], submit: { label: t("terms.endNow"), actionId: "cancel_term" } })],
			}),
		);
	}
	return { blocks: out };
}

// ── Import and widget ──────────────────────────────────────────────────────

async function importView(ctx: PluginContext, t: T): Promise<View> {
	const q = await progress(ctx);
	const out: Block[] = [b.header(t("import.title")), b.context(t("import.intro"))];
	if (q?.total) {
		out.push(b.stats([{ label: t("import.progress", { done: q.done, total: q.total, skipped: q.skipped }), value: `${Math.round(((q.done + q.skipped) / q.total) * 100)}%` }]));
		if (q.errors.length) out.push(b.context(q.errors.slice(0, 10).map((x) => x.replace(/: (\w+)$/, (_, c: string) => `: ${t(`error.${c}`)}`)).join(" · ")));
		if (q.rows.length) out.push(b.actions([e.button("import_work", t("import.continue"))]));
	}
	out.push(b.form({ blockId: "import", fields: [e.textInput("csv", t("import.csv"), { multiline: true })], submit: { label: t("import.submit"), actionId: "import" } }));
	return { blocks: out };
}

async function widget(ctx: PluginContext, t: T, s: Settings): Promise<View> {
	const store = terms(ctx);
	const day = today(new Date(), s.timeZone);
	const [active, renewing, pending, lapsed] = await Promise.all([store.count({ status: "active" }), store.count({ status: "active", renewsOn: { lte: addDays(day, 30) } }), store.count({ status: "pending" }), store.count({ status: "lapsed" })]);
	return {
		blocks: [
			b.stats([
				{ label: t("widget.active"), value: String(active) },
				{ label: t("widget.renewing"), value: String(renewing) },
				{ label: t("widget.pending"), value: String(pending) },
				{ label: t("widget.lapsed"), value: String(lapsed) },
			]),
		],
	};
}

// ── Dispatcher ─────────────────────────────────────────────────────────────

// Every view is awaited inside the try below, so a refusal (a record that's gone, a CRM that can't be
// reached) becomes an error toast rather than a failed request.
export async function handleAdmin(ctx: PluginContext, t: T, s: Settings, i: Interaction, actor: string): Promise<View> {
	const toast = (view: View, ok: boolean, message: string): View => ({ ...view, toast: { type: ok ? "success" : "error", message } });
	let back: () => Promise<View> = () => renewalsView(ctx, t, s);
	try {
		if (i.type === "page_load") {
			if (i.page === "widget:overview") return await widget(ctx, t, s);
			if (i.page === "/import") return await importView(ctx, t);
			return await renewalsView(ctx, t, s);
		}
		if (i.type === "block_action") {
			if (i.action_id === "run_renewals") {
				const r = await runRenewals(ctx, s);
				return toast(await renewalsView(ctx, t, s), true, t("renewals.ran", r));
			}
			if (i.action_id === "import_work") {
				await work(ctx, s);
				return await importView(ctx, t);
			}
			return await renewalsView(ctx, t, s);
		}

		const v = (i.values ?? {}) as Record<string, unknown>;
		switch (i.action_id) {
			case "find_org": {
				const q = str(v.q).slice(0, 80);
				const res = await crm(ctx, s).organisations(q);
				return await renewalsView(ctx, t, s, { q, organisations: res.organisations.slice(0, 50).map((o) => ({ id: o.id, name: o.name })) });
			}
			case "record": {
				const p = TermInput.safeParse({ memberType: "organisation", memberId: str(v.orgId), plan: str(v.plan), scope: str(v.scope), startsOn: str(v.startsOn) || undefined, amount: Number(v.amount ?? 0) || 0, invoiceRef: str(v.invoiceRef) || undefined, paid: v.paid === true });
				if (!p.success) throw new Refusal("INVALID_INPUT");
				await recordTerm(ctx, s, p.data, actor);
				return toast(await renewalsView(ctx, t, s), true, t("terms.recorded"));
			}
			case "pay":
				await markPaid(ctx, s, str(v.termId), actor, str(v.paidOn) || undefined);
				return toast(await renewalsView(ctx, t, s), true, t("terms.paid"));
			case "cancel_term":
				await cancelTerm(ctx, s, str(v.termId), actor);
				return toast(await renewalsView(ctx, t, s), true, t("terms.ended"));
			case "import": {
				back = () => importView(ctx, t);
				const n = await enqueue(ctx, str(v.csv), actor);
				await work(ctx, s);
				return toast(await importView(ctx, t), true, t("import.queued", { count: n }));
			}
		}
		return await renewalsView(ctx, t, s);
	} catch (err) {
		const code = err instanceof Refusal ? err.code : "INTERNAL";
		if (!(err instanceof Refusal)) ctx.log.error("Memberships admin action failed", { action: i.type === "page_load" ? i.page : i.action_id });
		return toast(await back().catch(() => ({ blocks: [b.header(t("renewals.title"))] })), false, t(`error.${code}`));
	}
}
