import type { StorageCollection } from "emdash";
import type { PluginContext } from "emdash/plugin";

import { type Block, type Interaction, type T, type View, Refusal, blocks as b, cursorOf, elements as e, fieldInputs, fromForm, kitInteraction, list, money, signLink, when } from "@cherwell/emdash-kit";
import { decideClaim } from "./claims";
import { enqueue, progress, work } from "./importer";
import { TermInput, cancelTerm, markPaid, recordTerm, runRenewals } from "./memberships";
import { type OrgStatus, type Settings, addDays, isDay, orgFieldDefs, plansOf, roles, scopesOf, stores, today } from "./model";
import { erasePerson } from "./privacy";
import { OrgInput, addTask, addToOrganisation, completeTask, createOrganisation, currentLinks, ensurePerson, logActivity, personByEmail, setRole, updateOrganisation } from "./records";

export const EVENTS = [
	"crm.organisation.created",
	"crm.organisation.updated",
	"crm.organisation.archived",
	"crm.person.created",
	"crm.person.updated",
	"crm.person.joined",
	"crm.person.left",
	"crm.person.role_changed",
	"crm.person.erased",
	"crm.membership.created",
	"crm.membership.activated",
	"crm.membership.lapsed",
	"crm.membership.cancelled",
	"crm.claim.verified",
	"crm.claim.approved",
	"crm.claim.rejected",
	"crm.claim.held",
	"crm.task.created",
	"crm.member.message",
];

type Where = NonNullable<NonNullable<Parameters<StorageCollection<unknown>["query"]>[0]>["where"]>;
const API = "/_emdash/api/plugins/crm";
const STATUSES: OrgStatus[] = ["prospect", "active", "lapsed", "archived"];
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const opt = (v: string | null | undefined) => (v ? { initialValue: v } : {});
const csvList = (v: unknown) =>
	str(v)
		.split(",")
		.map((x) => x.trim())
		.filter(Boolean);

// ── Organisations ──────────────────────────────────────────────────────────

async function orgsView(ctx: PluginContext, t: T, s: Settings, f: { q?: string; status?: string; tag?: string } = {}, cursor?: string): Promise<View> {
	const { orgs } = stores(ctx);
	const where: Where = {};
	if (f.status && STATUSES.includes(f.status as OrgStatus)) where.status = f.status;
	if (f.q) where.nameKey = { startsWith: f.q.toLowerCase() };
	const [page, active, prospects, lapsed] = await Promise.all([
		orgs.query({ where, orderBy: { nameKey: "asc" }, limit: 50, cursor }),
		orgs.count({ status: "active" }),
		orgs.count({ status: "prospect" }),
		orgs.count({ status: "lapsed" }),
	]);
	const rows = page.items.filter((o) => !f.tag || o.data.tags.includes(f.tag));
	const total = active + prospects + lapsed;
	const out: Block[] = [
		b.header(t("orgs.title")),
		b.context(t("orgs.intro")),
		b.stats([
			{ label: t("orgs.stats.active"), value: String(active) },
			{ label: t("orgs.stats.prospect"), value: String(prospects) },
			{ label: t("orgs.stats.lapsed"), value: String(lapsed), trend: lapsed ? "down" : "neutral" },
		]),
		b.form({
			blockId: "filter",
			fields: [
				e.textInput("q", t("orgs.filter.q"), opt(f.q)),
				e.select("status", t("orgs.filter.status"), [{ label: t("orgs.filter.any"), value: "" }, ...STATUSES.map((x) => ({ label: t(`status.${x}`), value: x }))], { initialValue: f.status ?? "" }),
				e.textInput("tag", t("orgs.filter.tag"), opt(f.tag)),
			],
			submit: { label: t("orgs.filter.apply"), actionId: "filter" },
		}),
	];
	if (total === 0 && !page.items.length) out.push(b.empty({ title: t("orgs.empty.title"), description: t("orgs.empty.text") }));
	else {
		out.push(
			b.table({
				columns: [
					{ key: "name", label: t("col.name") },
					{ key: "status", label: t("col.status") },
					{ key: "town", label: t("col.town") },
					{ key: "email", label: t("col.email") },
				],
				rows: rows.map(({ data }) => ({ name: data.name, status: t(`status.${data.status}`), town: data.address?.town ?? "", email: data.email ?? "" })),
				pageActionId: "orgs_page",
				emptyText: t("orgs.empty.title"),
				...(page.hasMore && page.cursor ? { nextCursor: page.cursor } : {}),
			}),
		);
		if (rows.length) out.push(b.form({ blockId: "open", fields: [e.combobox("orgId", t("orgs.open"), rows.map((o) => ({ label: o.data.name, value: o.id })))], submit: { label: t("common.open"), actionId: "open_org" } }));
	}
	out.push(b.accordion({ label: t("orgs.add"), defaultOpen: total === 0, blocks: [b.form({ blockId: "add_org", fields: orgFields(t, s), submit: { label: t("orgs.add"), actionId: "add_org" } })] }));
	return { blocks: out };
}

