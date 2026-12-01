import { pluginResponse } from "emdash/plugin";
import type { PluginContext, SandboxedPlugin } from "emdash/plugin";
import { z } from "zod";

import {
	type Interaction,
	Refusal,
	actorOf,
	budgeted,
	deliverDue,
	emailInteraction,
	fail,
	localeOf,
	logFailure,
	metaOf,
	migrate,
	ok,
	parse,
	pruneAudit,
	pruneDeliveries,
	safeEqual,
	setBudget,
	sweepRateLimits,
	toCsv,
	translator,
	verifyLink,
} from "@cherwell/emdash-kit";
import { handleAdmin } from "./admin";
import { EMAILS } from "./emails";
import { CampaignInput, digestQueue, draft, draftDigest, notePublished, releaseScheduled, retryFailed, sendBatch, setState, start, updateDraft } from "./campaigns";
import { settings, stores, topicsOf } from "./model";
import { strings } from "./strings";
import { BounceInput, PreferencesInput, bounce, confirm, continueImport, eraseSubscriber, exportSubscriber, preferences, prunePending, subscribe, updatePreferences } from "./subscribers";

/**
 * Newsletter. Public routes are called from the site's own pages (signup
 * form, confirm page, preference centre); links in emails land on those
 * pages, which post back, so mail scanners can't confirm or unsubscribe.
 */

type RouteCtx = { input: unknown; request: { url: string; method: string; headers: Record<string, string> }; requestMeta?: unknown; user?: { id: string; email?: string; role?: number }; ui?: { locale?: string } };
type Ctx = PluginContext;

const ADMIN_ROLE = 50;
/** Defence in depth: the host checks the route permission, and the handler checks the role again. */
const isAdmin = (r: RouteCtx) => (r.user?.role ?? 0) >= ADMIN_ROLE;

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

const MIGRATIONS: Array<(ctx: Ctx) => Promise<boolean>> = [];

const text = (status: number, value: string) => pluginResponse({ status, headers: { "Content-Type": "text/plain" }, body: { kind: "text", value } });

const ConfirmInput = z.object({ s: z.string().max(60), t: z.string().max(100) });
const ManageInput = z.object({ s: z.string().max(60), k: z.string().max(64) });
const IdInput = z.object({ id: z.string().max(80) });
const ListInput = z.object({ status: z.enum(["draft", "scheduled", "sending", "paused", "sent", "cancelled"]).optional(), cursor: z.string().max(500).optional(), limit: z.number().int().min(1).max(100).optional() });
const UpdateInput = IdInput.extend({ changes: CampaignInput.partial() });
const ScheduleInput = IdInput.extend({ sendAt: z.string().datetime({ offset: true }).nullable().optional() });
const StateInput = IdInput.extend({ to: z.enum(["paused", "sending", "cancelled", "draft"]) });
const EmailInput = z.object({ email: z.string().trim().toLowerCase().email() });

const campaignView = (id: string, c: Awaited<ReturnType<ReturnType<typeof stores>["campaigns"]["get"]>> & object) => ({
	id,
	subject: c.subject,
	status: c.status,
	topics: c.topics,
	digest: c.digest,
	sendAt: c.sendAt,
	sent: c.sent,
	failed: c.failed,
	skipped: c.skipped,
	createdAt: c.createdAt,
	startedAt: c.startedAt,
	finishedAt: c.finishedAt,
});

