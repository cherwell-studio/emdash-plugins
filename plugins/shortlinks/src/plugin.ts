import qrcode from "qrcode-generator";
import { pluginResponse } from "emdash/plugin";
import type { PluginContext, SandboxedPlugin } from "emdash/plugin";
import { z } from "zod";

import {
	type Interaction,
	Refusal,
	logFailure,
	actorOf,
	allow,
	budgetOf,
	budgeted,
	deliverDue,
	fail,
	gridToPng,
	localeOf,
	migrate,
	ok,
	parse,
	pruneAudit,
	pruneDeliveries,
	serverKeyOk,
	setBudget,
	sweepRateLimits,
	toCsv,
	translator,
	verifyLink,
} from "@cherwell/emdash-kit";
import { handleAdmin } from "./admin";
import { work } from "./importer";
import { CODE, LinkInput, UpdateInput, count, createLink, deleteLink, destination, expired, find, linkId, publicView, report, settings, stores, updateLink } from "./links";
import { strings } from "./strings";

/**
 * Short links. The site serves /s/<code> with the `./astro` helper, which
 * calls `resolve` in-process with the server key and the visitor's details;
 * EmDash won't let a plugin route redirect off-site, so the site redirects.
 */

type RouteCtx = { input: unknown; request: { url: string; method: string; headers: Record<string, string> }; requestMeta?: unknown; user?: { id: string; role?: number | null }; ui?: { locale?: string } };
type Ctx = PluginContext;

/** Every handler runs on a budgeted context, and unexpected errors never leak. */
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

/**
 * Stored-data migrations, in order. 1.0 is the first released shape, so the
 * list starts empty; a change to stored records adds a step here (bounded,
 * idempotent, returning false until finished) and a test for it.
 */
const MIGRATIONS: Array<(ctx: Ctx) => Promise<boolean>> = [];

/** Over-long visitor details are cut, never refused: a long user agent or query must not cost the redirect. */
const clip = (n: number) => z.string().transform((v) => v.slice(0, n));
/** A query string cut at a parameter boundary. */
const clipQuery = z.string().transform((v) => (v.length <= 2000 ? v : v.slice(0, v.lastIndexOf("&", 2000) + 1 || 2000)));

const ResolveInput = z.object({
	code: z.string().trim().toLowerCase().max(32),
	scope: z.string().trim().toLowerCase().max(40).optional().default(""),
	query: clipQuery.optional().default(""),
	method: z.string().max(10).optional().default("GET"),
	visitor: z
		.object({
			userAgent: clip(500).nullable().optional(),
			ip: clip(64).nullable().optional(),
			referer: clip(2000).nullable().optional(),
			country: clip(2).nullable().optional(),
			human: z.boolean().optional(),
		})
		.optional(),
});

const scopeField = z.string().trim().toLowerCase().max(40);
const ListInput = z.object({
	campaign: z.string().max(80).optional(),
	status: z.enum(["active", "disabled"]).optional(),
	scope: scopeField.optional(),
	cursor: z.string().max(500).optional(),
	limit: z.number().int().min(1).max(100).optional(),
});
const IdInput = z.object({ code: z.string().trim().toLowerCase().max(32), scope: scopeField.optional().default("") });
const UpdateRouteInput = IdInput.extend({ changes: UpdateInput });

const countryOf = (c: string | null | undefined) => (c && /^[A-Za-z]{2}$/.test(c) ? c.toUpperCase() : null);

/** The first day of the month `months` before now (UTC), as "YYYY-MM". */
export const monthsAgo = (months: number, now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, 1)).toISOString().slice(0, 7);

const hostOf = (u: string | null | undefined) => {
	try {
		return u ? new URL(u).hostname.replace(/^www\./, "") : null;
	} catch {
		return null;
	}
};

