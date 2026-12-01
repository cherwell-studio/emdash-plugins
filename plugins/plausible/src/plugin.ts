import type { PluginContext, SandboxedPlugin } from "emdash/plugin";
import { z } from "zod";

import { type Interaction, Refusal, budgeted, fail, localeOf, logFailure, ok, parse, translator } from "@cherwell/emdash-kit";
import { handleAdmin } from "./admin";
import { pageSettings, settings, tagConfig } from "./settings";
import { RANGES, getReport } from "./stats";
import { strings } from "./strings";
import { type PageInfo, fragments } from "./tag";

/**
 * Plausible Analytics. The page hook adds Plausible's script (pointed at the
 * site's proxy when there is one); the site serves that proxy with the
 * `./astro` helper. Reports come from the Stats API and are kept in KV.
 */

type RouteCtx = { input: unknown; request: { url: string; method: string; headers: Record<string, string> }; user?: { id: string; role?: number | null }; ui?: { locale?: string } };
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

export const ReportInput = z.object({ range: z.enum(RANGES).optional().default("30d"), fresh: z.boolean().optional().default(false) });

const plugin: SandboxedPlugin = {
	hooks: {
		/** Plausible's script on public pages. A failure leaves the page without it, never broken. */
		"page:fragments": async (event: { page: PageInfo }, raw: Ctx) => {
			const ctx = budgeted(raw, "page:fragments");
			try {
				const s = await pageSettings(ctx);
				if (s.tracking !== "script") return null;
				const list = fragments(tagConfig(s), event.page);
				return list.length ? list : null;
			} catch (err) {
				logFailure(ctx.log, "page:fragments", err);
				return null;
			}
		},
	} as SandboxedPlugin["hooks"],

	routes: {
		/** Totals, visitors over time, top pages and sources. Kept for the cache time unless `fresh`. */
		report: {
			permission: "content:edit_any",
			handler: route("report", async (r, ctx) => {
				const p = parse(ReportInput, r.input);
				if (!p.ok) return p;
				const s = await settings(ctx);
				return ok({ report: await getReport(ctx, s, p.data.range, { fresh: p.data.fresh }) });
			}),
		},

		admin: {
			permission: "content:edit_any",
			handler: route("admin", async (r, ctx) => {
				const t = translator(strings, localeOf(r));
				return handleAdmin(ctx, t, await settings(ctx), r.input as Interaction);
			}),
		},
	},

	mcp: {
		tools: {
			plausible_report: {
				description: "Read the site's Plausible statistics for the last 7 days, 30 days or 12 months: visitors, visits, pageviews, bounce rate, visit duration, visitors over time, top pages and top sources.",
				route: "report",
				input: ReportInput,
				destructive: false,
			},
		},
	},
};

export default plugin;