function orgFields(t: T, s: Settings, o?: { name: string; email: string | null; phone: string | null; website: string | null; address: { line1?: string; town?: string; postcode?: string; country?: string } | null; tags: string[]; custom: Record<string, unknown> }) {
	return [
		e.textInput("name", t("field.name"), opt(o?.name)),
		e.textInput("email", t("field.email"), opt(o?.email)),
		e.textInput("phone", t("field.phone"), opt(o?.phone)),
		e.textInput("website", t("field.website"), opt(o?.website)),
		e.textInput("line1", t("field.line1"), opt(o?.address?.line1)),
		e.textInput("town", t("field.town"), opt(o?.address?.town)),
		e.textInput("postcode", t("field.postcode"), opt(o?.address?.postcode)),
		e.textInput("country", t("field.country"), opt(o?.address?.country)),
		e.textInput("tags", t("field.tags"), opt(o?.tags.join(", "))),
		...fieldInputs(orgFieldDefs(s), o?.custom ?? {}),
	];
}

function orgInputFrom(v: Record<string, unknown>) {
	const address = { line1: str(v.line1) || undefined, town: str(v.town) || undefined, postcode: str(v.postcode) || undefined, country: str(v.country).toUpperCase() || undefined };
	return {
		name: str(v.name),
		email: str(v.email),
		phone: str(v.phone),
		website: str(v.website),
		address: Object.values(address).some(Boolean) ? address : undefined,
		tags: csvList(v.tags),
		custom: fromForm(v),
	};
}

