import { afterEach, describe, expect, it } from "vitest";

import { createPluginRuntimeTestHost, type PluginRuntimeTestHost } from "@emdash-cms/plugin-test";

import { addDays, today } from "../src/model";

let host: PluginRuntimeTestHost | undefined;

afterEach(async () => {
	if (host) {
		// The call budget: no route or hook may need more host calls than a sandbox allows.
		const over = (await host.inspect.kv.list()).filter((e) => e.id.startsWith("kit:over:"));
		await host.dispose();
		host = undefined;
		expect(over.map((o) => o.id)).toEqual([]);
	}
});

const CRM_KEY = "crm-service-key-0123456789abcdef";
const STAFF = { id: "user_staff", email: "staff@example.com", name: "Sam Staff", role: 40, createdAt: "2026-01-01" };
const SERVICE = "https://example.com/_emdash/api/plugins/crm/service";
const ORG = { id: "org_1", name: "Hook Norton Brewery", status: "prospect", email: null, phone: null, website: null, address: null, entries: [], notifyEmails: [], plans: {} };

async function setup(extra: Record<string, unknown> = {}) {
	host = await createPluginRuntimeTestHost({ site: { name: "Example", url: "https://example.com" } });
	for (const [k, v] of Object.entries({ crmKey: CRM_KEY, plans: "bronze,silver,gold", ...extra })) await host.fixtures.plugin.setting(k, v);
	await host.actions.plugin.activate();
	return host;
}

/** Queue the CRM's answer to one service call, wrapped as EmDash wraps route answers. */
const crm = (h: PluginRuntimeTestHost, route: string, result: Record<string, unknown> = {}) => h.http.respond(`${SERVICE}/${route}`, new Response(JSON.stringify({ data: { ok: true, ...result } }), { headers: { "content-type": "application/json" } }));
const staff = (h: PluginRuntimeTestHost, route: string, body: unknown = {}) => h.transport.invokeRoute(route, body, { method: "POST", user: STAFF }) as Promise<Record<string, any>>;
const sentTo = (h: PluginRuntimeTestHost, route: string) => h.http.requests().filter((r) => r.url === `${SERVICE}/${route}`);
const bodyOf = (r: { body: Uint8Array }) => JSON.parse(new TextDecoder().decode(r.body));

describe("terms through the sandbox", () => {
	it("records and pays a term through the CRM's service routes, with the key, and sends the plans", async () => {
		const h = await setup();
		await crm(h, "organisation", { organisation: ORG });
		await crm(h, "record");
		const { id } = await staff(h, "terms/record", { memberId: "org_1", plan: "gold", amount: 100 });
		expect(id).toMatch(/^mem_/);
		await crm(h, "organisation/update", { status: "active" });
		await crm(h, "activity");
		await crm(h, "record");
		expect(await staff(h, "terms/pay", { id })).toEqual({ ok: true });
		const [lookup] = sentTo(h, "organisation");
		expect(lookup!.headers["x-crm-service-key"]).toBe(CRM_KEY);
		expect(bodyOf(lookup!)).toEqual({ id: "org_1" });
		expect(bodyOf(sentTo(h, "organisation/update")[0]!)).toMatchObject({ id: "org_1", plans: { "": "gold" }, renewals: { "": expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) }, status: "active", statusFrom: ["prospect", "lapsed"] });
		expect(sentTo(h, "record").map((r) => bodyOf(r).event)).toEqual(["memberships.term.created", "memberships.term.activated"]);
		const terms = await h.inspect.storage.list<Record<string, unknown>>("memberships");
		expect(terms[0]!.data).toMatchObject({ memberName: "Hook Norton Brewery", status: "active", amountMinor: 10000 });
	});

	it("refuses a member the CRM doesn't have", async () => {
		const h = await setup();
		await crm(h, "organisation", { organisation: null });
		expect(await staff(h, "terms/record", { memberId: "org_x", plan: "gold" })).toEqual({ ok: false, error: "NOT_FOUND" });
	});

	it("sends a renewal reminder to the billing role, and lists the unpaid terms", async () => {
		const h = await setup({ reminderDays: "30" });
		await h.fixtures.plugin.storage("memberships", "mem_a", { memberType: "organisation", memberId: "org_1", memberName: "Hook Norton Brewery", scope: "", plan: "gold", status: "active", startsOn: addDays(today(), -345), renewsOn: addDays(today(), 20), amountMinor: 0, currency: "GBP", invoiceRef: null, paidOn: today(), nextReminderOn: today(), remindersSent: [], createdAt: new Date().toISOString() });
		await h.fixtures.plugin.storage("memberships", "mem_b", { memberType: "organisation", memberId: "org_1", memberName: "Hook Norton Brewery", scope: "", plan: "gold", status: "pending", startsOn: addDays(today(), 20), renewsOn: addDays(today(), 385), amountMinor: 0, currency: "GBP", invoiceRef: null, paidOn: null, nextReminderOn: "9999-12-31", remindersSent: [], createdAt: new Date().toISOString() });
		await crm(h, "config", { billingRole: "billing" });
		await crm(h, "organisation", { organisation: ORG, people: [{ personId: "per_1", name: "Accounts", email: "accounts@hooky.example", role: "billing", perms: [], jobTitle: null, primary: false }] });
		await crm(h, "activity");
		await h.transport.invokeHook("cron", { name: "hourly", scheduledAt: new Date().toISOString() });
		const mail = JSON.stringify(await h.inspect.email());
		expect(mail).toContain("accounts@hooky.example");
		expect(mail).toContain("Hook Norton Brewery: membership renews in 20 days");
		expect(mail).toContain("Hello Accounts,");
		expect(mail).toContain("<!--email:content-->");
		await crm(h, "organisation", { organisation: ORG });
		const waiting = await staff(h, "fleet/waiting");
		expect(waiting.groups[0]).toMatchObject({ kind: "unpaid", count: 1, items: [{ id: "mem_b", title: "Hook Norton Brewery" }] });
	});

	it("draws valid Block Kit pages and a widget", async () => {
		const h = await setup();
		expect(JSON.stringify(await h.admin.loadPage("/renewals", { user: STAFF }))).toContain("Renewals");
		expect(JSON.stringify(await h.admin.loadPage("/import", { user: STAFF }))).toContain("org_id");
		expect(JSON.stringify(await h.admin.loadWidget("overview", { user: STAFF }))).toContain("Awaiting payment");
		expect(JSON.stringify(await h.admin.loadPage("/emails", { user: STAFF }))).toContain("Renewal reminder");
		await crm(h, "organisations", { organisations: [{ id: "org_1", name: "Hook Norton Brewery", status: "active" }], cursor: null });
		expect(JSON.stringify(await h.admin.submit("/renewals", "find_org", { q: "hook" }, { user: STAFF }))).toContain("Hook Norton Brewery");
	});
});
