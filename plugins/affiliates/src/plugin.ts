import type { PluginContext, SandboxedPlugin } from "emdash/plugin";
import { z } from "zod";

import {
	type Interaction,
	Refusal,
	actorOf,
	budgetOf,
	budgeted,
	deliverDue,
	fail,
	localeOf,
	logFailure,
	migrate,
	ok,
	parse,
	pruneAudit,
	pruneDeliveries,
	safeEqual,
	serverKeyOk,
	setBudget,
	sweepRateLimits,
	translator,
} from "@cherwell/emdash-kit";
import { handleAdmin } from "./admin";
import { LinkInput, ProgrammeInput, allProgrammes, checkHealth, createLink, noteEntry, pagesLinking, prune, publicConfig, report, resolveClick, retireLink, rowFrom, runSync, saveProgramme, scheduleSync, upsertConversion, workImport } from "./core";
import { hrefsIn, matcher } from "./match";
import { settings, stores } from "./model";
import { NETWORKS } from "./networks";
import { strings } from "./strings";

/**
 * Affiliates. Editors paste the merchant's own page as a plain link; while a
 * programme is active the site's helper (`./astro`) renders it as a tracked
 * /go/ link marked sponsored. The site's /go route asks `click` (in-process,
 * with the server key) where to send the visitor, because EmDash won't let a
 * plugin route redirect off-site.
 */

type RouteCtx = { input: unknown; request: { url: string; method: string; headers: Record<string, string> }; requestMeta?: unknown; user?: { id: string; role?: number }; ui?: { locale?: string } };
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

/** A postback body: JSON, form-encoded, or nothing. */
function bodyFields(raw: unknown): Record<string, unknown> {
	if (raw && typeof raw === "object") return raw as Record<string, unknown>;
	const text = typeof raw === "string" ? raw.trim() : "";
	if (!text) return {};
	if (text.startsWith("{")) {
		try {
			const v = JSON.parse(text) as unknown;
			return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
		} catch {
			return {};
		}
	}
	return Object.fromEntries(new URLSearchParams(text));
}

const MIGRATIONS: Array<(ctx: Ctx) => Promise<boolean>> = [];

const ClickInput = z.object({
	slug: z.string().trim().toLowerCase().max(61).optional(),
	to: z.string().max(2048).optional(),
	visitor: z
		.object({
			human: z.boolean().optional(),
			page: z.string().max(300).nullable().optional(),
			country: z.string().max(2).nullable().optional(),
			device: z.enum(["mobile", "desktop", "tablet"]).nullable().optional(),
		})
		.optional(),
});
const IdInput = z.object({ id: z.string().max(60) });
const SaveInput = ProgrammeInput.extend({ id: z.string().max(60).optional() });
const SlugInput = z.object({ slug: z.string().max(61) });
const ReportInput = z.object({ days: z.number().int().min(1).max(400).optional() });
const PagesInput = z.object({ host: z.string().max(200).optional() });
const DecorateInput = z.object({ urls: z.array(z.string().max(2048)).max(50) });
const ConvListInput = z.object({ status: z.enum(["pending", "approved", "paid", "declined"]).optional(), cursor: z.string().max(500).optional(), limit: z.number().int().min(1).max(100).optional() });