async function orgView(ctx: PluginContext, t: T, s: Settings, orgId: string): Promise<View> {
	const { orgs, people, memberships, activities, tasks } = stores(ctx);
	const org = await orgs.get(orgId);
	if (!org) throw new Refusal("NOT_FOUND");
	const [links, terms, log, open] = await Promise.all([
		currentLinks(ctx, { orgId }),
		memberships.query({ where: { memberId: orgId }, limit: 20 }),
		activities.query({ where: { orgId }, orderBy: { createdAt: "desc" }, limit: 25 }),
		tasks.query({ where: { orgId, done: false }, limit: 20 }),
	]);
	const persons = await people.getMany(links.map((l) => l.data.personId));
	const entryTitles = await Promise.all(
		org.entries.slice(0, 5).map(async (ref) => {
			const [c, id] = ref.split(":") as [string, string];
			const item = await ctx.content?.get(c, id).catch(() => null);
			return item ? `${String(item.data.title ?? item.slug ?? id)} (${item.status})` : t("orgs.entry.missing", { ref });
		}),
	);
	const roleOptions = Object.keys(roles(s)).map((r) => ({ label: r, value: r }));
	const plans = plansOf(s);
	const scopes = scopesOf(s);
	const pending = terms.items.filter((m) => m.data.status === "pending");
	const live = terms.items.filter((m) => ["pending", "active", "lapsed"].includes(m.data.status));

	return {
		blocks: [
			b.header(org.name),
			b.fields([
				{ label: t("field.status"), value: t(`status.${org.status}`) },
				{ label: t("field.email"), value: org.email ?? t("common.none") },
				{ label: t("field.phone"), value: org.phone ?? t("common.none") },
				{ label: t("field.website"), value: org.website ?? t("common.none") },
				{ label: t("field.town"), value: org.address?.town ?? t("common.none") },
				{ label: t("field.tags"), value: org.tags.join(", ") || t("common.none") },
			]),
			b.tab([
				{
					label: t("orgs.tab.details"),
					blocks: [
						b.form({
							blockId: "edit_org",
							fields: [
								...orgFields(t, s, org),
								e.select("status", t("field.status"), STATUSES.map((x) => ({ label: t(`status.${x}`), value: x })), { initialValue: org.status }),
								e.textInput("notifyEmails", t("orgs.notify"), opt(org.notifyEmails.join(", "))),
							],
							submit: { label: t("common.save"), actionId: `save_org:${orgId}` },
						}),
					],
				},
				{
					label: t("orgs.tab.people", { n: links.length }),
					blocks: [
						b.table({
							columns: [
								{ key: "name", label: t("col.name") },
								{ key: "email", label: t("col.email") },
								{ key: "role", label: t("col.role") },
								{ key: "job", label: t("col.job") },
							],
							rows: links.map((l) => ({ name: (persons.get(l.data.personId)?.name ?? "") + (l.data.primary ? " ★" : ""), email: persons.get(l.data.personId)?.email ?? "", role: l.data.role, job: l.data.jobTitle ?? "" })),
							pageActionId: "people_tab",
							emptyText: t("people.empty"),
						}),
						...(links.length
							? [
									b.form({
										blockId: "role",
										fields: [
											e.select("linkId", t("col.name"), links.map((l) => ({ label: persons.get(l.data.personId)?.name ?? l.data.personId, value: l.id }))),
											e.select("role", t("field.role"), [...roleOptions, { label: t("people.remove"), value: "__remove" }]),
										],
										submit: { label: t("people.role"), actionId: `role:${orgId}` },
									}),
								]
							: []),
						b.form({
							blockId: "add_person",
							fields: [
								e.textInput("name", t("field.name")),
								e.textInput("email", t("field.email")),
								e.textInput("jobTitle", t("field.jobTitle")),
								e.select("role", t("field.role"), roleOptions, { initialValue: links.length ? (roleOptions.at(-1)?.value ?? "") : s.ownerRole }),
								e.toggle("primary", t("field.primary"), { initialValue: links.length === 0 }),
							],
							submit: { label: t("people.add"), actionId: `add_person:${orgId}` },
						}),
					],
				},
				{
					label: t("orgs.tab.membership"),
					blocks: [
						b.table({
							columns: [
								{ key: "plan", label: t("col.plan") },
								...(scopes.length ? [{ key: "scope", label: t("col.scope") }] : []),
								{ key: "status", label: t("col.status") },
								{ key: "term", label: t("col.term") },
								{ key: "amount", label: t("col.amount") },
								{ key: "paid", label: t("col.paid") },
							],
							rows: terms.items
								.sort((x, y) => y.data.startsOn.localeCompare(x.data.startsOn))
								.map(({ data }) => ({ plan: data.plan, scope: data.scope, status: t(`term.${data.status}`), term: `${data.startsOn} – ${data.renewsOn}`, amount: data.amountMinor ? money(data.amountMinor, data.currency) : "", paid: data.paidOn ?? "" })),
							pageActionId: "terms_tab",
							emptyText: t("terms.empty"),
						}),
						...(pending.length ? [b.actions(pending.slice(0, 3).map((m) => e.button("mark_paid", `${t("terms.markPaid")}: ${m.data.plan} ${m.data.startsOn}`, { value: m.id, style: "primary" })))] : []),
						...(live.length
							? [b.actions(live.slice(0, 3).map((m) => e.button("cancel_term", `${t("terms.cancel")}: ${m.data.plan} ${m.data.startsOn}`, { value: m.id, style: "danger", confirm: { title: t("terms.cancel"), text: t("terms.cancelConfirm"), confirm: t("terms.cancel"), deny: t("common.cancel"), style: "danger" } })))]
							: []),
						b.form({
							blockId: "term",
							fields: [
								e.select("plan", t("field.plan"), plans.map((p) => ({ label: p, value: p })), { initialValue: plans[0] ?? "" }),
								...(scopes.length ? [e.select("scope", t("field.scope"), scopes.map((x) => ({ label: x, value: x })), { initialValue: scopes[0] ?? "" })] : []),
								e.dateInput("startsOn", t("field.startsOn"), { initialValue: today(new Date(), s.timeZone) }),
								e.numberInput("amount", `${t("field.amount")} (${s.currency})`, { min: 0 }),
								e.textInput("invoiceRef", t("field.invoiceRef")),
								e.toggle("paid", t("field.paid")),
							],
							submit: { label: t("terms.record"), actionId: `term:${orgId}` },
						}),
					],
				},
				{
					label: t("orgs.tab.timeline"),
					blocks: [
						b.form({
							blockId: "note",
							fields: [
								e.select("kind", t("field.kind"), ["note", "call", "email", "meeting"].map((k) => ({ label: k, value: k })), { initialValue: "note" }),
								e.textInput("text", t("field.note"), { multiline: true }),
								e.toggle("visible", t("field.visible")),
							],
							submit: { label: t("timeline.add"), actionId: `note:${orgId}` },
						}),
						b.table({
							columns: [
								{ key: "when", label: t("col.when") },
								{ key: "kind", label: t("col.kind") },
								{ key: "text", label: t("col.text") },
								{ key: "by", label: t("col.by") },
								{ key: "seen", label: t("col.member") },
							],
							rows: log.items.map(({ data }) => ({ when: when(data.createdAt), kind: data.kind, text: data.text, by: data.byName ?? data.by ?? "", seen: data.visibleToMember ? "✓" : "" })),
							pageActionId: "timeline_tab",
							emptyText: t("timeline.empty"),
						}),
					],
				},
				{
					label: t("orgs.tab.entries", { n: org.entries.length }),
					blocks: [
						entryTitles.length ? b.context(entryTitles.join(" · ")) : b.context(t("orgs.entry.none")),
						...(org.entries.length ? [b.actions(org.entries.slice(0, 5).map((ref) => e.button("unlink_entry", `${t("orgs.entry.unlink")} ${ref}`, { value: `${orgId}|${ref}` })))] : []),
						b.form({ blockId: "link_entry", fields: [e.textInput("ref", t("orgs.entry.add"), { placeholder: "listing:01ABC…" })], submit: { label: t("orgs.entry.link"), actionId: `link_entry:${orgId}` } }),
					],
				},
				{
					label: t("orgs.tab.tasks"),
					blocks: [
						b.table({ columns: [{ key: "task", label: t("col.task") }, { key: "due", label: t("col.due") }], rows: open.items.map(({ data }) => ({ task: data.title, due: data.dueOn })), pageActionId: "tasks_tab", emptyText: t("tasks.empty") }),
						...(open.items.length ? [b.actions(open.items.slice(0, 5).map((x) => e.button("task_done", `${t("tasks.done")}: ${x.data.title.slice(0, 30)}`, { value: x.id })))] : []),
						b.form({ blockId: "add_task", fields: [e.textInput("title", t("field.task")), e.dateInput("dueOn", t("field.dueOn"), { initialValue: addDays(today(new Date(), s.timeZone), 7) })], submit: { label: t("tasks.add"), actionId: `task:${orgId}` } }),
					],
				},
			]),
			b.actions([
				e.button("back", t("common.back")),
				org.status === "archived"
					? e.button("restore", t("orgs.restore"), { value: orgId })
					: e.button("archive", t("orgs.archive"), { value: orgId, style: "danger", confirm: { title: t("orgs.archive"), text: t("orgs.archiveConfirm", { name: org.name }), confirm: t("orgs.archive"), deny: t("common.cancel"), style: "danger" } }),
			]),
		],
	};
}