const plugin: SandboxedPlugin = {
	hooks: {
		"plugin:activate": async (_e, raw) => {
			const ctx = budgeted(raw, "activate");
			await ctx.cron!.schedule("minute", { schedule: "* * * * *" });
			await ctx.cron!.schedule("daily", { schedule: "40 3 * * *" });
			await migrate(ctx, MIGRATIONS);
		},
		cron: async (event, raw) => {
			const ctx = budgeted(raw, `cron:${event.name}`);
			const s = await settings(ctx);
			setBudget(ctx, s.callBudget);
			if (event.name === "minute") {
				await migrate(ctx, MIGRATIONS);
				await deliverDue(ctx);
				await work(ctx, s);
				// Repeat-click buckets: rows in the rate_limits collection, a few hundred a minute at most.
				await sweepRateLimits(ctx, 0, 3);
			}
			if (event.name === "daily") {
				await pruneDeliveries(ctx, 30);
				await pruneAudit(ctx, s.auditDays);
				// Monthly statistics past retention, 100 per two calls while the budget lasts.
				const { stats } = stores(ctx);
				const cutoff = monthsAgo(s.statsMonths);
				while (budgetOf(ctx).fits(6)) {
					const old = await stats.query({ where: { month: { lt: cutoff } }, limit: 100 });
					if (old.items.length) await stats.deleteMany(old.items.map((m) => m.id));
					if (!old.hasMore) break;
				}
				// Then any rate-limit keys left in KV by versions before the rate_limits collection.
				await sweepRateLimits(ctx, 1000, 5);
			}
		},
	},

	routes: {
		/**
		 * For the site's /s/<code> route only: needs the server key. Says where
		 * to send the visitor and counts the visit (people only, once per IP
		 * per minute per link).
		 */
		resolve: {
			public: true,
			methods: ["POST"],
			request: { body: "json", headers: ["x-server-key"] },
			handler: route("resolve", async (r, ctx) => {
				const s = await settings(ctx);
				if (!s.serverKey || !(await serverKeyOk(ctx, r.request.headers["x-server-key"]))) return fail("FORBIDDEN");
				const p = parse(ResolveInput, r.input);
				if (!p.ok) return p;
				const { code, scope, query, method, visitor } = p.data;
				if (!CODE.test(code)) return ok({ status: "missing", url: s.fallback });
				const found = await find(ctx, scope, code);
				if (!found) return ok({ status: "missing", url: s.fallback });
				if (found.link.status !== "active" || expired(found.link)) return ok({ status: "inactive", url: s.fallback });
				const { url, entry } = await destination(ctx, s, found.link, query);
				if (method.toUpperCase() === "GET") {
					try {
						// A person's repeat visit inside the window isn't counted at all; bots are counted separately.
						const person = visitor?.human === true;
						const fresh = person && s.repeatSeconds > 0 ? await allow(ctx, `click:${found.id}`, visitor?.ip, 1, s.repeatSeconds) : true;
						if (fresh)
							await count(
								ctx,
								found.id,
								{
									query,
									method,
									human: person,
									qr: new URLSearchParams(query).get("qr") === "1",
									country: s.recordCountries ? countryOf(visitor?.country) : null,
									refererHost: s.recordReferrers ? hostOf(visitor?.referer) : null,
								},
								s.timeZone,
							);
					} catch (err) {
						// Counting must never cost the visitor their redirect.
						logFailure(ctx.log, "route:resolve:count", err);
					}
				}
				return ok({ status: "active", url, entry, redirect: Number(s.redirectStatus) });
			}),
		},

		/** A QR code PNG for a signed short URL (signed so it can't be used to mint arbitrary QR codes). */
		qr: {
			public: true,
			methods: ["GET"],
			response: "raw",
			cacheControl: "private, max-age=3600",
			handler: route("qr", async (r, ctx) => {
				const target = await verifyLink(ctx, "qr", (r.input as Record<string, unknown>)?.t);
				if (!target) return pluginResponse({ status: 403, headers: { "Content-Type": "text/plain" }, body: { kind: "text", value: "Link expired" } });
				const s = await settings(ctx);
				const q = qrcode(0, s.qrLevel as "L" | "M" | "Q" | "H");
				q.addData(`${target}${target.includes("?") ? "&" : "?"}qr=1`);
				q.make();
				const png = await gridToPng((row, col) => q.isDark(row, col), q.getModuleCount(), s.qrScale, s.qrMargin);
				return pluginResponse({ status: 200, headers: { "Content-Type": "image/png", "Content-Disposition": 'inline; filename="qr.png"' }, body: { kind: "bytes", value: png } as never });
			}) as never,
		},

		/** CSV of every link, from a signed link the admin creates. */
		export: {
			public: true,
			methods: ["GET"],
			response: "raw",
			handler: route("export", async (r, ctx) => {
				if (!(await verifyLink(ctx, "export", (r.input as Record<string, unknown>)?.t))) return pluginResponse({ status: 403, headers: { "Content-Type": "text/plain" }, body: { kind: "text", value: "Link expired" } });
				const s = await settings(ctx);
				// 100 links a call: 2,000 in a sandbox (28 calls), more when Host calls per run is raised for in-process installs.
				setBudget(ctx, s.callBudget);
				const pages = Math.min(500, Math.max(1, budgetOf(ctx).remaining() - 6));
				const rows: Array<Record<string, unknown>> = [];
				let cursor: string | undefined;
				for (let page = 0; page < pages; page++) {
					const res = await stores(ctx).links.query({ orderBy: { createdAt: "asc" }, limit: 100, cursor });
					for (const l of res.items) {
						const v = publicView(l.data, s);
						rows.push({ ...v, utm_source: l.data.utm?.source, utm_medium: l.data.utm?.medium, utm_campaign: l.data.utm?.campaign, ...Object.fromEntries(Object.entries(l.data.custom).map(([k, x]) => [`custom_${k}`, x])) });
					}
					if (!res.hasMore) break;
					cursor = res.cursor;
				}
				const columns = [...new Set(["code", "scope", "path", "target", "title", "campaign", "status", "expiresAt", "clicks", "createdAt", "utm_source", "utm_medium", "utm_campaign", ...rows.flatMap((x) => Object.keys(x).filter((k) => k.startsWith("custom_")))])];
				return pluginResponse({ status: 200, headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="shortlinks-${new Date().toISOString().slice(0, 10)}.csv"` }, body: { kind: "text", value: toCsv(columns, rows) } });
			}) as never,
		},

		"links/list": {
			permission: "content:edit_any",
			handler: route("links/list", async (r, ctx) => {
				const p = parse(ListInput, r.input);
				if (!p.ok) return p;
				const s = await settings(ctx);
				const where: Record<string, string> = {};
				if (p.data.campaign) where.campaign = p.data.campaign;
				if (p.data.status) where.status = p.data.status;
				if (p.data.scope !== undefined) where.scope = p.data.scope;
				const res = await stores(ctx).links.query({ where, orderBy: { createdAt: "desc" }, limit: p.data.limit ?? 50, cursor: p.data.cursor });
				return ok({ links: res.items.map((l) => publicView(l.data, s)), cursor: res.hasMore ? res.cursor : null });
			}),
		},
		"links/get": {
			permission: "content:edit_any",
			handler: route("links/get", async (r, ctx) => {
				const p = parse(IdInput.extend({ days: z.number().int().min(1).max(366).optional() }), r.input);
				if (!p.ok) return p;
				const s = await settings(ctx);
				const found = await find(ctx, p.data.scope, p.data.code);
				if (!found) return fail("NOT_FOUND");
				return ok({ link: publicView(found.link, s), report: await report(ctx, found.id, p.data.days ?? 30, s.timeZone) });
			}),
		},
		"links/create": {
			permission: "content:edit_any",
			methods: ["POST"],
			handler: route("links/create", async (r, ctx) => {
				const p = parse(LinkInput, r.input);
				if (!p.ok) return p;
				const s = await settings(ctx);
				const res = await createLink(ctx, s, p.data, actorOf(r));
				return ok({ link: publicView(res.link, s) });
			}),
		},
		"links/update": {
			permission: "content:edit_any",
			methods: ["POST"],
			handler: route("links/update", async (r, ctx) => {
				const p = parse(UpdateRouteInput, r.input);
				if (!p.ok) return p;
				const s = await settings(ctx);
				const link = await updateLink(ctx, s, linkId(p.data.scope, p.data.code), p.data.changes, actorOf(r));
				return ok({ link: publicView(link, s) });
			}),
		},
		"links/delete": {
			permission: "content:edit_any",
			methods: ["POST"],
			handler: route("links/delete", async (r, ctx) => {
				const p = parse(IdInput, r.input);
				if (!p.ok) return p;
				await deleteLink(ctx, await settings(ctx), linkId(p.data.scope, p.data.code), actorOf(r));
				return ok({});
			}),
		},

		admin: {
			permission: "content:edit_any",
			handler: route("admin", async (r, ctx) => {
				const t = translator(strings, localeOf(r));
				return handleAdmin(ctx, t, await settings(ctx), r.input as Interaction, actorOf(r, "admin"), r.user);
			}),
		},
	},

	mcp: {
		tools: {
			shortlinks_list: { description: "List short links, newest first, optionally by campaign, status or site. Pass the cursor to page.", route: "links/list", input: ListInput, destructive: false },
			shortlink_get: { description: "Read one short link and its daily clicks, QR scans, top countries and referrers.", route: "links/get", input: IdInput.extend({ days: z.number().int().min(1).max(366).optional() }), destructive: false },
			shortlink_create: { description: "Create a live short link to a URL or an entry (collection:id), with optional code, campaign, UTM tags and expiry.", route: "links/create", input: LinkInput, destructive: true },
			shortlink_update: { description: "Change where a short link goes, its UTM tags, expiry or status (active/disabled).", route: "links/update", input: UpdateRouteInput, destructive: true },
			shortlink_delete: { description: "Delete a short link and its statistics. Visitors then reach the fallback page.", route: "links/delete", input: IdInput, destructive: true },
		},
	},
};

export default plugin;
