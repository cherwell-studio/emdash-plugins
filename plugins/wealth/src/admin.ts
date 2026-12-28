import type { PluginContext } from "emdash/plugin";

import { type Block, type Interaction, type T, type View, Refusal, blocks as b, cursorOf, elements as e, money, when } from "@cherwell/emdash-kit";
import { crm } from "./crm";
import { type Analysis, SEVERITY_RANK, analyzePlan, checksText, milestones, pct, projectionSeries, retirementAt, reviewState } from "./finance";
import { type Plan, type PlanStatus, type Settings, MAX_GOALS, addDays, addMonths, fromMinor, nameKey, plans, today } from "./model";
import { GoalInput, PlanCreate, PlanUpdate, ReviewInput, addGoal, createPlan, getPlan, recordReview, removeGoal, updatePlan } from "./plans";

const STATUSES: PlanStatus[] = ["draft", "active", "archived"];
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const num = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0));

interface Found {
	q: string;
	organisations: Array<{ id: string; name: string }>;
}

interface BookItem {
	id: string;
	plan: Plan;
	analysis: Analysis;
}

/** Load the book once (newest review date first, up to 100 plans) and run every plan check. */
async function loadBook(ctx: PluginContext, s: Settings, t: T, day: string): Promise<BookItem[]> {
	const res = await plans(ctx).query({ orderBy: { nextReviewOn: "asc" }, limit: 100 });
	return res.items.map(({ id, data }) => ({ id, plan: data, analysis: analyzePlan(data, s, day, t) }));
}

function summarize(book: BookItem[], day: string) {
	const open = book.filter((x) => x.plan.status !== "archived");
	const active = book.filter((x) => x.plan.status === "active");
	return {
		open,
		active,
		netWorthMinor: active.reduce((n, x) => n + x.analysis.netWorthMinor, 0),
		withErrors: open.filter((x) => x.analysis.errors > 0).length,
		due: open.filter((x) => x.plan.nextReviewOn <= addDays(day, 30)).length,
		errors: open.reduce((n, x) => n + x.analysis.errors, 0),
		warnings: open.reduce((n, x) => n + x.analysis.warnings, 0),
		infos: open.reduce((n, x) => n + x.analysis.infos, 0),
	};
}

// ── Dashboard ──────────────────────────────────────────────────────────────

async function dashboardView(ctx: PluginContext, t: T, s: Settings): Promise<View> {
	const day = today(new Date(), s.timeZone);
	const book = await loadBook(ctx, s, t, day);
	const sum = summarize(book, day);
	const out: Block[] = [
		b.header(t("dashboard.title")),
		b.context(t("dashboard.intro")),
		...(s.crmKey ? [] : [b.banner({ title: t("dashboard.noKey"), variant: "alert" })]),
		b.stats([
			{ label: t("dashboard.stats.clients"), value: String(sum.active.length) },
			{ label: t("dashboard.stats.netWorth"), value: money(sum.netWorthMinor, s.currency) },
			{ label: t("dashboard.stats.errors"), value: String(sum.withErrors) },
			{ label: t("dashboard.stats.reviews"), value: String(sum.due) },
		]),
	];
	if (!book.length) {
		out.push(b.empty({ title: t("dashboard.empty.title"), description: t("dashboard.empty.text") }));
		return { blocks: out };
	}

	const findings = sum.open
		.flatMap((x) => x.analysis.findings.map((finding) => ({ client: x.plan.clientName, finding })))
		.sort((a, b) => SEVERITY_RANK[a.finding.severity] - SEVERITY_RANK[b.finding.severity] || a.client.localeCompare(b.client) || a.finding.code.localeCompare(b.finding.code));
	out.push(
		b.header(t("dashboard.findings.title")),
		b.context(t("dashboard.findings.intro", { errors: sum.errors, warnings: sum.warnings, infos: sum.infos })),
		b.stats([
			{ label: t("dashboard.findings.errors"), value: String(sum.errors) },
			{ label: t("dashboard.findings.warnings"), value: String(sum.warnings) },
			{ label: t("dashboard.findings.infos"), value: String(sum.infos) },
		]),
		b.table({
			columns: [
				{ key: "client", label: t("col.client") },
				{ key: "severity", label: t("col.severity") },
				{ key: "rule", label: t("col.rule") },
				{ key: "finding", label: t("col.finding") },
			],
			rows: findings.slice(0, 12).map(({ client, finding }) => ({ client, severity: t(`severity.${finding.severity}`), rule: finding.rule, finding: finding.detail })),
			pageActionId: "dashboard_page",
			emptyText: t("dashboard.findings.empty"),
		}),
		b.header(t("dashboard.reviews.title")),
		b.table({
			columns: [
				{ key: "client", label: t("col.client") },
				{ key: "next", label: t("col.nextReview") },
				{ key: "state", label: t("col.state") },
			],
			rows: sum.open
				.slice()
				.sort((a, b) => a.plan.nextReviewOn.localeCompare(b.plan.nextReviewOn) || a.plan.clientName.localeCompare(b.plan.clientName))
				.slice(0, 10)
				.map((x) => ({ client: x.plan.clientName, next: x.plan.nextReviewOn, state: reviewState(x.plan.nextReviewOn, day, t) })),
			pageActionId: "dashboard_page",
			emptyText: t("dashboard.reviews.empty"),
		}),
	);
	const openPlans = sum.open.slice().sort((a, b) => a.plan.clientNameKey.localeCompare(b.plan.clientNameKey));
	if (openPlans.length) {
		out.push(
			b.form({
				blockId: "open",
				fields: [e.combobox("planId", t("plans.open"), openPlans.map((x) => ({ label: `${x.plan.clientName} (${t(`status.${x.plan.status}`)})`, value: x.id })))],
				submit: { label: t("common.open"), actionId: "open_plan" },
			}),
		);
	}
	return { blocks: out };
}