const plugin: SandboxedPlugin = {
	hooks: {
		"plugin:activate": async (_e, raw) => {
			const ctx = budgeted(raw, "activate");
			await ctx.cron!.schedule("minute", { schedule: "* * * * *" });
			await ctx.cron!.schedule("daily", { schedule: "30 3 * * *" });
			await migrate(ctx, MIGRATIONS);
		},
		cron: async (event, raw) => {
			const ctx = budgeted(raw, `cron:${event.name}`);
			const s = await settings(ctx);
			setBudget(ctx, s.callBudget);
			// Each task on its own: one that fails (a poison row, a storage error) must not stop the rest.
			const step = async (name: string, fn: () => Promise<unknown>) => {
				try {
					await fn();
				} catch (err) {
					logFailure(ctx.log, `cron:${event.name}:${name}`, err);
				}
			};
			if (event.name === "minute") {
				await step("migrate", () => migrate(ctx, MIGRATIONS));
				await step("import", () => workImport(ctx, s));
				await step("sync", () => runSync(ctx, s));
				await step("webhooks", () => deliverDue(ctx));
				await step("prune", async () => {
					if (budgetOf(ctx).fits(4) && (await ctx.kv.get("prune:more"))) await prune(ctx, s, false);
				});
				await step("rateLimits", async () => {
					if (budgetOf(ctx).fits(4)) await sweepRateLimits(ctx, 2, 1);
				});
			}
			if (event.name === "daily") {
				await step("schedule", () => scheduleSync(ctx, s));
				await step("audit", () => pruneAudit(ctx, s.auditDays));
				await step("deliveries", () => pruneDeliveries(ctx, s.deliveryDays));
				await step("rateLimits", () => sweepRateLimits(ctx, 5));
				if (s.healthChecks) await step("health", () => checkHealth(ctx, s, 4));
				await step("prune", () => prune(ctx, s));
			}
		},
		/** Remember which programmes each entry's links reach (one KV write), for the Pages screen. */
		"content:afterSave": async (event, raw) => {
			const ctx = budgeted(raw, "afterSave");
			try {
				const id = String((event as { id?: string }).id ?? event.content.id ?? "");
				if (id) await noteEntry(ctx, await settings(ctx), `${event.collection}:${id}`, hrefsIn(event.content));
			} catch (err) {
				logFailure(ctx.log, "afterSave", err);
			}
		},
		"content:afterDelete": async (event, raw) => {
			const ctx = budgeted(raw, "afterDelete");
			if (event.permanent) await ctx.kv.delete(`refs:${event.collection}:${event.id}`);
		},
	},

	routes: {
		/** What the site's helper needs to mark links: active programmes' hosts and managed links. Cached. */
		config: {
			public: true,
			methods: ["GET"],
			cacheControl: "public, max-age=60",
			handler: route("config", async (_r, ctx) => {
				const { day: _day, ...config } = (await publicConfig(ctx, await settings(ctx))) as Awaited<ReturnType<typeof publicConfig>> & { day?: string };
				return ok({ config });
			}),
		},

		/** For the site's /go route only (server key): where to send the visitor, with a fresh click id. */
		click: {
			public: true,
			methods: ["POST"],
			request: { body: "json", headers: ["x-server-key"] },
			handler: route("click", async (r, ctx) => {
				const s = await settings(ctx);
				if (!s.serverKey || !(await serverKeyOk(ctx, r.request.headers["x-server-key"]))) return fail("FORBIDDEN");
				const p = parse(ClickInput, r.input);
				if (!p.ok) return p;
				if (!p.data.slug && !p.data.to) return fail("NOT_FOUND");
				const v = p.data.visitor ?? {};
				return ok(await resolveClick(ctx, s, { slug: p.data.slug, to: p.data.to }, { human: v.human === true, page: v.page ?? null, country: v.country ?? null, device: v.device ?? null }));
			}),
		},

		/**
		 * Networks report a transaction here, by GET or POST, with
		 * ?network=<key>&token=<postback token> (or the X-Postback-Token
		 * header). Fields may use our names (id, click, status, amount,
		 * commission, currency, occurred_at) or the network's export headings.
		 */
		postback: {
			public: true,
			methods: ["GET", "POST"],
			// Text, so a GET with no body, a JSON post and a form post all arrive.
			request: { body: "text", headers: ["x-postback-token"] },
			handler: route("postback", async (r, ctx) => {
				const s = await settings(ctx);
				const q = new URL(r.request.url).searchParams;
				const input: Record<string, unknown> = { ...Object.fromEntries(q), ...bodyFields(r.input) };
				const given = r.request.headers["x-postback-token"] ?? String(input.token ?? "");
				if (!s.postbackSecret || !safeEqual(given, s.postbackSecret)) return fail("FORBIDDEN");
				const network = String(input.network ?? "");
				if (!NETWORKS[network]) return fail("UNKNOWN_NETWORK");
				const fields = Object.fromEntries(Object.entries(input).filter(([k]) => k !== "token" && k !== "network").map(([k, v]) => [k, String(v ?? "")]));
				const canonical = { id: fields.id, click: fields.click, status: fields.status, amount: fields.amount, commission: fields.commission, currency: fields.currency, occurred_at: fields.occurred_at };
				const mapped = rowFrom(network, fields);
				const row = {
					id: canonical.id || mapped.id,
					click: canonical.click || mapped.click,
					status: canonical.status || mapped.status,
					amount: canonical.amount || mapped.amount,
					commission: canonical.commission || mapped.commission,
					currency: canonical.currency || mapped.currency,
					occurredAt: canonical.occurred_at || mapped.occurredAt,
				};
				const res = await upsertConversion(ctx, s, network, row, null);
				if (res.outcome === "refused") return fail("INVALID_INPUT");
				return ok({ outcome: res.outcome, matched: res.matched });
			}),
		},

		"programmes/list": {
			permission: "content:edit_any",
			handler: route("programmes/list", async (_r, ctx) => ok({ programmes: (await allProgrammes(ctx)).map((p) => ({ id: p.id, ...p.data })) })),
		},
		"programmes/save": {
			permission: "settings:manage",
			methods: ["POST"],
			handler: route("programmes/save", async (r, ctx) => {
				if ((r.user?.role ?? 0) < 50) return fail("FORBIDDEN");
				const p = parse(SaveInput, r.input);
				if (!p.ok) return p;
				const { id, ...input } = p.data;
				return ok({ id: await saveProgramme(ctx, id ?? null, input, actorOf(r)) });
			}),
		},
		"links/list": {
			permission: "content:edit_any",
			handler: route("links/list", async (r, ctx) => {
				const cursor = (r.input as Record<string, unknown>)?.cursor;
				const res = await stores(ctx).links.query({ orderBy: { createdAt: "desc" }, limit: 50, cursor: typeof cursor === "string" ? cursor : undefined });
				return ok({ links: res.items.map((l) => l.data), cursor: res.hasMore ? res.cursor : null });
			}),
		},
		"links/create": {
			permission: "content:edit_any",
			methods: ["POST"],
			handler: route("links/create", async (r, ctx) => {
				const p = parse(LinkInput, r.input);
				if (!p.ok) return p;
				const s = await settings(ctx);
				const res = await createLink(ctx, p.data, actorOf(r));
				return ok({ slug: res.slug, path: `${s.prefix}${res.slug}`, programmeId: res.link.programmeId });
			}),
		},
		"links/retire": {
			permission: "content:edit_any",
			methods: ["POST"],
			handler: route("links/retire", async (r, ctx) => {
				const p = parse(SlugInput, r.input);
				if (!p.ok) return p;
				await retireLink(ctx, p.data.slug, actorOf(r));
				return ok({});
			}),
		},
		/** How the site would render these URLs today. */
		"links/decorate": {
			permission: "content:edit_any",
			methods: ["POST"],
			handler: route("links/decorate", async (r, ctx) => {
				const p = parse(DecorateInput, r.input);
				if (!p.ok) return p;
				const m = matcher(await publicConfig(ctx, await settings(ctx)), [new URL(ctx.site.url).hostname]);
				return ok({ links: p.data.urls.map((u) => ({ url: u, ...m.decorate(u) })) });
			}),
		},
		report: {
			permission: "content:edit_any",
			handler: route("report", async (r, ctx) => {
				const p = parse(ReportInput, r.input);
				if (!p.ok) return p;
				return ok(await report(ctx, p.data.days ?? 30));
			}),
		},
		pages: {
			permission: "content:edit_any",
			handler: route("pages", async (r, ctx) => {
				const p = parse(PagesInput, r.input);
				if (!p.ok) return p;
				return ok({ pages: (await pagesLinking(ctx, p.data.host)).slice(0, 500) });
			}),
		},
		"conversions/list": {
			permission: "content:edit_any",
			handler: route("conversions/list", async (r, ctx) => {
				const p = parse(ConvListInput, r.input);
				if (!p.ok) return p;
				const res = await stores(ctx).conversions.query({ where: p.data.status ? { status: p.data.status } : {}, orderBy: { occurredAt: "desc" }, limit: p.data.limit ?? 50, cursor: p.data.cursor });
				return ok({ conversions: res.items.map((c) => ({ id: c.id, ...c.data })), cursor: res.hasMore ? res.cursor : null });
			}),
		},

		admin: {
			permission: "content:edit_any",
			handler: route("admin", async (r, ctx) => {
				const t = translator(strings, localeOf(r));
				return handleAdmin(ctx, t, await settings(ctx), r.input as Interaction, actorOf(r, "admin"), (r.user?.role ?? 0) >= 50);
			}),
		},
	},

	mcp: {
		tools: {
			affiliate_programmes_list: { description: "List affiliate programmes: network, hosts, status, dates and whether every link to their hosts is tracked.", route: "programmes/list", input: z.object({}), destructive: false },
			affiliate_link_create: { description: "Create a managed affiliate link (/go/<slug>) to a merchant page. The programme is found from the URL's host unless given.", route: "links/create", input: LinkInput, destructive: false },
			affiliate_link_retire: { description: "Retire a managed link. It keeps redirecting, untracked.", route: "links/retire", input: SlugInput, destructive: true },
			affiliate_links_decorate: { description: "Show how the site would render up to 50 URLs: tracked /go/ link and programme, or plain.", route: "links/decorate", input: DecorateInput, destructive: false },
			affiliate_report: { description: "Clicks, conversions and commission by programme and by page over the last N days (default 30).", route: "report", input: ReportInput, destructive: false },
			affiliate_pages: { description: "Entries linking to an affiliate programme's hosts, optionally for one host.", route: "pages", input: PagesInput, destructive: false },
			affiliate_conversions_list: { description: "List reported conversions, newest first, optionally by status.", route: "conversions/list", input: ConvListInput, destructive: false },
		},
	},
};

export default plugin;
