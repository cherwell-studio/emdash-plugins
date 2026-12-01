import { validateBlockResponse } from "@cherwell/emdash-kit";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BUDGET, click, measured, orgWithOwner, page, setup, staff, submit, terms, text } from "./helpers";

afterEach(() => vi.useRealTimers());

const valid = (v: any) => {
	expect(validateBlockResponse(v, {}).errors).toEqual([]);
	return v;
};

describe("the Renewals page", () => {
	it("shows terms awaiting payment, renewing soon and lapsed, with counts, within the call budget", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-06-10T09:00:00Z"));
		const t = await setup({ graceDays: 0, scopes: "north" });
		const a = orgWithOwner(t, "Alpha");
		const b = orgWithOwner(t, "Bravo", "b@b.example");
		await staff(t, "terms/record", { memberId: a, plan: "gold", scope: "north", startsOn: "2025-06-20", paid: true, amount: 100 });
		await staff(t, "terms/record", { memberId: b, plan: "silver", scope: "north", startsOn: "2025-06-01", paid: true });
		await staff(t, "terms/record", { memberId: a, plan: "gold", scope: "north", startsOn: "2026-06-20", amount: 120, invoiceRef: "INV-9" });
		await t.ctx.kv.set("state:renewals", { at: "2026-06-10T08:00:00Z", reminded: 0, lapsed: 0, crmError: "SERVICE_KEY" });
		const { result, calls } = await measured(t, () => page(t, "/renewals"));
		expect(calls).toBeLessThanOrEqual(BUDGET);
		valid(result);
		const shown = text(result);
		expect(shown).toContain("Alpha: gold (north), 2026-06-20 – 2027-06-20 (Awaiting payment)");
		expect(shown).toContain("INV-9");
		expect(shown).toContain("£120.00");
		expect(shown).toContain("the CRM answered SERVICE_KEY");
		expect(shown).toContain("60, 30, 7, 0 days");
		expect(shown).not.toContain("Add the CRM service key");
		await click(t, "run_renewals");
		expect(text(await page(t, "/renewals"))).toContain("Bravo");
		expect(terms(t).find((m) => m.memberId === b)!.status).toBe("lapsed");
	});

	it("warns when there's no CRM key, and shows empty lists", async () => {
		const t = await setup({ crmKey: "" });
		const v = valid(await page(t, "/"));
		expect(text(v)).toContain("Add the CRM service key");
		expect(text(v)).toContain("No terms awaiting payment.");
		expect(text(v)).not.toContain("cancel_term");
		expect(text(valid(await click(t, "pending_page", "x")))).toContain("Renewals");
	});

	it("finds an organisation by name in the CRM and records a paid term for it", async () => {
		const t = await setup();
		const orgId = orgWithOwner(t, "Hook Norton Brewery");
		orgWithOwner(t, "Banbury Cakes", "c@c.example");
		const found = valid(await submit(t, "find_org", { q: "hook" }));
		expect(text(found)).toContain("Hook Norton Brewery");
		expect(text(found)).not.toContain("Banbury Cakes");
		expect(t.crm.calls).toContain("organisations");
		const none = valid(await submit(t, "find_org", { q: "zzz" }));
		expect(text(none)).toContain("No organisation in the CRM starts with “zzz”.");
		const { result, calls } = await measured(t, () => submit(t, "record", { orgId, plan: "gold", startsOn: "2026-01-01", amount: 50, invoiceRef: "A1", paid: true }));
		expect(calls).toBeLessThanOrEqual(BUDGET);
		expect(valid(result).toast).toMatchObject({ type: "success", message: "Membership recorded" });
		expect(terms(t)[0]).toMatchObject({ status: "active", amountMinor: 5000, invoiceRef: "A1" });
		expect((await submit(t, "record", { orgId, plan: "" })).toast).toMatchObject({ type: "error", message: "Check the fields and try again." });
		expect((await submit(t, "record", { orgId: "org_none", plan: "gold" })).toast).toMatchObject({ type: "error", message: "That record no longer exists." });
	});

	it("marks a term paid and ends one from the page", async () => {
		const t = await setup();
		const orgId = orgWithOwner(t);
		const { id } = await staff(t, "terms/record", { memberId: orgId, plan: "gold" });
		const shown = valid(await page(t, "/renewals"));
		expect(text(shown)).toContain(`"value":"${id}"`);
		expect((await submit(t, "pay", { termId: id, paidOn: "2026-02-01" })).toast).toMatchObject({ type: "success" });
		expect(terms(t)[0]).toMatchObject({ status: "active", paidOn: "2026-02-01" });
		expect((await submit(t, "pay", { termId: id })).toast).toMatchObject({ type: "error", message: "Only a term awaiting payment can be marked paid." });
		expect((await submit(t, "cancel_term", { termId: id })).toast).toMatchObject({ type: "success", message: "Term ended" });
		expect(terms(t)[0]!.status).toBe("cancelled");
		expect(valid(await submit(t, "something_else"))).toBeTruthy();
	});

	it("turns an unexpected failure into an error toast", async () => {
		const t = await setup();
		t.ctx.storage.memberships.put = async () => {
			throw new Error("disk full");
		};
		const res = await submit(t, "record", { orgId: orgWithOwner(t), plan: "gold" });
		expect(res.toast).toMatchObject({ type: "error", message: "Something went wrong. Try again." });
		expect(t.logs.some((l) => l.message === "Memberships admin action failed")).toBe(true);
		// Even a page that can't draw comes back as a page with a toast.
		t.ctx.storage.memberships.query = async () => {
			throw new Error("gone");
		};
		expect((await page(t, "/renewals")).toast).toMatchObject({ type: "error" });
	});

	it("draws the dashboard widget", async () => {
		const t = await setup();
		await staff(t, "terms/record", { memberId: orgWithOwner(t), plan: "gold", paid: true });
		const v = valid(await page(t, "widget:overview"));
		expect(v.blocks[0].items.map((i: any) => [i.label, i.value])).toEqual([
			["Active", "1"],
			["Renewing in 30 days", "0"],
			["Awaiting payment", "0"],
			["Lapsed", "0"],
		]);
	});
});