async function widget(ctx: PluginContext, t: T, s: Settings): Promise<View> {
	const day = today(new Date(), s.timeZone);
	const sum = summarize(await loadBook(ctx, s, t, day), day);
	return {
		blocks: [
			b.stats([
				{ label: t("widget.clients"), value: String(sum.active.length) },
				{ label: t("widget.netWorth"), value: money(sum.netWorthMinor, s.currency) },
				{ label: t("widget.errors"), value: String(sum.withErrors) },
				{ label: t("widget.reviews"), value: String(sum.due) },
			]),
		],
	};
}

// ── Plans list and creation ────────────────────────────────────────────────

function planFields(t: T, s: Settings, plan?: Plan) {
	const amount = (id: string, label: string, minor?: number) => e.numberInput(id, `${t(label)} (${s.currency})`, { min: 0, ...(minor === undefined ? {} : { initialValue: fromMinor(minor) }) });
	const value = <T>(v: T | undefined) => (v === undefined ? {} : { initialValue: v });
	return [
		e.numberInput("age", t("field.age"), { min: 18, max: 100, ...(plan ? { initialValue: plan.age } : {}) }),
		e.numberInput("retireAge", t("field.retireAge"), { min: 19, max: 100, ...(plan ? { initialValue: plan.retireAge } : {}) }),
		amount("annualIncome", "field.annualIncome", plan?.annualIncomeMinor),
		amount("annualExpenses", "field.annualExpenses", plan?.annualExpensesMinor),
		amount("annualSavings", "field.annualSavings", plan?.annualSavingsMinor),
		amount("cash", "field.cash", plan?.cashMinor),
		amount("investments", "field.investments", plan?.investmentsMinor),
		amount("otherAssets", "field.otherAssets", plan?.otherAssetsMinor),
		amount("debts", "field.debts", plan?.debtsMinor),
		e.numberInput("debtRate", t("field.debtRate"), { min: 0, max: 100, ...value(plan?.debtRate) }),
		e.dateInput("nextReviewOn", t("field.nextReviewOn"), { initialValue: plan ? plan.nextReviewOn : addMonths(today(new Date(), s.timeZone), s.reviewMonths) }),
	];
}