const plugin: SandboxedPlugin = {
	hooks: {
		"plugin:activate": async (_e, raw) => {
			const ctx = budgeted(raw, "activate");
			await ctx.cron!.schedule("minute", { schedule: "* * * * *" });
			await ctx.cron!.schedule("daily", { schedule: "20 3 * * *" });
			await migrate(ctx, MIGRATIONS);
		},
		cron: async (event, raw) => {
			const ctx = budgeted(raw, `cron:${event.name}`);
			const s = await settings(ctx);
			setBudget(ctx, s.callBudget);
			if (event.name === "minute") {
				await migrate(ctx, MIGRATIONS);
				await releaseScheduled(ctx);
				const sent = await sendBatch(ctx, s);
				if (!sent) await retryFailed(ctx, s);
				await deliverDue(ctx);
				// Expired rate-limit rows, a little every minute so a busy form never builds a backlog.
				await sweepRateLimits(ctx, 5, 2);
			}
			if (event.name === "daily") {
				await prunePending(ctx, s);
				await pruneAudit(ctx, s.auditDays);
				await pruneDeliveries(ctx, 30);
				await sweepRateLimits(ctx, 10);
				if (await ctx.kv.get("import:left")) await continueImport(ctx, s, "cron");
			}
		},
		/** Newly published entries in the digest collections wait for the next digest. */
		"content:afterPublish": async (event, raw) => {
			const ctx = budgeted(raw, "afterPublish");
			try {
				const e = event as unknown as { collection: string; content: Record<string, unknown> };
				await notePublished(ctx, await settings(ctx), e.collection, e.content);
			} catch (err) {
				logFailure(ctx.log, "afterPublish", err);
			}
		},
	},

	routes: {
		/**
		 * Signup. Always answers `{ ok: true }`, whether or not the address is new, with the Thanks page
		 * setting as `thanks` (on refusals too), so the site helper can redirect without another call.
		 */
		subscribe: {
			public: true,
			methods: ["POST"],
			handler: route("subscribe", async (r, ctx) => {
				const s = await settings(ctx);
				try {
					await subscribe(ctx, s, r.input, { ip: metaOf(r).ip });
				} catch (err) {
					if (err instanceof Refusal) return { ...fail(err.code), thanks: s.thanksPath };
					throw err;
				}
				return ok({ thanks: s.thanksPath });
			}),
		},
		/** The site's confirm page posts the id and token from the email link. */
		confirm: {
			public: true,
			methods: ["POST"],
			handler: route("confirm", async (r, ctx) => {
				const p = parse(ConfirmInput, r.input);
				if (!p.ok) return p;
				return ok(await confirm(ctx, await settings(ctx), p.data.s, p.data.t));
			}),
		},
		/** The preference centre: read with a manage link, post changes back. */
		preferences: {
			public: true,
			methods: ["GET", "POST"],
			handler: route("preferences", async (r, ctx) => {
				const s = await settings(ctx);
				if (r.request.method === "GET") {
					const p = parse(ManageInput, r.input);
					if (!p.ok) return p;
					return ok(await preferences(ctx, s, p.data.s, p.data.k));
				}
				const p = parse(PreferencesInput, r.input);
				if (!p.ok) return p;
				return ok(await updatePreferences(ctx, s, p.data));
			}),
		},
		/** Bounces and complaints from your email provider, with the bounce secret in a header. */
		bounce: {
			public: true,
			methods: ["POST"],
			request: { body: "json", headers: ["x-bounce-secret"] },
			handler: route("bounce", async (r, ctx) => {
				const s = await settings(ctx);
				if (!s.bounceSecret || !safeEqual(r.request.headers["x-bounce-secret"] ?? "", s.bounceSecret)) return fail("FORBIDDEN");
				const p = parse(BounceInput, r.input);
				if (!p.ok) return p;
				await bounce(ctx, s, p.data);
				return ok({});
			}),
		},
		/** What topics the signup form can offer, and the consent wording to show beside it. */
		config: {
			public: true,
			methods: ["GET"],
			cacheControl: "public, max-age=300",
			handler: route("config", async (_r, ctx) => {
				const s = await settings(ctx);
				return ok({ topics: topicsOf(s), consentWording: s.consentWording, turnstile: Boolean(s.turnstileSecret) });
			}),
		},

		/** CSV of confirmed subscribers, from a signed link the admin creates. */
		export: {
			public: true,
			methods: ["GET"],
			response: "raw",
			handler: route("export", async (r, ctx) => {
				if (!(await verifyLink(ctx, "export", (r.input as Record<string, unknown>)?.t))) return text(403, "Link expired");
				const rows: Array<Record<string, unknown>> = [];
				let cursor: string | undefined;
				for (let page = 0; page < 20; page++) {
					const res = await stores(ctx).subscribers.query({ where: { status: "confirmed" }, orderBy: { createdAt: "asc" }, limit: 100, cursor });
					for (const { data } of res.items) rows.push({ email: data.email, name: data.name, topics: data.topics.join(";"), frequency: data.frequency, consent_at: data.consent?.at, consent_wording: data.consent?.wording, source: data.consent?.source, confirmed_at: data.confirmedAt });
					if (!res.hasMore) break;
					cursor = res.cursor;
				}
				return pluginResponse({ status: 200, headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="subscribers-${new Date().toISOString().slice(0, 10)}.csv"` }, body: { kind: "text", value: toCsv(["email", "name", "topics", "frequency", "consent_at", "consent_wording", "source", "confirmed_at"], rows) } });
			}) as never,
		},
		/** A subject access download, from a signed link on the Data requests page. */
		"privacy/download": {
			public: true,
			methods: ["GET"],
			response: "raw",
			handler: route("privacy/download", async (r, ctx) => {
				const email = await verifyLink(ctx, "privacy", (r.input as Record<string, unknown>)?.t);
				if (!email) return text(403, "Link expired");
				const data = await exportSubscriber(ctx, email);
				return pluginResponse({ status: 200, headers: { "Content-Type": "application/json", "Content-Disposition": 'attachment; filename="newsletter-data.json"' }, body: { kind: "text", value: JSON.stringify(data, null, 2) } });
			}) as never,
		},

		"campaigns/list": {
			permission: "content:edit_any",
			handler: route("campaigns/list", async (r, ctx) => {
				const p = parse(ListInput, r.input);
				if (!p.ok) return p;
				const res = await stores(ctx).campaigns.query({ where: p.data.status ? { status: p.data.status } : {}, orderBy: { createdAt: "desc" }, limit: p.data.limit ?? 25, cursor: p.data.cursor });
				return ok({ campaigns: res.items.map((c) => campaignView(c.id, c.data)), cursor: res.hasMore ? res.cursor : null });
			}),
		},
		"campaigns/get": {
			permission: "content:edit_any",
			handler: route("campaigns/get", async (r, ctx) => {
				const p = parse(IdInput, r.input);
				if (!p.ok) return p;
				const c = await stores(ctx).campaigns.get(p.data.id);
				if (!c) return fail("NOT_FOUND");
				return ok({ campaign: { ...campaignView(p.data.id, c), body: c.body } });
			}),
		},
		"campaigns/draft": {
			permission: "content:edit_any",
			methods: ["POST"],
			handler: route("campaigns/draft", async (r, ctx) => {
				const p = parse(CampaignInput, r.input);
				if (!p.ok) return p;
				return ok({ id: await draft(ctx, p.data, actorOf(r)) });
			}),
		},
		"campaigns/update": {
			permission: "content:edit_any",
			methods: ["POST"],
			handler: route("campaigns/update", async (r, ctx) => {
				const p = parse(UpdateInput, r.input);
				if (!p.ok) return p;
				await updateDraft(ctx, p.data.id, p.data.changes, actorOf(r));
				return ok({});
			}),
		},
		"campaigns/digest": {
			permission: "content:edit_any",
			methods: ["GET", "POST"],
			handler: route("campaigns/digest", async (r, ctx) => {
				if (r.request.method === "GET") return ok({ items: await digestQueue(ctx) });
				const given = (r.input as Record<string, unknown> | null)?.subject;
				const subject = typeof given === "string" && given.trim() ? given : (await settings(ctx)).digestSubject;
				return ok({ id: await draftDigest(ctx, actorOf(r), subject) });
			}),
		},
		/** Sending to the list is for administrators. */
		"campaigns/send": {
			permission: "settings:manage",
			methods: ["POST"],
			handler: route("campaigns/send", async (r, ctx) => {
				if (!isAdmin(r)) return fail("FORBIDDEN");
				const p = parse(ScheduleInput, r.input);
				if (!p.ok) return p;
				await start(ctx, await settings(ctx), p.data.id, p.data.sendAt ?? null, actorOf(r));
				return ok({});
			}),
		},
		"campaigns/state": {
			permission: "content:edit_any",
			methods: ["POST"],
			handler: route("campaigns/state", async (r, ctx) => {
				const p = parse(StateInput, r.input);
				if (!p.ok) return p;
				await setState(ctx, p.data.id, p.data.to, actorOf(r));
				return ok({});
			}),
		},
		"subscribers/stats": {
			permission: "content:edit_any",
			handler: route("subscribers/stats", async (_r, ctx) => {
				const { subscribers } = stores(ctx);
				const [confirmed, pending, paused, unsubscribed] = await Promise.all(["confirmed", "pending", "paused", "unsubscribed"].map((status) => subscribers.count({ status })));
				return ok({ confirmed, pending, paused, unsubscribed });
			}),
		},
		"privacy/export": {
			permission: "users:manage",
			methods: ["POST"],
			handler: route("privacy/export", async (r, ctx) => {
				if (!isAdmin(r)) return fail("FORBIDDEN");
				const p = parse(EmailInput, r.input);
				if (!p.ok) return p;
				return ok(await exportSubscriber(ctx, p.data.email));
			}),
		},
		"privacy/erase": {
			permission: "users:manage",
			methods: ["POST"],
			handler: route("privacy/erase", async (r, ctx) => {
				if (!isAdmin(r)) return fail("FORBIDDEN");
				const p = parse(EmailInput, r.input);
				if (!p.ok) return p;
				return ok(await eraseSubscriber(ctx, p.data.email, actorOf(r)));
			}),
		},

		admin: {
			permission: "content:edit_any",
			handler: route("admin", async (r, ctx) => {
				const t = translator(strings, localeOf(r));
				const u = r.user as { id: string; email: string; role: number } | undefined;
				// The Emails screen (kit email-screens.ts): the confirmation email and the frame around campaigns.
				const mail = await emailInteraction(ctx, t, r.input as Interaction, EMAILS, u);
				if (mail) return mail;
				return handleAdmin(ctx, t, await settings(ctx), r.input as Interaction, u);
			}),
		},
	},

	mcp: {
		tools: {
			newsletter_campaigns_list: { description: "List newsletter campaigns, newest first, with send progress. Filter by status; pass the cursor to page.", route: "campaigns/list", input: ListInput, destructive: false },
			newsletter_campaign_get: { description: "Read one campaign, including its body.", route: "campaigns/get", input: IdInput, destructive: false },
			newsletter_campaign_draft: { description: "Save a draft campaign (subject, light-Markdown body, optional topics). Nothing is sent.", route: "campaigns/draft", input: CampaignInput, destructive: false },
			newsletter_campaign_update: { description: "Change a draft campaign's subject, body or topics.", route: "campaigns/update", input: UpdateInput, destructive: false },
			newsletter_digest_draft: { description: "Draft a digest campaign from entries published since the last digest.", route: "campaigns/digest", input: z.object({ subject: z.string().max(200).optional() }), destructive: false },
			newsletter_campaign_send: { description: "Send a draft campaign to subscribers now, or schedule it with sendAt (ISO time). Administrators only.", route: "campaigns/send", input: ScheduleInput, destructive: true },
			newsletter_campaign_state: { description: "Pause, resume (to: sending), cancel, or return a scheduled campaign to draft.", route: "campaigns/state", input: StateInput, destructive: true },
			newsletter_subscriber_stats: { description: "Count subscribers by status.", route: "subscribers/stats", input: z.object({}), destructive: false },
		},
	},
};

export default plugin;
