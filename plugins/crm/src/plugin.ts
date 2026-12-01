import { pluginResponse } from "emdash/plugin";
import type { PluginContext, SandboxedPlugin } from "emdash/plugin";
import { z } from "zod";

import { type Interaction, Refusal, logFailure, budgeted, list, setBudget, deliverDue, fail, localeOf, metaOf, migrate, ok, parse, pruneAudit, pruneDeliveries, serverKeyOk, sweepRateLimits, translator, verifyLink } from "@cherwell/emdash-kit";
import { handleAdmin } from "./admin";
import { confirmClaim, decideClaim, pruneClaims, submitClaim } from "./claims";
import { work } from "./importer";
import { Contact, Invite, OrgUpdate, RoleChange, changeRole, contactTeam, invite, me, organisation, updateOwn } from "./member";
import { TermInput, markPaid, recordTerm, runRenewals } from "./memberships";
import { settings, stores } from "./model";
import { exportPerson, erasePerson } from "./privacy";
import { OrgInput, PersonInput, TaskInput, addTask, completeTask, createOrganisation, currentLinks, logActivity, personByEmail, updateOrganisation, updatePerson } from "./records";
import { strings } from "./strings";

type RouteCtx = { input: unknown; request: { url: string; method: string; headers: Record<string, string> }; requestMeta?: unknown; user?: { id: string; email: string; name: string | null }; ui?: { locale?: string } };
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

const actorOf = (r: RouteCtx) => r.user?.id ?? "api";
function caller(r: RouteCtx) {
	if (!r.user) throw new Refusal("SIGN_IN_REQUIRED");
	return { userId: r.user.id, email: r.user.email.toLowerCase(), name: r.user.name };
}

/** Member routes: any signed-in user; scoping is done inside. */
const member = (name: string, handler: (r: RouteCtx, ctx: Ctx) => Promise<unknown>, post = false) => ({
	permission: "content:read" as const,
	...(post ? { methods: ["POST" as const] } : {}),
	handler: route(name, handler),
});
/** Staff routes: editors and above. */
const staff = (name: string, handler: (r: RouteCtx, ctx: Ctx) => Promise<unknown>, post = false) => ({
	permission: "content:edit_any" as const,
	...(post ? { methods: ["POST" as const] } : {}),
	handler: route(name, handler),
});
/** Data-protection routes: administrators only. */
const admin = (name: string, handler: (r: RouteCtx, ctx: Ctx) => Promise<unknown>) => ({
	permission: "users:manage" as const,
	methods: ["POST" as const],
	// Defence in depth: the host checks the permission, and the handler checks the role again.
	handler: route(name, async (r, ctx) => (((r.user as { role?: number } | undefined)?.role ?? 0) >= 50 ? handler(r, ctx) : fail("FORBIDDEN"))),
});

const MIGRATIONS: Array<(ctx: Ctx) => Promise<boolean>> = [];

const Id = z.object({ id: z.string().min(1).max(40) });
const OrgList = z.object({ q: z.string().max(80).optional(), status: z.enum(["prospect", "active", "lapsed", "archived"]).optional(), cursor: z.string().max(500).optional(), limit: z.number().int().min(1).max(100).optional() });
const PersonFind = z.object({ email: z.string().max(254).optional(), q: z.string().max(80).optional(), cursor: z.string().max(500).optional() });
const EmailOnly = z.object({ email: z.string().trim().toLowerCase().email() });
const Note = z.object({ orgId: z.string().min(1).max(40), text: z.string().trim().min(1).max(4000), kind: z.enum(["note", "call", "email", "meeting"]).optional(), visibleToMember: z.boolean().optional() });
const Decide = z.object({ id: z.string().min(1).max(40), decision: z.enum(["approve", "reject", "hold"]), reason: z.string().max(1000).optional() });

