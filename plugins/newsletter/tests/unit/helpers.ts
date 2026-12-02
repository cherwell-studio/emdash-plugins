import { ADMIN, EDITOR, type TestContext, type TestContextOptions, callRoute, createTestContext, runHook } from "@cherwell/emdash-kit/testing";
import { afterEach, expect, vi } from "vitest";

import plugin from "../../src/plugin";

export { ADMIN, EDITOR, plugin };
export type T = TestContext;

const dir = new URL("../..", import.meta.url).pathname;
const made: T[] = [];

// The call budget, as in the sandbox tests: no route, hook or cron run may go over.
afterEach(() => {
	vi.useRealTimers();
	const over = made.flatMap((t) => t.kv.keys("kit:over:"));
	made.length = 0;
	expect(over).toEqual([]);
});

export const BASE = { senderName: "Example Tourism", postalAddress: "1 High St, Exampletown EX1 1AA", topics: "events,walks", bounceSecret: "bounce-secret-123" };

export async function setup(settings: Record<string, unknown> = {}, opts: Partial<TestContextOptions> = {}) {
	const t = createTestContext({ dir, settings: { ...BASE, ...settings }, ...opts });
	made.push(t);
	await runHook(t, plugin, "plugin:activate");
	t.calls.reset();
	return t;
}

export const meta = (ip = "203.0.113.9") => ({ ip, userAgent: "Mozilla/5.0", referer: null, geo: null });
export const pub = (t: T, route: string, input: unknown, ip?: string) => callRoute(t, plugin, route, input, { requestMeta: meta(ip) });
export const get = (t: T, route: string, input: unknown) => callRoute(t, plugin, route, input, { method: "GET" });
export const api = (t: T, route: string, input: unknown = {}, user: unknown = ADMIN) => callRoute(t, plugin, route, input, { user: user as typeof ADMIN });
export const minute = (t: T) => runHook(t, plugin, "cron", { name: "minute", scheduledAt: new Date().toISOString() });
export const daily = (t: T) => runHook(t, plugin, "cron", { name: "daily", scheduledAt: new Date().toISOString() });
export const mails = (t: T, to?: string) => t.sent.filter((m) => !to || m.to === to);

export const admin = (t: T, i: unknown, user: unknown = ADMIN) => callRoute(t, plugin, "admin", i, { user: user as typeof ADMIN });
export const load = (t: T, page: string, user: unknown = ADMIN) => admin(t, { type: "page_load", page }, user);
export const submit = (t: T, action_id: string, values: Record<string, unknown>, user: unknown = ADMIN) => admin(t, { type: "form_submit", action_id, values }, user);
export const click = (t: T, action_id: string, value?: unknown, user: unknown = ADMIN) => admin(t, { type: "block_action", action_id, value }, user);
export const text = (v: unknown) => JSON.stringify(v);

/** The id and token from the latest confirmation email to `email`. */
export function confirmLink(t: T, email: string) {
	const mail = mails(t, email).at(-1);
	const m = String(mail?.text).match(/\?s=([^&\s]+)&t=([^\s]+)/);
	if (!m) throw new Error(`No confirmation link for ${email}`);
	return { s: decodeURIComponent(m[1]!), t: decodeURIComponent(m[2]!) };
}

let ipn = 1;
/** Sign up and confirm, as a person would. Returns the manage link's s and k. */
export async function confirmed(t: T, email: string, topics?: string[]) {
	expect(await pub(t, "subscribe", { email, topics, source: "/whats-on" }, `198.51.100.${ipn++ % 250}`)).toMatchObject({ ok: true });
	const res = await pub(t, "confirm", confirmLink(t, email));
	expect(res.ok).toBe(true);
	const u = new URL(res.manage);
	return { s: u.searchParams.get("s")!, k: u.searchParams.get("k")!, manage: res.manage as string };
}

export async function campaign(t: T, input: Record<string, unknown> = {}) {
	const res = await api(t, "campaigns/draft", { subject: "Hello", body: "Hi there", ...input });
	expect(res.ok).toBe(true);
	return res.id as string;
}

export async function sendAll(t: T, runs = 10) {
	for (let i = 0; i < runs; i++) await minute(t);
}

/** Fix the clock (Date only, so promises still run). */
export function at(iso: string) {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date(iso));
}