// ── Other screens ──────────────────────────────────────────────────────────

async function renewalsView(ctx: PluginContext, t: T, s: Settings): Promise<View> {
	const { memberships, orgs, people } = stores(ctx);
	const [soon, active, pending, lapsed, last] = await Promise.all([
		memberships.query({ where: { status: "active", renewsOn: { lte: addDays(today(new Date(), s.timeZone), 90) } }, orderBy: { renewsOn: "asc" }, limit: 50 }),
		memberships.count({ status: "active" }),
		memberships.count({ status: "pending" }),
		memberships.count({ status: "lapsed" }),
		ctx.kv.get<{ at: string; reminded: number; lapsed: number }>("state:renewals"),
	]);
	const orgIds = soon.items.filter((m) => m.data.memberType === "organisation").map((m) => m.data.memberId);
	const personIds = soon.items.filter((m) => m.data.memberType === "person").map((m) => m.data.memberId);
	const [orgNames, personNames] = await Promise.all([orgs.getMany(orgIds), people.getMany(personIds)]);
	return {
		blocks: [
			b.header(t("renewals.title")),
			b.context(t("renewals.intro", { days: list(s.reminderDays).join(", "), grace: s.graceDays })),
			b.stats([
				{ label: t("renewals.stats.active"), value: String(active) },
				{ label: t("renewals.stats.soon"), value: String(soon.items.length) },
				{ label: t("renewals.stats.pending"), value: String(pending) },
				{ label: t("renewals.stats.lapsed"), value: String(lapsed) },
			]),
			...(last ? [b.context(t("renewals.last", { when: when(last.at) }))] : []),
			b.actions([e.button("run_renewals", t("renewals.run"))]),
			b.table({
				columns: [
					{ key: "member", label: t("col.organisation") },
					{ key: "plan", label: t("col.plan") },
					{ key: "renews", label: t("col.renews") },
					{ key: "reminded", label: t("col.reminded") },
				],
				rows: soon.items.map(({ data }) => ({
					member: (data.memberType === "organisation" ? orgNames.get(data.memberId)?.name : personNames.get(data.memberId)?.name) ?? data.memberId,
					plan: `${data.plan}${data.scope ? ` (${data.scope})` : ""}`,
					renews: data.renewsOn,
					reminded: data.remindersSent.map((d) => `${d}d`).join(", "),
				})),
				pageActionId: "renewals_page",
				emptyText: t("renewals.empty"),
			}),
		],
	};
}