async function plansView(ctx: PluginContext, t: T, s: Settings, found?: Found, filter: { q?: string; status?: string } = {}, cursor?: string): Promise<View> {
	const store = plans(ctx);
	const day = today(new Date(), s.timeZone);
	const status = filter.status && STATUSES.includes(filter.status as PlanStatus) ? filter.status : "";
	const where: Record<string, unknown> = {};
	if (status) where.status = status;
	if (filter.q) where.clientNameKey = { startsWith: nameKey(filter.q) };
	const [page, active, draft, archived] = await Promise.all([
		store.query({ where: where as never, orderBy: { clientNameKey: "asc" }, limit: 50, cursor }),
		store.count({ status: "active" }),
		store.count({ status: "draft" }),
		store.count({ status: "archived" }),
	]);
	const total = active + draft + archived;
	const out: Block[] = [
		b.header(t("plans.title")),
		b.context(t("plans.intro", { currency: s.currency })),
		...(s.crmKey ? [] : [b.banner({ title: t("dashboard.noKey"), variant: "alert" })]),
		b.stats([
			{ label: t("plans.stats.active"), value: String(active) },
			{ label: t("plans.stats.draft"), value: String(draft) },
			{ label: t("plans.stats.archived"), value: String(archived) },
		]),
		b.form({
			blockId: "filter",
			fields: [
				e.textInput("q", t("plans.filter.q"), filter.q ? { initialValue: filter.q } : {}),
				e.select("status", t("plans.filter.status"), [{ label: t("plans.filter.any"), value: "" }, ...STATUSES.map((x) => ({ label: t(`status.${x}`), value: x }))], { initialValue: status }),
			],
			submit: { label: t("plans.filter.apply"), actionId: "filter" },
		}),
	];
	if (total === 0 && !page.items.length) out.push(b.empty({ title: t("plans.empty.title"), description: t("plans.empty.text") }));
	else {
		out.push(
			b.table({
				columns: [
					{ key: "client", label: t("col.client") },
					{ key: "status", label: t("col.status") },
					{ key: "netWorth", label: t("col.netWorth") },
					{ key: "retirement", label: t("col.atRetirement") },
					{ key: "checks", label: t("col.checks") },
					{ key: "next", label: t("col.nextReview") },
				],
				rows: page.items.map(({ data: plan }) => {
					const analysis = analyzePlan(plan, s, day, t);
					return {
						client: plan.clientName,
						status: t(`status.${plan.status}`),
						netWorth: money(analysis.netWorthMinor, s.currency),
						retirement: money(retirementAt(plan, s).projectedMinor, s.currency),
						checks: checksText(analysis, t),
						next: plan.nextReviewOn,
					};
				}),
				pageActionId: "plans_page",
				emptyText: t("plans.empty.title"),
				...(page.hasMore && page.cursor ? { nextCursor: page.cursor } : {}),
			}),
		);
		if (page.items.length) {
			out.push(
				b.form({
					blockId: "open",
					fields: [e.combobox("planId", t("plans.open"), page.items.map((p) => ({ label: `${p.data.clientName} (${t(`status.${p.data.status}`)})`, value: p.id })))],
					submit: { label: t("common.open"), actionId: "open_plan" },
				}),
			);
		}
	}

	const add: Block[] = [b.form({ blockId: "find", fields: [e.textInput("q", t("plans.add.search"), found ? { initialValue: found.q } : {})], submit: { label: t("plans.add.find"), actionId: "find_org" } })];
	if (found && !found.organisations.length) add.push(b.banner({ title: t("plans.noMatch", { q: found.q }), variant: "alert" }));
	if (found?.organisations.length) {
		add.push(
			b.context(t("plans.add.hint", { months: s.reviewMonths })),
			b.form({
				blockId: "create",
				fields: [
					e.combobox("orgId", t("plans.add.client"), found.organisations.map((o) => ({ label: o.name, value: o.id })), { initialValue: found.organisations[0]!.id }),
					e.select("status", t("field.status"), [{ label: t("status.active"), value: "active" }, { label: t("status.draft"), value: "draft" }], { initialValue: "active" }),
					...planFields(t, s),
				],
				submit: { label: t("plans.add.submit"), actionId: "create" },
			}),
		);
	}
	out.push(b.accordion({ label: t("plans.add"), defaultOpen: total === 0 || !!found, blocks: add }));
	return { blocks: out };
}