const plugin: SandboxedPlugin = {
	hooks: {
		"plugin:activate": async (_e, raw) => {
			const ctx = budgeted(raw, "activate");
			await ctx.cron!.schedule("minute", { schedule: "* * * * *" });
			await ctx.cron!.schedule("hourly", { schedule: "7 * * * *" });
			await ctx.cron!.schedule("daily", { schedule: "20 4 * * *" });
			await migrate(ctx, MIGRATIONS);
		},
		cron: async (event, raw) => {
			const ctx = budgeted(raw, `cron:${event.name}`);
			const s = await settings(ctx);
			setBudget(ctx, s.callBudget);
			if (event.name === "minute") {
				// Rate-limit buckets first: three calls at most, so busy imports never starve the sweep.
				await sweepRateLimits(ctx, 0, 1);
				await deliverDue(ctx);
				await work(ctx, s);
			}
			if (event.name === "hourly") await runRenewals(ctx, s);
			if (event.name === "daily") {
				await migrate(ctx, MIGRATIONS);
				await pruneClaims(ctx, s);
				await pruneAudit(ctx, s.auditDays);
				await pruneDeliveries(ctx, s.deliveryDays);
				await sweepRateLimits(ctx, 10);
			}
		},
	},

	routes: {
		// ── Members ──
		"member/me": member("member/me", async (r, ctx) => ok(await me(ctx, await settings(ctx), caller(r)))),
		"member/org": member("member/org", async (r, ctx) => {
			const p = parse(z.object({ orgId: z.string().min(1).max(40) }), r.input);
			if (!p.ok) return p;
			return ok(await organisation(ctx, await settings(ctx), caller(r), p.data.orgId));
		}),
		"member/org/update": member(
			"member/org/update",
			async (r, ctx) => {
				const p = parse(OrgUpdate, r.input);
				if (!p.ok) return p;
				await updateOwn(ctx, await settings(ctx), caller(r), p.data);
				return ok({});
			},
			true,
		),
		"member/people/invite": member(
			"member/people/invite",
			async (r, ctx) => {
				const p = parse(Invite, r.input);
				if (!p.ok) return p;
				return ok(await invite(ctx, await settings(ctx), caller(r), p.data));
			},
			true,
		),
		"member/people/role": member(
			"member/people/role",
			async (r, ctx) => {
				const p = parse(RoleChange, r.input);
				if (!p.ok) return p;
				await changeRole(ctx, await settings(ctx), caller(r), p.data);
				return ok({});
			},
			true,
		),
		"member/contact": member(
			"member/contact",
			async (r, ctx) => {
				const p = parse(Contact, r.input);
				if (!p.ok) return p;
				await contactTeam(ctx, await settings(ctx), caller(r), p.data);
				return ok({});
			},
			true,
		),

		// ── Site to plugin: members sign-in. Public, but only the site holds the server key. ──
		"people/known": {
			public: true,
			methods: ["POST"],
			request: { body: "json", headers: ["x-server-key"] },
			handler: route("people/known", async (r, ctx) => {
				if (!(await serverKeyOk(ctx, r.request.headers["x-server-key"]))) return fail("FORBIDDEN");
				const p = parse(EmailOnly, r.input);
				if (!p.ok) return ok({ known: false, name: null });
				const person = await personByEmail(ctx, p.data.email);
				const active = person ? (await currentLinks(ctx, { personId: person.id })).length > 0 : false;
				return ok({ known: active, name: active ? person!.data.name : null });
			}),
		},
		"member/send-link": {
			public: true,
			methods: ["POST"],
			request: { body: "json", headers: ["x-server-key"] },
			handler: route("member/send-link", async (r, ctx) => {
				if (!(await serverKeyOk(ctx, r.request.headers["x-server-key"]))) return fail("FORBIDDEN");
				const p = parse(z.object({ email: z.string().email(), link: z.string().url().max(2000), siteName: z.string().max(120).optional() }), r.input);
				if (!p.ok) return ok({});
				const s = await settings(ctx);
				const person = await personByEmail(ctx, p.data.email);
				// The key alone mustn't let anyone make the plugin mail links to other sites.
				const allowedHosts = new Set([new URL(ctx.site.url).host, ...list(s.memberHosts)]);
				const link = new URL(p.data.link);
				// A web link on a known host only: "javascript://example.com/…" has the right host too.
				if (!person || !ctx.email || !/^https?:$/.test(link.protocol) || !allowedHosts.has(link.host)) return ok({});
				await ctx.email!.send({
					to: person!.data.email,
					...(s.replyTo ? { replyTo: s.replyTo } : {}),
					subject: `Sign in to ${p.data.siteName || ctx.site.name}`,
					text: `Hello ${person!.data.name},\n\nUse this link within ${s.signInMinutes === 1 ? "1 minute" : `${s.signInMinutes} minutes`} to sign in:\n\n${p.data.link}\n\nIf you didn't ask to sign in, ignore this email.\n${s.senderName ? `\n${s.senderName}\n` : ""}`,
				});
				return ok({});
			}),
		},

		// ── Public: claims ──
		"claims/submit": {
			public: true,
			methods: ["POST"],
			handler: route("claims/submit", async (r, ctx) => submitClaim(ctx, await settings(ctx), r.input, { ip: metaOf(r).ip })),
		},
		/** The site's confirm page posts the emailed token here. */
		"claims/confirm": {
			public: true,
			methods: ["POST"],
			handler: route("claims/confirm", async (r, ctx) => {
				const p = parse(z.object({ t: z.string().min(10).max(100) }), r.input);
				if (!p.ok) return fail("INVALID_TOKEN");
				return ok(await confirmClaim(ctx, await settings(ctx), p.data.t));
			}),
		},

		/** A subject-access download, from a signed link made on the Data requests screen. */
		"privacy/download": {
			public: true,
			methods: ["GET"],
			response: "raw",
			handler: route("privacy/download", async (r, ctx) => {
				const email = await verifyLink(ctx, "privacy", (r.input as Record<string, unknown>)?.t);
				if (!email) return pluginResponse({ status: 403, headers: { "Content-Type": "text/plain" }, body: { kind: "text", value: "Link expired" } });
				const data = await exportPerson(ctx, await settings(ctx), email);
				return pluginResponse({ status: 200, headers: { "Content-Type": "application/json; charset=utf-8", "Content-Disposition": `attachment; filename="crm-data-${new Date().toISOString().slice(0, 10)}.json"` }, body: { kind: "text", value: JSON.stringify(data, null, 2) } });
			}) as never,
		},

		// ── Staff and agents ──
		"organisations/list": staff("organisations/list", async (r, ctx) => {
			const p = parse(OrgList, r.input);
			if (!p.ok) return p;
			const where: Record<string, unknown> = {};
			if (p.data.status) where.status = p.data.status;
			if (p.data.q) where.nameKey = { startsWith: p.data.q.toLowerCase() };
			const res = await stores(ctx).orgs.query({ where: where as never, orderBy: { nameKey: "asc" }, limit: p.data.limit ?? 50, cursor: p.data.cursor });
			return ok({ organisations: res.items.map((o) => ({ id: o.id, ...o.data })), cursor: res.hasMore ? res.cursor : null });
		}),
		"organisations/get": staff("organisations/get", async (r, ctx) => {
			const p = parse(Id, r.input);
			if (!p.ok) return p;
			const { orgs, people, memberships, activities } = stores(ctx);
			const org = await orgs.get(p.data.id);
			if (!org) return fail("NOT_FOUND");
			const links = await currentLinks(ctx, { orgId: p.data.id });
			const persons = await people.getMany(links.map((l) => l.data.personId));
			const [terms, log] = await Promise.all([memberships.query({ where: { memberId: p.data.id }, limit: 20 }), activities.query({ where: { orgId: p.data.id }, orderBy: { createdAt: "desc" }, limit: 20 })]);
			return ok({
				organisation: { id: p.data.id, ...org },
				people: links.map((l) => ({ personId: l.data.personId, name: persons.get(l.data.personId)?.name, email: persons.get(l.data.personId)?.email, role: l.data.role, jobTitle: l.data.jobTitle, primary: l.data.primary })),
				memberships: terms.items.map((m) => ({ id: m.id, ...m.data })),
				timeline: log.items.map((a) => a.data),
			});
		}),
		"organisations/create": staff(
			"organisations/create",
			async (r, ctx) => {
				const p = parse(OrgInput, r.input);
				if (!p.ok) return p;
				const res = await createOrganisation(ctx, await settings(ctx), p.data, actorOf(r));
				return ok({ id: res.id });
			},
			true,
		),
		"organisations/update": staff(
			"organisations/update",
			async (r, ctx) => {
				const p = parse(OrgInput.partial().extend({ id: z.string().min(1).max(40) }), r.input);
				if (!p.ok) return p;
				const { id, ...changes } = p.data;
				await updateOrganisation(ctx, await settings(ctx), id, changes, actorOf(r));
				return ok({});
			},
			true,
		),
		"people/find": staff("people/find", async (r, ctx) => {
			const p = parse(PersonFind, r.input);
			if (!p.ok) return p;
			const where = p.data.email ? { email: p.data.email.toLowerCase() } : p.data.q ? { nameKey: { startsWith: p.data.q.toLowerCase() } } : {};
			const res = await stores(ctx).people.query({ where: where as never, limit: 50, cursor: p.data.cursor });
			return ok({ people: res.items.map((x) => ({ id: x.id, name: x.data.name, email: x.data.email, tags: x.data.tags, custom: x.data.custom })), cursor: res.hasMore ? res.cursor : null });
		}),
		"people/update": staff(
			"people/update",
			async (r, ctx) => {
				const p = parse(PersonInput.partial().extend({ id: z.string().min(1).max(40) }), r.input);
				if (!p.ok) return p;
				const { id, ...changes } = p.data;
				await updatePerson(ctx, await settings(ctx), id, changes, actorOf(r));
				return ok({});
			},
			true,
		),
		"memberships/record": staff(
			"memberships/record",
			async (r, ctx) => {
				const p = parse(TermInput, r.input);
				if (!p.ok) return p;
				return ok({ id: await recordTerm(ctx, await settings(ctx), p.data, actorOf(r)) });
			},
			true,
		),
		"memberships/pay": staff(
			"memberships/pay",
			async (r, ctx) => {
				const p = parse(Id.extend({ paidOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }), r.input);
				if (!p.ok) return p;
				await markPaid(ctx, await settings(ctx), p.data.id, actorOf(r), p.data.paidOn);
				return ok({});
			},
			true,
		),
		"activities/add": staff(
			"activities/add",
			async (r, ctx) => {
				const p = parse(Note, r.input);
				if (!p.ok) return p;
				if (!(await stores(ctx).orgs.exists(p.data.orgId))) return fail("NOT_FOUND");
				await logActivity(ctx, p.data.orgId, { kind: p.data.kind ?? "note", text: p.data.text, by: actorOf(r), byName: r.user?.name ?? null, visibleToMember: p.data.visibleToMember ?? false });
				return ok({});
			},
			true,
		),
		"tasks/list": staff("tasks/list", async (r, ctx) => {
			const p = parse(z.object({ mine: z.boolean().optional(), cursor: z.string().max(500).optional() }), r.input);
			if (!p.ok) return p;
			const res = await stores(ctx).tasks.query({ where: p.data.mine ? { done: false, assignee: actorOf(r) } : { done: false }, orderBy: { dueOn: "asc" }, limit: 50, cursor: p.data.cursor });
			return ok({ tasks: res.items.map((x) => ({ id: x.id, ...x.data })), cursor: res.hasMore ? res.cursor : null });
		}),
		"tasks/create": staff(
			"tasks/create",
			async (r, ctx) => {
				const p = parse(TaskInput, r.input);
				if (!p.ok) return p;
				return ok({ id: await addTask(ctx, p.data, actorOf(r)) });
			},
			true,
		),
		"tasks/complete": staff(
			"tasks/complete",
			async (r, ctx) => {
				const p = parse(Id, r.input);
				if (!p.ok) return p;
				await completeTask(ctx, p.data.id, actorOf(r));
				return ok({});
			},
			true,
		),
		"claims/decide": staff(
			"claims/decide",
			async (r, ctx) => {
				const p = parse(Decide, r.input);
				if (!p.ok) return p;
				await decideClaim(ctx, await settings(ctx), p.data.id, p.data.decision, p.data.reason ?? null, actorOf(r));
				return ok({});
			},
			true,
		),

		// ── Data protection (administrators) ──
		"privacy/export": admin("privacy/export", async (r, ctx) => {
			const p = parse(EmailOnly, r.input);
			if (!p.ok) return p;
			return ok({ data: await exportPerson(ctx, await settings(ctx), p.data.email) });
		}),
		"privacy/erase": admin("privacy/erase", async (r, ctx) => {
			const p = parse(EmailOnly, r.input);
			if (!p.ok) return p;
			return ok(await erasePerson(ctx, await settings(ctx), p.data.email, actorOf(r)));
		}),

		admin: {
			permission: "content:edit_any",
			handler: route("admin", async (r, ctx) => handleAdmin(ctx, translator(strings, localeOf(r)), await settings(ctx), r.input as Interaction, actorOf(r), r.user?.name ?? null, (r.user as { role?: number } | undefined)?.role ?? 0)),
		},
	},

	mcp: {
		tools: {
			crm_organisations_list: { description: "List CRM organisations by name prefix or status, with cursor paging.", route: "organisations/list", input: OrgList, destructive: false },
			crm_organisation_get: { description: "Read one organisation with its people and roles, membership terms and recent timeline.", route: "organisations/get", input: Id, destructive: false },
			crm_organisation_create: { description: "Add an organisation to the CRM.", route: "organisations/create", input: OrgInput, destructive: false },
			crm_organisation_update: { description: "Change an organisation's details, tags, status or linked entries.", route: "organisations/update", input: OrgInput.partial().extend({ id: z.string() }), destructive: true },
			crm_people_find: { description: "Find people by exact email or name prefix.", route: "people/find", input: PersonFind, destructive: false },
			crm_note_add: { description: "Add a note, call, email or meeting to an organisation's timeline; visibleToMember shows it to the organisation.", route: "activities/add", input: Note, destructive: false },
			crm_membership_record: { description: "Record a membership term for an organisation or person (paid or awaiting payment).", route: "memberships/record", input: TermInput, destructive: true },
			crm_tasks_list: { description: "List open follow-up tasks, optionally only mine.", route: "tasks/list", input: z.object({ mine: z.boolean().optional(), cursor: z.string().optional() }), destructive: false },
			crm_task_create: { description: "Create a follow-up task with a due date.", route: "tasks/create", input: TaskInput, destructive: false },
			crm_claim_decide: { description: "Approve, hold or reject a verified claim (rejection needs a reason, sent to the claimant).", route: "claims/decide", input: Decide, destructive: true },
		},
	},
};

export default plugin;