async function claimsView(ctx: PluginContext, t: T): Promise<View> {
	const { claims } = stores(ctx);
	const [open, recent] = await Promise.all([claims.query({ where: { status: { in: ["verified", "held"] } }, orderBy: { createdAt: "asc" }, limit: 50 }), claims.query({ orderBy: { createdAt: "desc" }, limit: 20 })]);
	const signal = (x: string) => {
		const [k, n] = x.split(":");
		return `${t(`signal.${k}`)} (${n})`;
	};
	const out: Block[] = [
		b.header(t("claims.title")),
		b.context(t("claims.intro")),
		b.table({
			columns: [
				{ key: "entry", label: t("col.entry") },
				{ key: "claimant", label: t("col.claimant") },
				{ key: "score", label: t("col.score") },
				{ key: "signals", label: t("col.signals") },
				{ key: "status", label: t("col.status") },
			],
			rows: open.items.map(({ data }) => ({ entry: data.entryTitle, claimant: `${data.name} <${data.email}>${data.jobTitle ? `, ${data.jobTitle}` : ""}`, score: String(data.score), signals: data.signals.map(signal).join("; "), status: data.status })),
			pageActionId: "claims_page",
			emptyText: t("claims.empty"),
		}),
	];
	if (open.items.length) {
		out.push(
			b.form({
				blockId: "decide",
				fields: [
					e.select("claimId", t("claims.claim"), open.items.map((c) => ({ label: `${c.data.name} — ${c.data.entryTitle}`, value: c.id }))),
					e.radio(
						"decision",
						t("claims.decision"),
						[
							{ label: t("claims.approve"), value: "approve" },
							{ label: t("claims.hold"), value: "hold" },
							{ label: t("claims.reject"), value: "reject" },
						],
						{ initialValue: "approve" },
					),
					e.textInput("reason", t("claims.reason"), { multiline: true }),
				],
				submit: { label: t("claims.decide"), actionId: "decide_claim" },
			}),
		);
	}
	out.push(
		b.header(t("claims.recent")),
		b.table({
			columns: [
				{ key: "when", label: t("col.when") },
				{ key: "entry", label: t("col.entry") },
				{ key: "email", label: t("col.email") },
				{ key: "status", label: t("col.status") },
			],
			rows: recent.items.map(({ data }) => ({ when: when(data.createdAt), entry: data.entryTitle, email: data.email, status: data.status })),
			pageActionId: "recent_claims",
			emptyText: t("claims.empty"),
		}),
	);
	return { blocks: out };
}