// ── One plan ───────────────────────────────────────────────────────────────

async function planView(ctx: PluginContext, t: T, s: Settings, planId: string): Promise<View> {
	const plan = await getPlan(ctx, planId);
	const day = today(new Date(), s.timeZone);
	const currentYear = Number(day.slice(0, 4));
	const analysis = analyzePlan(plan, s, day, t);
	const retirement = retirementAt(plan, s);
	const gapLabel = retirement.gapMinor > 0 ? t("field.shortfall") : t("field.surplus");

	const overview: Block[] = [
		b.stats([
			{ label: t("dashboard.findings.errors"), value: String(analysis.errors) },
			{ label: t("dashboard.findings.warnings"), value: String(analysis.warnings) },
			{ label: t("dashboard.findings.infos"), value: String(analysis.infos) },
		]),
		b.table({
			columns: [
				{ key: "severity", label: t("col.severity") },
				{ key: "rule", label: t("col.rule") },
				{ key: "finding", label: t("col.finding") },
			],
			rows: analysis.findings.map((f) => ({ severity: t(`severity.${f.severity}`), rule: f.rule, finding: f.detail })),
			pageActionId: "plan_findings_page",
			emptyText: t("findings.empty"),
		}),
		b.header(t("review.title")),
		...(plan.status === "archived"
			? [b.context(t("review.archived"))]
			: [
					b.context(t("review.intro", { months: s.reviewMonths })),
					b.form({
						blockId: "review",
						fields: [e.dateInput("reviewedOn", t("review.date"), { initialValue: day }), e.textInput("note", t("review.note"), { multiline: true })],
						submit: { label: t("review.submit"), actionId: `record_review:${planId}` },
					}),
				]),
		b.header(t("review.history")),
		b.table({
			columns: [
				{ key: "date", label: t("col.date") },
				{ key: "note", label: t("col.note") },
			],
			rows: plan.reviews.map((r) => ({ date: r.reviewedOn, note: r.note })),
			pageActionId: "plan_reviews_page",
			emptyText: t("review.empty"),
		}),
	];

	const edit: Block[] = [
		b.context(t("plan.formHint", { currency: s.currency })),
		b.form({
			blockId: "edit_plan",
			fields: [
				e.select("status", t("field.status"), STATUSES.map((x) => ({ label: t(`status.${x}`), value: x })), { initialValue: plan.status }),
				...planFields(t, s, plan),
			],
			submit: { label: t("common.save"), actionId: `save_plan:${planId}` },
		}),
	];

	const goals: Block[] = [
		b.context(t("goals.intro")),
		b.table({
			columns: [
				{ key: "goal", label: t("col.goal") },
				{ key: "target", label: t("col.target") },
				{ key: "year", label: t("col.targetYear") },
			],
			rows: plan.goals.map((g) => ({ goal: g.name, target: money(g.targetMinor, s.currency), year: String(g.targetYear) })),
			pageActionId: "plan_goals_page",
			emptyText: t("goals.empty"),
		}),
		...(plan.goals.length ? [b.actions(plan.goals.map((g) => e.button("remove_goal", `${t("goals.remove")}: ${g.name}`, { value: `${planId}|${g.id}` })))] : []),
		...(plan.goals.length < MAX_GOALS
			? [
					b.form({
						blockId: "add_goal",
						fields: [
							e.textInput("name", t("field.goalName")),
							e.numberInput("target", `${t("field.goalTarget")} (${s.currency})`, { min: 1 }),
							e.numberInput("targetYear", t("field.goalYear"), { min: 2000, max: currentYear + 50, initialValue: currentYear + 5 }),
						],
						submit: { label: t("goals.add"), actionId: `add_goal:${planId}` },
					}),
				]
			: [b.context(t("goals.full"))]),
	];

	const series = projectionSeries(plan, s);
	const chartData: [number, number][] = series.map(({ years, projectedMinor }) => [Date.UTC(currentYear + years, 0, 1), fromMinor(projectedMinor)]);
	const target = fromMinor(retirement.requiredMinor);
	const projection: Block[] = [
		b.context(t("projection.intro", { returnRate: pct(s.returnRate), inflationRate: pct(s.inflationRate), withdrawalRate: pct(s.withdrawalRate) })),
		b.timeseriesChart({
			series: [
				{ name: t("chart.projected"), data: chartData, color: "#4338CA" },
				{ name: t("chart.target"), data: chartData.map(([ts]) => [ts, target]), color: "#B45309" },
			],
			xAxisName: t("chart.x"),
			yAxisName: s.currency,
			height: 280,
			gradient: true,
		}),
		b.header(t("projection.milestones")),
		b.table({
			columns: [
				{ key: "milestone", label: t("col.milestone") },
				{ key: "age", label: t("col.age") },
				{ key: "year", label: t("col.year") },
				{ key: "projected", label: t("col.projected") },
			],
			rows: milestones(plan, s, currentYear).map((m) => ({
				milestone: m.years === 0 ? t("milestone.today") : m.years === retirement.years ? t("milestone.retirement") : t("milestone.after", { years: m.years }),
				age: String(m.age),
				year: String(m.year),
				projected: money(m.projectedMinor, s.currency),
			})),
			pageActionId: "plan_milestones_page",
		}),
		b.header(t("projection.retirement")),
		b.table({
			columns: [
				{ key: "measure", label: t("col.measure") },
				{ key: "value", label: t("col.value") },
			],
			rows: [
				{ measure: t("projection.rows.age"), value: String(plan.retireAge) },
				{ measure: t("projection.rows.years"), value: String(retirement.years) },
				{ measure: t("projection.rows.projected"), value: money(retirement.projectedMinor, s.currency) },
				{ measure: t("projection.rows.spending"), value: money(retirement.spendingMinor, s.currency) },
				{ measure: t("projection.rows.required"), value: money(retirement.requiredMinor, s.currency) },
				{ measure: t("projection.rows.income"), value: money(retirement.incomeMinor, s.currency) },
				{ measure: gapLabel, value: money(Math.abs(retirement.gapMinor), s.currency) },
			],
			pageActionId: "plan_retirement_page",
		}),
	];

	return {
		blocks: [
			b.header(plan.clientName),
			b.context(t("plan.updated", { when: when(plan.updatedAt, "en-GB", s.timeZone) })),
			...(plan.status === "archived" ? [b.banner({ title: t("plan.archivedBanner"), variant: "default" })] : []),
			b.fields([
				{ label: t("field.status"), value: t(`status.${plan.status}`) },
				{ label: t("field.netWorth"), value: money(analysis.netWorthMinor, s.currency) },
				{ label: t("field.investments"), value: money(plan.investmentsMinor, s.currency) },
				{ label: t("field.projected"), value: money(retirement.projectedMinor, s.currency) },
				{ label: t("field.required"), value: money(retirement.requiredMinor, s.currency) },
				{ label: gapLabel, value: money(Math.abs(retirement.gapMinor), s.currency) },
				{ label: t("field.nextReview"), value: plan.nextReviewOn },
				{ label: t("field.lastReviewed"), value: plan.lastReviewedOn ?? t("common.none") },
			]),
			b.tab([
				{ label: t("plan.tab.overview"), blocks: overview },
				{ label: t("plan.tab.plan"), blocks: edit },
				{ label: t("plan.tab.goals", { n: plan.goals.length }), blocks: goals },
				{ label: t("plan.tab.projection"), blocks: projection },
			]),
			b.actions([e.button("back_plans", t("plan.back"))]),
		],
	};
}

