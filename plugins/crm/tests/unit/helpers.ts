import { ADMIN, EDITOR, type TestContext, type TestContextOptions, callRoute, createTestContext, runHook } from "@cherwell/emdash-testing";
import { afterEach, expect } from "vitest";

import plugin from "../../src/plugin";

export { ADMIN, EDITOR, plugin };
export const dir = new URL("../..", import.meta.url).pathname;
export const PASS_KEY = "pass-key-0123456789abcdef";
export const SERVER_KEY = "server-key-0123456789abcdef";
export const BUDGET = 28;

const open: TestContext[] = [];

/** Every test fails if any invocation went over the call budget, as in the sandbox tests. */
afterEach(() => {
	const over = open.flatMap((t) => t.kv.keys("kit:over:"));
	open.length = 0;
	expect(over).toEqual([]);
});

export const listing = (id: string, data: Record<string, unknown> = {}, status = "published") => ({ id, slug: id, status, data: { title: `Listing ${id}`, ...data } });

export async function setup(settings: Record<string, unknown> = {}, opts: Omit<TestContextOptions, "dir" | "settings"> = {}) {
	const t = createTestContext({ dir, settings: { passKey: PASS_KEY, serverKey: SERVER_KEY, plans: "bronze,silver,gold", claimCollections: "listing", ...settings }, ...opts });
	open.push(t);
	await runHook(t, plugin, "plugin:activate");
	t.calls.reset();
	return t;
}

export const member = (email: string, id = `u_${email}`) => ({ id, email, name: email.split("@")[0]!, role: 10 });

/** A staff route as an editor, unless another user is given. */
export const staff = (t: TestContext, route: string, input: unknown = {}, user: { id: string; email?: string; name?: string; role?: number } = EDITOR) => callRoute(t, plugin, route, input, { user });
export const asMember = (t: TestContext, route: string, email: string, input: unknown = {}) => callRoute(t, plugin, route, input, { user: member(email) });
export const pub = (t: TestContext, route: string, input: unknown = {}, o: { headers?: Record<string, string>; ip?: string } = {}) =>
	callRoute(t, plugin, route, input, { headers: o.headers ?? {}, requestMeta: { ip: o.ip ?? "203.0.113.9", userAgent: "Mozilla/5.0", referer: null, geo: null } });
export const keyed = (t: TestContext, route: string, input: unknown, key = SERVER_KEY) => pub(t, route, input, { headers: { "x-server-key": key } });

/** The Block Kit admin route. */
export const admin = (t: TestContext, interaction: Record<string, unknown>, user: { id: string; name?: string; role?: number } = EDITOR) => callRoute(t, plugin, "admin", interaction, { user: user as never });
export const page = (t: TestContext, p: string, user?: { id: string; name?: string; role?: number }) => admin(t, { type: "page_load", page: p }, user);
export const submit = (t: TestContext, action_id: string, values: Record<string, unknown> = {}, user?: { id: string; name?: string; role?: number }) => admin(t, { type: "form_submit", action_id, values }, user);
export const click = (t: TestContext, action_id: string, value?: unknown, user?: { id: string; name?: string; role?: number }) => admin(t, { type: "block_action", action_id, value }, user);

/** An organisation with an owner (through the admin, as staff would). */
export async function orgWithOwner(t: TestContext, name = "Hook Norton Brewery", owner = "sam@hooky.example", extra: Record<string, unknown> = {}) {
	const made = await staff(t, "organisations/create", { name, website: "https://hooky.example", email: "hello@hooky.example", ...extra });
	expect(made.ok).toBe(true);
	await submit(t, `add_person:${made.id}`, { name: "Sam", email: owner, role: "owner", primary: true });
	return made.id as string;
}

/** All the text in a Block Kit view, for asserting what it shows. */
export const text = (v: unknown) => JSON.stringify(v);

/** Count host calls made by one call. */
export async function measured<T>(t: TestContext, fn: () => Promise<T>): Promise<{ result: T; calls: number }> {
	t.calls.reset();
	const result = await fn();
	return { result, calls: t.calls.count };
}

export const rows = <T = Record<string, any>>(t: TestContext, col: string) => t.storage[col]!.all() as Array<{ id: string; data: T }>;

export const runCron = (t: TestContext, name: "minute" | "hourly" | "daily") => runHook(t, plugin, "cron", { name });
