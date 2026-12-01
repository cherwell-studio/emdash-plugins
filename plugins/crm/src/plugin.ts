import { pluginResponse } from "emdash/plugin";
import type { PluginContext, SandboxedPlugin } from "emdash/plugin";
import { z } from "zod";

import { type Interaction, Refusal, SERVICE_KEY_HEADER, logFailure, budgeted, setBudget, deliverDue, fail, localeOf, migrate, ok, parse, pruneAudit, pruneDeliveries, serverKeyOk, sweepRateLimits, translator, verifyLink } from "@cherwell/emdash-kit";
import { handleAdmin } from "./admin";
import { work } from "./importer";
import { settings, stores } from "./model";
import { exportPerson, erasePerson } from "./privacy";
import { OrgInput, PersonInput, TaskInput, addTask, completeTask, createOrganisation, currentLinks, logActivity, updateOrganisation, updatePerson } from "./records";
import * as svc from "./service";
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
/** Staff routes: editors and above. */
const staff = (name: string, handler: (r: RouteCtx, ctx: Ctx) => Promise<unknown>, post = false) => ({
	permission: "content:edit_any" as const,
	...(post ? { methods: ["POST" as const] } : {}),
	handler: route(name, handler),
});
/**
 * Service routes, for plugins built on the CRM: public, since a plugin calls them over HTTP, but only
 * a caller holding the Service key gets past the check.
 */
const service = <S extends z.ZodType>(name: string, schema: S, handler: (input: z.infer<S>, ctx: Ctx, s: Awaited<ReturnType<typeof settings>>) => Promise<object> | object) => ({
	public: true as const,
	methods: ["POST" as const],
	request: { body: "json" as const, headers: [SERVICE_KEY_HEADER] },
	handler: route(`service/${name}`, async (r, ctx) => {
		// Its own code, so a caller can tell a wrong key from a refusal it should pass on.
		if (!(await serverKeyOk(ctx, r.request.headers[SERVICE_KEY_HEADER], "serviceKey"))) return fail("SERVICE_KEY");
		const p = parse(schema, r.input);
		if (!p.ok) return p;
		return ok(await handler(p.data as z.infer<S>, ctx, await settings(ctx)));
	}),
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

const plugin: SandboxedPlugin = {
	hooks: {
		"plugin:activate": async (_e, raw) => {
			const ctx = budgeted(raw, "activate");
			await ctx.cron!.schedule("minute", { schedule: "* * * * *" });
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
			if (event.name === "daily") {
				await migrate(ctx, MIGRATIONS);
				await pruneAudit(ctx, s.auditDays);
				await pruneDeliveries(ctx, s.deliveryDays);
				await sweepRateLimits(ctx, 10);
			}
		},
	},

	routes: {
		// ── Service API, for plugins built on the CRM (docs/crm-service.md) ──
		"service/config": service("config", z.object({}).passthrough(), (_i, _ctx, s) => svc.config(s)),
		"service/person": service("person", svc.PersonQuery, (i, ctx, s) => svc.person(ctx, s, i)),
		"service/organisation": service("organisation", svc.OrgQuery, (i, ctx, s) => svc.organisation(ctx, s, i)),
		"service/organisations": service("organisations", svc.OrgSearch, (i, ctx) => svc.organisations(ctx, i)),
		"service/entry-owner": service("entry-owner", svc.EntryQuery, (i, ctx) => svc.entryOwner(ctx, i.entry)),
		"service/timeline": service("timeline", svc.TimelineQuery, (i, ctx) => svc.timeline(ctx, i)),
		"service/organisation/create": service("organisation/create", svc.OrgCreate, async (i, ctx, s) => ({ id: (await svc.createOrganisation(ctx, s, { name: i.name, entries: i.entries }, i.actor, true)).id })),
		"service/organisation/update": service("organisation/update", svc.OrgChange, (i, ctx, s) => svc.changeOrganisation(ctx, s, i)),
		"service/person/ensure": service("person/ensure", svc.PersonEnsure, async (i, ctx, s) => {
			const p = await svc.ensurePerson(ctx, s, { email: i.email, name: i.name }, i.actor);
			return { id: p.id, created: p.created };
		}),
		"service/link": service("link", svc.LinkChange, (i, ctx, s) => svc.link(ctx, s, i)),
		"service/activity": service("activity", svc.ActivityInput, (i, ctx) => svc.activity(ctx, i)),
		"service/record": service("record", svc.RecordInput, (i, ctx) => svc.record(ctx, i)),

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
			const { orgs, people, activities } = stores(ctx);
			const org = await orgs.get(p.data.id);
			if (!org) return fail("NOT_FOUND");
			const links = await currentLinks(ctx, { orgId: p.data.id });
			const persons = await people.getMany(links.map((l) => l.data.personId));
			const log = await activities.query({ where: { orgId: p.data.id }, orderBy: { createdAt: "desc" }, limit: 20 });
			return ok({
				organisation: { id: p.data.id, ...org },
				people: links.map((l) => ({ personId: l.data.personId, name: persons.get(l.data.personId)?.name, email: persons.get(l.data.personId)?.email, role: l.data.role, jobTitle: l.data.jobTitle, primary: l.data.primary })),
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
			crm_organisation_get: { description: "Read one organisation with its people and roles, active plans and recent timeline.", route: "organisations/get", input: Id, destructive: false },
			crm_organisation_create: { description: "Add an organisation to the CRM.", route: "organisations/create", input: OrgInput, destructive: false },
			crm_organisation_update: { description: "Change an organisation's details, tags, status or linked entries.", route: "organisations/update", input: OrgInput.partial().extend({ id: z.string() }), destructive: true },
			crm_people_find: { description: "Find people by exact email or name prefix.", route: "people/find", input: PersonFind, destructive: false },
			crm_note_add: { description: "Add a note, call, email or meeting to an organisation's timeline; visibleToMember shows it to the organisation.", route: "activities/add", input: Note, destructive: false },
			crm_tasks_list: { description: "List open follow-up tasks, optionally only mine.", route: "tasks/list", input: z.object({ mine: z.boolean().optional(), cursor: z.string().optional() }), destructive: false },
			crm_task_create: { description: "Create a follow-up task with a due date.", route: "tasks/create", input: TaskInput, destructive: false },
		},
	},
};

export default plugin;
