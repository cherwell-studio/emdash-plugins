import { afterEach, describe, expect, it, vi } from "vitest";

import { enqueue, progress, work } from "../../src/importer";
import { settings } from "../../src/model";
import { BUDGET, admin, measured, orgWithOwner, page, runCron, setup, staff, submit, terms, text } from "./helpers";

afterEach(() => vi.useRealTimers());

const at = (iso: string) => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date(iso));
};

const term = (memberId: string, extra: Record<string, unknown> = {}) => ({ memberType: "organisation", memberId, memberName: "", scope: "", plan: "gold", status: "pending", startsOn: "2026-01-01", renewsOn: "2027-01-01", amountMinor: 0, currency: "GBP", invoiceRef: null, paidOn: null, nextReminderOn: "9999-12-31", remindersSent: [], createdAt: "", ...extra });

describe("admin edge cases", () => {
	it("names a term without a stored member name by the member's id", async () => {
		const t = await setup();
		await t.storage.memberships!.put("mem_1", term("org_legacy"));
		expect(text(await page(t, "/"))).toContain('"member":"org_legacy"');
	});

	it("offers the scopes in settings when recording a term, and copes with no plans", async () => {
		const t = await setup({ plans: ",", scopes: "north,south" });
		orgWithOwner(t, "Alpha");
		const s = text(await submit(t, "find_org", { q: "alp" }));
		expect(s).toContain('"action_id":"scope"');
		expect(s).toContain('"action_id":"plan","label":"Plan","options":[],"initial_value":""');
	});

	it("treats a form submitted without values as empty", async () => {
		const t = await setup();
		orgWithOwner(t, "Alpha");
		expect(text(await admin(t, { type: "form_submit", action_id: "find_org" }))).toContain('"label":"Alpha"');
	});

	it("goes back to the import screen when queueing an import fails", async () => {
		const t = await setup();
		const set = t.ctx.kv.set.bind(t.ctx.kv);
		t.ctx.kv.set = (async (key: string, value: unknown) => {
			if (key === "import:queue") throw new Error("kv down");
			return set(key, value);
		}) as typeof set;
		const res = await submit(t, "import", { csv: "org_id,plan\norg_1,gold" });
		expect(res.toast).toMatchObject({ type: "error" });
		expect(text(res)).toContain('"action_id":"import"');
		expect(t.logs.find((l) => l.level === "error")).toMatchObject({ data: { action: "import" } });
	});
});

describe("import edge cases", () => {
	it("appends to a running queue, and refuses rows without an organisation or a plan column", async () => {
		const t = await setup();
		const orgId = orgWithOwner(t);
		await enqueue(t.ctx, "plan\ngold", "u1");
		await enqueue(t.ctx, `org_id\n${orgId}`, "u2");
		expect(await progress(t.ctx)).toMatchObject({ total: 2, actor: "u1" });
		await work(t.ctx, await settings(t.ctx));
		expect((await progress(t.ctx))!.errors).toEqual(["Row 2: ORG_REQUIRED", "Row 3: PLAN_UNKNOWN"]);
	});

	it("keeps the first 30 errors", async () => {
		const t = await setup({ callBudget: 500 });
		await enqueue(t.ctx, ["org_id,plan", ...Array.from({ length: 31 }, () => "org_1,platinum")].join("\n"), "u");
		await runCron(t, "minute");
		const q = (await progress(t.ctx))!;
		expect(q.skipped).toBe(31);
		expect(q.errors).toHaveLength(30);
	});
});

describe("terms edge cases", () => {
	it("closes a lapsed term in the same scope when a new one is paid, and leaves cancelled ones alone", async () => {
		const t = await setup();
		const orgId = orgWithOwner(t);
		await t.storage.memberships!.put("mem_lapsed", term(orgId, { memberName: "Hooky", status: "lapsed" }));
		await t.storage.memberships!.put("mem_cancelled", term(orgId, { memberName: "Hooky", status: "cancelled" }));
		const { id } = await staff(t, "terms/record", { memberId: orgId, plan: "silver", paid: true });
		const byId = Object.fromEntries(terms(t).map((m) => [m.id, m.status]));
		expect(byId).toEqual({ mem_lapsed: "cancelled", mem_cancelled: "cancelled", [id]: "active" });
		expect(t.crm.orgs.get(orgId)!.plans).toEqual({ "": "silver" });
	});

	it("lapses as many terms as the call budget allows, and the rest on the next run", async () => {
		at("2026-06-10T09:00:00Z");
		const t = await setup({ graceDays: 0 });
		for (let i = 0; i < 5; i++) await staff(t, "terms/record", { memberId: orgWithOwner(t, `Org ${i}`, `o${i}@x.example`), plan: "gold", startsOn: "2025-01-01", paid: true });
		const { calls } = await measured(t, () => runCron(t, "hourly"));
		expect(calls).toBeLessThanOrEqual(BUDGET);
		expect(terms(t).filter((m) => m.status === "lapsed")).toHaveLength(4);
		await runCron(t, "hourly");
		expect(terms(t).filter((m) => m.status === "lapsed")).toHaveLength(5);
	});

	it("sends queued plans as far as the call budget allows, leaving room for the rest of the run", async () => {
		const t = await setup();
		const queue = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [orgWithOwner(t, `Org ${i}`, `o${i}@x.example`), {}]));
		await t.kv.set("state:resync", queue);
		const { calls } = await measured(t, () => runCron(t, "hourly"));
		expect(calls).toBeLessThanOrEqual(BUDGET);
		const left = Object.keys((await t.kv.get<Record<string, unknown>>("state:resync"))!).length;
		expect(left).toBeGreaterThan(0);
		expect(left).toBeLessThan(20);
		for (let i = 0; i < 3; i++) await runCron(t, "hourly");
		expect(await t.kv.get("state:resync")).toEqual({});
	});

	it("stops reminders when the CRM answers a lookup with NOT_FOUND", async () => {
		at("2026-01-01T09:00:00Z");
		const t = await setup();
		await staff(t, "terms/record", { memberId: orgWithOwner(t), plan: "gold", startsOn: "2025-01-10", paid: true });
		t.crm.failNext.set("config", "NOT_FOUND");
		await runCron(t, "hourly");
		expect(await t.kv.get("state:renewals")).toMatchObject({ reminded: 0, crmError: "INTERNAL" });
	});
});
