import { describe, expect, it } from "vitest";

import { BUDGET, measured, orgWithOwner, runCron, setup, staff } from "./helpers";

describe("terms/list", () => {
	it("lists a member's terms or terms by status, newest renewal first, with paging", async () => {
		const t = await setup();
		const a = orgWithOwner(t, "Alpha");
		const b = orgWithOwner(t, "Bravo", "b@b.example");
		await staff(t, "terms/record", { memberId: a, plan: "gold", startsOn: "2025-01-01", paid: true });
		await staff(t, "terms/record", { memberId: a, plan: "gold", startsOn: "2026-01-01" });
		await staff(t, "terms/record", { memberId: b, plan: "silver", startsOn: "2025-06-01" });
		const mine = await staff(t, "terms/list", { memberId: a });
		expect(mine.terms.map((m: any) => m.startsOn)).toEqual(["2026-01-01", "2025-01-01"]);
		const pending = await staff(t, "terms/list", { status: "pending", limit: 1 });
		expect(pending.terms.map((m: any) => m.memberName)).toEqual(["Alpha"]);
		expect(pending.cursor).toBeTruthy();
		const next = await staff(t, "terms/list", { status: "pending", limit: 1, cursor: pending.cursor });
		expect(next).toMatchObject({ terms: [{ memberName: "Bravo" }], cursor: null });
		expect((await staff(t, "terms/list")).terms).toHaveLength(3);
		expect(await staff(t, "terms/list", { status: "odd" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
	});

	it("records with the system as actor when no user is given", async () => {
		const t = await setup();
		await staff(t, "terms/record", { memberId: orgWithOwner(t), plan: "gold" }, null);
		expect(t.crm.records[0]!.actor).toBe("system");
	});

	it("answers INTERNAL for an unexpected failure and logs it", async () => {
		const t = await setup();
		t.ctx.storage.memberships.query = async () => {
			throw new Error("boom");
		};
		expect(await staff(t, "terms/list")).toEqual({ ok: false, error: "INTERNAL" });
		expect(t.logs.some((l) => l.level === "error")).toBe(true);
	});
});

describe("fleet/waiting", () => {
	it("gives the five oldest unpaid terms, with names from the CRM, and the full count", async () => {
		const t = await setup({ scopes: "north" });
		for (let i = 0; i < 7; i++) {
			const orgId = orgWithOwner(t, `Org ${i}`, `o${i}@x.example`);
			await staff(t, "terms/record", { memberId: orgId, plan: "gold", scope: "north", startsOn: `2026-0${i + 1}-01` });
		}
		const personId = [...t.crm.people.keys()][0]!;
		await staff(t, "terms/record", { memberType: "person", memberId: personId, plan: "bronze", scope: "north", startsOn: "2025-01-01" });
		t.crm.orgs.get("org_1")!.name = "Renamed";
		t.crm.failNext.set("organisation", "UNAVAILABLE");
		const { result, calls } = await measured(t, () => staff(t, "fleet/waiting", {}));
		expect(calls).toBeLessThanOrEqual(BUDGET);
		expect(result.ok).toBe(true);
		const [group] = result.groups;
		expect(group).toMatchObject({ kind: "unpaid", label: "Memberships not yet paid", help: "Invoiced terms waiting for payment. Mark each paid when the money arrives.", page: "/renewals", count: 8 });
		expect(group.items).toHaveLength(5);
		expect(group.items[0]).toMatchObject({ title: "O0", detail: "bronze (north) · renews 2026-01-01" });
		// One CRM lookup failed: the name kept on the term stands in.
		expect(group.items.map((i: any) => i.title).slice(1)).toEqual(["Org 0", "Org 1", "Org 2", "Org 3"]);
		expect(group.items[1].at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
		const again = await staff(t, "fleet/waiting", {});
		expect(again.groups[0].items[1].title).toBe("Renamed");
	});

	it("falls back to the member id when nothing else is known", async () => {
		const t = await setup();
		await t.storage.memberships!.put("mem_x", { memberType: "organisation", memberId: "org_x", memberName: "", scope: "", plan: "gold", status: "pending", startsOn: "2026-01-01", renewsOn: "2027-01-01", amountMinor: 0, currency: "GBP", invoiceRef: null, paidOn: null, nextReminderOn: "9999-12-31", remindersSent: [], createdAt: "2026-01-01T00:00:00Z" });
		expect((await staff(t, "fleet/waiting")).groups[0].items[0]).toMatchObject({ id: "mem_x", title: "org_x", detail: "gold · renews 2027-01-01" });
	});
});

describe("cron", () => {
	it("schedules its runs on activation, and the daily run does nothing heavy", async () => {
		const t = await setup();
		expect([...t.cron.keys()].sort()).toEqual(["daily", "hourly", "minute"]);
		const { calls } = await measured(t, () => runCron(t, "daily"));
		expect(calls).toBeLessThanOrEqual(3);
	});
});