async function tasksView(ctx: PluginContext, t: T, s: Settings, userId: string | null): Promise<View> {
	const { tasks, orgs } = stores(ctx);
	const open = await tasks.query({ where: { done: false }, orderBy: { dueOn: "asc" }, limit: 50 });
	const names = await orgs.getMany(open.items.map((x) => x.data.orgId).filter((x): x is string => !!x));
	const day = today(new Date(), s.timeZone);
	return {
		blocks: [
			b.header(t("tasks.title")),
			b.context(t("tasks.intro")),
			b.stats([
				{ label: t("tasks.overdue"), value: String(open.items.filter((x) => x.data.dueOn < day).length) },
				{ label: t("tasks.today"), value: String(open.items.filter((x) => x.data.dueOn === day).length) },
				{ label: t("tasks.mine"), value: String(open.items.filter((x) => x.data.assignee === userId).length) },
			]),
			b.table({
				columns: [
					{ key: "task", label: t("col.task") },
					{ key: "org", label: t("col.organisation") },
					{ key: "due", label: t("col.due") },
				],
				rows: open.items.map(({ data }) => ({ task: data.title, org: data.orgId ? (names.get(data.orgId)?.name ?? "") : "", due: data.dueOn < day ? `${data.dueOn} !` : data.dueOn })),
				pageActionId: "tasks_page",
				emptyText: t("tasks.empty"),
			}),
			...(open.items.length ? [b.actions(open.items.slice(0, 8).map((x) => e.button("task_done", `${t("tasks.done")}: ${x.data.title.slice(0, 30)}`, { value: x.id })))] : []),
			b.form({ blockId: "add_task", fields: [e.textInput("title", t("field.task")), e.dateInput("dueOn", t("field.dueOn"), { initialValue: addDays(day, 7) })], submit: { label: t("tasks.add"), actionId: "task:" } }),
		],
	};
}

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

async function privacyView(ctx: PluginContext, t: T, isAdmin: boolean, found?: { email: string; token: string } | null, notFound = false): Promise<View> {
	if (!isAdmin) return { blocks: [b.header(t("privacy.title")), b.banner({ title: t("privacy.adminsOnly"), variant: "alert" })] };
	const out: Block[] = [
		b.header(t("privacy.title")),
		b.context(t("privacy.intro")),
		...(notFound ? [b.banner({ title: t("privacy.notFound"), variant: "alert" })] : []),
		b.form({ blockId: "lookup", fields: [e.textInput("email", t("privacy.email"))], submit: { label: t("people.find"), actionId: "privacy_find" } }),
	];
	if (found) {
		out.push(
			b.header(found.email),
			b.actions([
				e.link(t("privacy.export"), { kind: "external", url: `${ctx.site.url.replace(/\/$/, "")}${API}/privacy/download?t=${encodeURIComponent(found.token)}` }),
				e.button("privacy_erase", t("privacy.erase"), { value: found.email, style: "danger", confirm: { title: t("people.erase"), text: t("people.eraseConfirm"), confirm: t("privacy.erase"), deny: t("common.cancel"), style: "danger" } }),
			]),
		);
	}
	return { blocks: out };
}

async function widget(ctx: PluginContext, t: T, s: Settings): Promise<View> {
	const { orgs, memberships, claims, tasks } = stores(ctx);
	const day = today(new Date(), s.timeZone);
	const [members, renewing, toReview, due] = await Promise.all([
		orgs.count({ status: "active" }),
		memberships.count({ status: "active", renewsOn: { lte: addDays(day, 30) } }),
		claims.count({ status: "verified" }),
		tasks.count({ done: false, dueOn: { lte: day } }),
	]);
	return {
		blocks: [
			b.stats([
				{ label: t("widget.members"), value: String(members) },
				{ label: t("widget.renewing"), value: String(renewing) },
				{ label: t("widget.claims"), value: String(toReview) },
				{ label: t("widget.tasks"), value: String(due) },
			]),
		],
	};
}

// ── Dispatcher ─────────────────────────────────────────────────────────────

/**
 * `role` is the EmDash role of the person using the admin. Data requests are for administrators
 * (50 and above), like the privacy routes: the admin route itself only needs `content:edit_any`.
 */
