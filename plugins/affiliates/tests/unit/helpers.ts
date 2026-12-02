import { ADMIN, EDITOR, type TestContext, callRoute, createTestContext, runHook } from "@cherwell/emdash-kit/testing";
import { expect } from "vitest";

import plugin from "../../src/plugin";

export { ADMIN, EDITOR, plugin };
export const KEY = "test-server-key-0123456789abcdef";
export const POSTBACK = "pb-secret-0123456789";
export const dir = new URL("../..", import.meta.url).pathname;

export type Fetch = (url: string, init?: RequestInit) => Promise<Response> | Response;

export async function setup(settings: Record<string, unknown> = {}, opts: { fetch?: Fetch; content?: Record<string, Array<Record<string, unknown> & { id: string }>>; publicUrls?: Record<string, string>; schema?: boolean; email?: boolean; site?: { name?: string; url?: string } } = {}) {
	const t = createTestContext({ dir, settings: { serverKey: KEY, postbackSecret: POSTBACK, webhookSecret: "whsec_test", ...settings }, ...opts });
	await runHook(t, plugin, "plugin:activate");
	t.calls.reset();
	return t;
}

/** No invocation may leave a call-budget overrun behind. */
export function noOverrun(t: TestContext) {
	expect(t.kv.keys("kit:over:")).toEqual([]);
}

export const api = (t: TestContext, route: string, body: unknown = {}, user: { id: string; role?: number } = ADMIN) => callRoute(t, plugin, route, body, { user });

export const click = (t: TestContext, body: Record<string, unknown>, key = KEY) =>
	callRoute(t, plugin, "click", { visitor: { human: true, page: "/stay/feathers", country: "GB", device: "mobile" }, ...body }, { headers: { "x-server-key": key } });

export const postback = (t: TestContext, query: string, body: unknown = "", headers: Record<string, string> = {}) =>
	callRoute(t, plugin, "postback", body, { method: body ? "POST" : "GET", url: `https://example.com/_emdash/api/plugins/affiliates/postback?${query}`, headers });

export const cron = (t: TestContext, name: "minute" | "daily") => runHook(t, plugin, "cron", { name, scheduledAt: new Date().toISOString() });

export const admin = (t: TestContext, ui: unknown, user: { id: string; role?: number } = ADMIN) => callRoute(t, plugin, "admin", ui, { user });
export const page = (t: TestContext, path: string, user: { id: string; role?: number } = ADMIN) => admin(t, { type: "page_load", page: path }, user);
export const submit = (t: TestContext, action: string, values: Record<string, unknown>, user: { id: string; role?: number } = ADMIN) => admin(t, { type: "form_submit", action_id: action, values }, user);
export const action = (t: TestContext, actionId: string, value?: unknown, user: { id: string; role?: number } = ADMIN) => admin(t, { type: "block_action", action_id: actionId, value }, user);

/** An Awin account and an active programme for sykescottages.co.uk. */
export async function awin(t: TestContext) {
	await submit(t, "account:awin", { publisher_id: "5678" });
	const res = await api(t, "programmes/save", { name: "Sykes Cottages", network: "awin", hosts: ["sykescottages.co.uk"], params: { advertiser_id: "3317" }, status: "active" });
	expect(res).toMatchObject({ ok: true });
	return res.id as string;
}

export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

/** Text of a Block Kit view, for asserting what a screen says. */
export const text = (view: unknown) => JSON.stringify(view);

export async function drain(t: TestContext, runs = 10) {
	for (let i = 0; i < runs && (await t.kv.get("import:queue")); i++) await cron(t, "minute");
}

export const clickRef = (url: string) => new URL(url).searchParams.get("clickref")!;
