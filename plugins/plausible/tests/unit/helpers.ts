import { ADMIN, type TestContext, callRoute, createTestContext, runHook } from "@cherwell/emdash-kit/testing";

import plugin from "../../src/plugin";
import { forgetSettings } from "../../src/settings";

export { plugin };
export const dir = new URL("../..", import.meta.url).pathname;

type Answer = (body: Record<string, any>) => Response | Promise<Response>;

/** A Stats API stand-in: answers each query by what it asks for. */
export const statsApi = (over: Partial<Record<"totals" | "series" | "pages" | "sources", unknown[]>> = {}, status = 200): Answer => (body) => {
	if (status !== 200) return new Response("{}", { status });
	const dim = body.dimensions?.[0];
	const results = !dim
		? (over.totals ?? [{ metrics: [1200, 1500, 4100, 52.4, 95], dimensions: [] }])
		: dim.startsWith("time:")
			? (over.series ?? [
					{ metrics: [40], dimensions: ["2026-11-29"] },
					{ metrics: [30], dimensions: ["2026-11-28"] },
				])
			: dim === "event:page"
				? (over.pages ?? [{ metrics: [500, 900], dimensions: ["/walks/"] }])
				: (over.sources ?? [{ metrics: [300], dimensions: ["Google"] }]);
	return Response.json({ results });
};

export function setup(settings: Record<string, unknown> = {}, answer?: Answer) {
	forgetSettings();
	return createTestContext({
		dir,
		settings: { domain: "example.com", ...settings },
		...(answer ? { fetch: async (_url: string, init?: RequestInit) => answer(JSON.parse(String(init?.body ?? "{}"))) } : {}),
	});
}

export const page = (path: string, extra: Record<string, unknown> = {}) => ({ page: { url: `https://example.com${path}`, path, locale: null, kind: "content", pageType: "article", title: null, description: null, canonical: null, image: null, ...extra } });

export const fragmentsFor = (t: TestContext, path = "/", extra: Record<string, unknown> = {}) => runHook(t, plugin, "page:fragments", page(path, extra));

export const api = (t: TestContext, route: string, body: unknown = {}) => callRoute(t, plugin, route, body, { user: ADMIN });
export const admin = (t: TestContext, interaction: Record<string, unknown>) => callRoute(t, plugin, "admin", interaction, { user: ADMIN });
export const load = (t: TestContext, p: string) => admin(t, { type: "page_load", page: p });
export const act = (t: TestContext, action_id: string, value?: unknown) => admin(t, { type: "block_action", action_id, value });

export const overruns = (t: TestContext) => t.kv.keys("kit:over:");

export function blocksOf(view: unknown, type: string): Array<Record<string, any>> {
	const out: Array<Record<string, any>> = [];
	const walk = (v: unknown) => {
		if (Array.isArray(v)) v.forEach(walk);
		else if (v && typeof v === "object") {
			if ((v as { type?: string }).type === type) out.push(v as Record<string, any>);
			Object.values(v).forEach(walk);
		}
	};
	walk(view);
	return out;
}

export const text = (view: unknown) => JSON.stringify(view);