// Every view is awaited inside the try below, so a refusal while rendering (e.g. a record that no longer
// exists) becomes an error toast rather than escaping as a failed request.
export async function handleAdmin(ctx: PluginContext, t: T, s: Settings, i: Interaction, actor: string, actorName: string | null, role = 0): Promise<View> {
	const isAdmin = role >= 50;
	const adminOnly = () => {
		if (!isAdmin) throw new Refusal("FORBIDDEN");
	};
	const kit = await kitInteraction(ctx, t, i, EVENTS, { role });
	if (kit) return kit;
	const toast = (view: View, ok: boolean, message: string): View => ({ ...view, toast: { type: ok ? "success" : "error", message } });
	let back: () => Promise<View> = () => orgsView(ctx, t, s);
	try {
		if (i.type === "page_load") {
			switch (i.page) {
				case "widget:overview":
					return await widget(ctx, t, s);
				case "/renewals":
					return await renewalsView(ctx, t, s);
				case "/claims":
					return await claimsView(ctx, t);
				case "/tasks":
					return await tasksView(ctx, t, s, actor);
				case "/import":
					return await importView(ctx, t);
				case "/privacy":
					return await privacyView(ctx, t, isAdmin);
			}
			return await orgsView(ctx, t, s);
		}
		if (i.type === "block_action") {
			const v = typeof i.value === "string" ? i.value : "";
			switch (i.action_id) {
				case "orgs_page":
					return await orgsView(ctx, t, s, {}, cursorOf(i));
				case "back":
					return await orgsView(ctx, t, s);
				case "run_renewals": {
					const r = await runRenewals(ctx, s);
					return toast(await renewalsView(ctx, t, s), true, t("renewals.ran", r));
				}
				case "archive":
				case "restore":
					await updateOrganisation(ctx, s, v, { status: i.action_id === "archive" ? "archived" : "prospect" }, actor);
					return toast(await orgView(ctx, t, s, v), true, t("orgs.saved"));
				case "mark_paid": {
					const term = await stores(ctx).memberships.get(v);
					await markPaid(ctx, s, v, actor);
					return toast(term?.memberType === "organisation" ? await orgView(ctx, t, s, term.memberId) : await renewalsView(ctx, t, s), true, t("terms.paid"));
				}
				case "cancel_term": {
					const term = await stores(ctx).memberships.get(v);
					await cancelTerm(ctx, v, actor);
					return toast(term?.memberType === "organisation" ? await orgView(ctx, t, s, term.memberId) : await renewalsView(ctx, t, s), true, t("orgs.saved"));
				}
				case "unlink_entry": {
					const [orgId = "", ref] = v.split("|");
					const org = await stores(ctx).orgs.get(orgId);
					if (org) await updateOrganisation(ctx, s, orgId, { entries: org.entries.filter((x) => x !== ref) }, actor);
					return await orgView(ctx, t, s, orgId);
				}
				case "task_done": {
					const task = await stores(ctx).tasks.get(v);
					await completeTask(ctx, v, actor);
					return task?.orgId ? await orgView(ctx, t, s, task.orgId) : await tasksView(ctx, t, s, actor);
				}
				case "import_work":
					await work(ctx, s);
					return await importView(ctx, t);
				case "privacy_erase":
					back = () => privacyView(ctx, t, isAdmin);
					adminOnly();
					await erasePerson(ctx, s, v, actor);
					return toast(await privacyView(ctx, t, isAdmin), true, t("people.erased"));
			}
			return await orgsView(ctx, t, s);
		}

		const v = (i.values ?? {}) as Record<string, unknown>;
		const [action, target = ""] = i.action_id.split(":");
		if (target) back = () => orgView(ctx, t, s, target);
		switch (action) {
			case "filter":
				return await orgsView(ctx, t, s, { q: str(v.q), status: str(v.status), tag: str(v.tag) });
			case "open_org":
				return await orgView(ctx, t, s, str(v.orgId));
			case "add_org": {
				const p = OrgInput.safeParse(orgInputFrom(v));
				if (!p.success) throw new Refusal("INVALID_INPUT");
				const { id } = await createOrganisation(ctx, s, p.data, actor);
				return toast(await orgView(ctx, t, s, id), true, t("orgs.added"));
			}
			case "save_org": {
				const p = OrgInput.partial().safeParse({ ...orgInputFrom(v), status: str(v.status) || undefined, notifyEmails: csvList(v.notifyEmails).map((x) => x.toLowerCase()) });
				if (!p.success) throw new Refusal("INVALID_INPUT");
				await updateOrganisation(ctx, s, target, p.data, actor);
				return toast(await orgView(ctx, t, s, target), true, t("orgs.saved"));
			}
			case "add_person": {
				const email = str(v.email).toLowerCase();
				if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Refusal("INVALID_INPUT");
				const person = await ensurePerson(ctx, s, { email, name: str(v.name) || undefined }, actor, true);
				await addToOrganisation(ctx, target, person.id, { role: str(v.role) || s.contactRole, jobTitle: str(v.jobTitle) || null, primary: v.primary === true }, actor);
				return toast(await orgView(ctx, t, s, target), true, t("people.added"));
			}
			case "role": {
				const role = str(v.role);
				const linkId = str(v.linkId);
				if (role !== s.ownerRole) {
					const link = await stores(ctx).links.get(linkId);
					if (link?.role === s.ownerRole && (await currentLinks(ctx, { orgId: target })).filter((l) => l.data.role === s.ownerRole).length <= 1) throw new Refusal("LAST_OWNER");
				}
				await setRole(ctx, linkId, role === "__remove" ? null : role, actor);
				return toast(await orgView(ctx, t, s, target), true, t("orgs.saved"));
			}
			case "term": {
				const p = TermInput.safeParse({ memberType: "organisation", memberId: target, plan: str(v.plan), scope: str(v.scope), startsOn: str(v.startsOn) || undefined, amount: Number(v.amount ?? 0) || 0, invoiceRef: str(v.invoiceRef) || undefined, paid: v.paid === true });
				if (!p.success) throw new Refusal("INVALID_INPUT");
				await recordTerm(ctx, s, p.data, actor);
				return toast(await orgView(ctx, t, s, target), true, t("terms.recorded"));
			}
			case "note":
				if (str(v.text)) await logActivity(ctx, target, { kind: (["note", "call", "email", "meeting"].includes(str(v.kind)) ? str(v.kind) : "note") as "note", text: str(v.text), by: actor, byName: actorName, visibleToMember: v.visible === true });
				return await orgView(ctx, t, s, target);
			case "link_entry": {
				const ref = str(v.ref);
				const org = await stores(ctx).orgs.get(target);
				if (!org) throw new Refusal("NOT_FOUND");
				if (!/^[a-z][a-z0-9_]*:[A-Za-z0-9_-]{1,64}$/.test(ref)) throw new Refusal("INVALID_INPUT");
				if (!org.entries.includes(ref)) await updateOrganisation(ctx, s, target, { entries: [...org.entries, ref] }, actor);
				return await orgView(ctx, t, s, target);
			}
			case "task": {
				if (!str(v.title)) throw new Refusal("INVALID_INPUT");
				const dueOn = str(v.dueOn) || addDays(today(new Date(), s.timeZone), 7);
				if (!isDay(dueOn)) throw new Refusal("INVALID_INPUT");
				await addTask(ctx, { title: str(v.title), dueOn, orgId: target || null, assignee: actor }, actor);
				return toast(target ? await orgView(ctx, t, s, target) : await tasksView(ctx, t, s, actor), true, t("tasks.added"));
			}
			case "decide_claim":
				back = () => claimsView(ctx, t);
				await decideClaim(ctx, s, str(v.claimId), (str(v.decision) || "approve") as "approve", str(v.reason) || null, actor);
				return toast(await claimsView(ctx, t), true, t("claims.decided"));
			case "import": {
				back = () => importView(ctx, t);
				const n = await enqueue(ctx, str(v.csv), actor);
				await work(ctx, s);
				return toast(await importView(ctx, t), true, t("import.queued", { count: n }));
			}
			case "privacy_find": {
				back = () => privacyView(ctx, t, isAdmin);
				adminOnly();
				const email = str(v.email).toLowerCase();
				const found = (await personByEmail(ctx, email)) || (await stores(ctx).claims.query({ where: { email }, limit: 1 })).items.length;
				if (!found) return await privacyView(ctx, t, isAdmin, null, true);
				return await privacyView(ctx, t, isAdmin, { email, token: await signLink(ctx, "privacy", email, 600) });
			}
		}
		return await orgsView(ctx, t, s);
	} catch (err) {
		const code = err instanceof Refusal ? err.code : "INTERNAL";
		if (!(err instanceof Refusal)) ctx.log.error("CRM admin action failed", { action: i.type === "page_load" ? i.page : i.action_id });
		return toast(await back().catch(() => orgsView(ctx, t, s)), false, t(`error.${code}`));
	}
}