// ── Dispatcher ─────────────────────────────────────────────────────────────

function planInputFrom(v: Record<string, unknown>) {
	return {
		orgId: str(v.orgId),
		status: str(v.status) || undefined,
		age: num(v.age),
		retireAge: num(v.retireAge),
		annualIncome: num(v.annualIncome),
		annualExpenses: num(v.annualExpenses),
		annualSavings: num(v.annualSavings),
		cash: num(v.cash),
		investments: num(v.investments),
		otherAssets: num(v.otherAssets),
		debts: num(v.debts),
		debtRate: num(v.debtRate),
		nextReviewOn: str(v.nextReviewOn) || undefined,
	};
}

// Every view is awaited inside the try below, so a refusal (a plan that's gone, a CRM
// that can't be reached) becomes an error toast rather than a failed request.
export async function handleAdmin(ctx: PluginContext, t: T, s: Settings, i: Interaction, actor: string): Promise<View> {
	const toast = (view: View, ok: boolean, message: string): View => ({ ...view, toast: { type: ok ? "success" : "error", message } });
	let back: () => Promise<View> = () => plansView(ctx, t, s);
	try {
		if (i.type === "page_load") {
			if (i.page === "widget:overview") return await widget(ctx, t, s);
			if (i.page === "/plans") return await plansView(ctx, t, s);
			return await dashboardView(ctx, t, s);
		}
		if (i.type === "block_action") {
			const v = typeof i.value === "string" ? i.value : "";
			switch (i.action_id) {
				case "dashboard_page":
					return await dashboardView(ctx, t, s);
				case "plans_page":
					return await plansView(ctx, t, s, undefined, undefined, cursorOf(i));
				case "back_plans":
					return await plansView(ctx, t, s);
				case "remove_goal": {
					const [planId = "", goalId = ""] = v.split("|");
					back = () => planView(ctx, t, s, planId);
					await removeGoal(ctx, s, planId, goalId, actor);
					return toast(await planView(ctx, t, s, planId), true, t("goals.removed"));
				}
			}
			return await plansView(ctx, t, s);
		}

		const v = (i.values ?? {}) as Record<string, unknown>;
		const [action, target = ""] = i.action_id.split(":");
		if (target) back = () => planView(ctx, t, s, target);
		switch (action) {
			case "open_plan":
				back = () => dashboardView(ctx, t, s);
				return await planView(ctx, t, s, str(v.planId));
			case "filter":
				return await plansView(ctx, t, s, undefined, { q: str(v.q), status: str(v.status) });
			case "find_org": {
				const q = str(v.q).slice(0, 80);
				const res = await crm(ctx, s).organisations(q);
				return await plansView(ctx, t, s, { q, organisations: res.organisations.slice(0, 50).map((o) => ({ id: o.id, name: o.name })) });
			}
			case "create": {
				const p = PlanCreate.safeParse(planInputFrom(v));
				if (!p.success) throw new Refusal("INVALID_INPUT");
				back = () => plansView(ctx, t, s);
				const id = await createPlan(ctx, s, p.data, actor);
				return toast(await planView(ctx, t, s, id), true, t("plans.created"));
			}
			case "save_plan": {
				const p = PlanUpdate.safeParse(planInputFrom(v));
				if (!p.success) throw new Refusal("INVALID_INPUT");
				await updatePlan(ctx, s, target, p.data, actor);
				return toast(await planView(ctx, t, s, target), true, t("plans.saved"));
			}
			case "record_review": {
				const p = ReviewInput.safeParse({ reviewedOn: str(v.reviewedOn) || undefined, note: str(v.note) || undefined });
				if (!p.success) throw new Refusal("INVALID_INPUT");
				const next = await recordReview(ctx, s, target, p.data, actor);
				return toast(await planView(ctx, t, s, target), true, t("review.recorded", { date: next }));
			}
			case "add_goal": {
				const p = GoalInput.safeParse({ name: str(v.name), target: num(v.target), targetYear: num(v.targetYear) });
				if (!p.success) throw new Refusal("INVALID_INPUT");
				await addGoal(ctx, s, target, p.data, actor);
				return toast(await planView(ctx, t, s, target), true, t("goals.added"));
			}
		}
		return await plansView(ctx, t, s);
	} catch (err) {
		const code = err instanceof Refusal ? err.code : "INTERNAL";
		if (!(err instanceof Refusal)) ctx.log.error("Wealth admin action failed", { action: i.type === "page_load" ? i.page : i.action_id });
		return toast(await back().catch(() => plansView(ctx, t, s)), false, t(`error.${code}`));
	}
}
