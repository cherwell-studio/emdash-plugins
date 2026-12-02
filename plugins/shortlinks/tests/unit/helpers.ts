import { ADMIN, type TestContext, callRoute, createTestContext, runHook } from "@cherwell/emdash-kit/testing";

import plugin from "../../src/plugin";

export { plugin };
export const KEY = "test-server-key-0123456789abcdef";
export const dir = new URL("../..", import.meta.url).pathname;
export const human = { userAgent: "Mozilla/5.0 (Macintosh) Safari/605", ip: "203.0.113.9", referer: "https://news.example.org/story", country: "GB", human: true };

export async function setup(settings: Record<string, unknown> = {}, extra: Parameters<typeof createTestContext>[0] = {}) {
	const t = createTestContext({ dir, settings: { serverKey: KEY, ...settings }, ...extra });
	await runHook(t, plugin, "plugin:activate");
	t.calls.reset();
	return t;
}

export const api = (t: TestContext, route: string, body: unknown = {}) => callRoute(t, plugin, route, body, { user: ADMIN });

export const visit = (t: TestContext, code: string, extra: Record<string, unknown> = {}, key = KEY) =>
	callRoute(t, plugin, "resolve", { code, method: "GET", query: "", visitor: human, ...extra }, { headers: { "x-server-key": key } });

export const admin = (t: TestContext, interaction: Record<string, unknown>) => callRoute(t, plugin, "admin", interaction, { user: ADMIN });
export const load = (t: TestContext, page: string) => admin(t, { type: "page_load", page });
export const act = (t: TestContext, action_id: string, value?: unknown) => admin(t, { type: "block_action", action_id, value });
export const submit = (t: TestContext, action_id: string, values: Record<string, unknown> = {}) => admin(t, { type: "form_submit", action_id, values });

export const cron = (t: TestContext, name: string) => runHook(t, plugin, "cron", { name, scheduledAt: new Date().toISOString() });

/** No invocation went over the call budget. */
export const overruns = (t: TestContext) => t.kv.keys("kit:over:");

/** Every block of a given type, searched through nested blocks. */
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
