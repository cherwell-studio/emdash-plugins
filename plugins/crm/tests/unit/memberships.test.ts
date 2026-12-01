import type { TestContext } from "@cherwell/emdash-testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { nextReminder, runRenewals } from "../../src/memberships";
import { SETTINGS, addDays, addMonths, daysBetween, isDay, permsFor, rankOf, roles, settings, today } from "../../src/model";
import { BUDGET, measured, orgWithOwner, rows, runCron, setup, staff, submit } from "./helpers";

afterEach(() => vi.useRealTimers());

const at = (iso: string) => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date(iso));
};
const terms = (t: TestContext) => rows<any>(t, "memberships").map((m) => ({ id: m.id, ...m.data }));

describe("recording terms", () => {
	it("records a pending term for an organisation or a person, in pence, with the term length from settings", async () => {
		const t = await setup({ termMonths: 6, currency: "EUR" });
		const orgId = await orgWithOwner(t);
		const res = await staff(t, "memberships/record", { memberId: orgId, plan: "gold", startsOn: "2026-01-31", amount: 120.5, invoiceRef: "INV-1" });
		expect(res.ok).toBe(true);
		expect(terms(t)[0]).toMatchObject({ status: "pending", startsOn: "2026-01-31", renewsOn: "2026-07-31", amountMinor: 12050, currency: "EUR", invoiceRef: "INV-1", nextReminderOn: "9999-12-31" });
		const personId = rows<any>(t, "people")[0]!.id;
		expect((await staff(t, "memberships/record", { memberType: "person", memberId: personId, plan: "bronze" })).ok).toBe(true);
		expect(await staff(t, "memberships/record", { memberType: "person", memberId: "per_none", plan: "bronze" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await staff(t, "memberships/record", { memberId: orgId, plan: "platinum" })).toEqual({ ok: false, error: "PLAN_UNKNOWN" });
	});

	// Bug: an impossible start date (2026-13-01) reached date arithmetic and failed with INTERNAL;
	// 2026-02-30 was silently moved to March. Both are now refused as invalid input.
	it("refuses impossible dates", async () => {
		const t = await setup();
		const orgId = await orgWithOwner(t);
		expect(await staff(t, "memberships/record", { memberId: orgId, plan: "gold", startsOn: "2026-13-01" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(await staff(t, "memberships/record", { memberId: orgId, plan: "gold", startsOn: "2026-02-30" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		const { id } = await staff(t, "memberships/record", { memberId: orgId, plan: "gold" });
		expect(await staff(t, "memberships/pay", { id, paidOn: "2026-02-31" })).toEqual({ ok: false, error: "INVALID_INPUT" });
	});

	it("requires a known scope when scopes are set", async () => {
		const t = await setup({ scopes: "north,south" });
		const orgId = await orgWithOwner(t);
		expect(await staff(t, "memberships/record", { memberId: orgId, plan: "gold" })).toEqual({ ok: false, error: "SCOPE_REQUIRED" });
		expect(await staff(t, "memberships/record", { memberId: orgId, plan: "gold", scope: "kent" })).toEqual({ ok: false, error: "SCOPE_UNKNOWN" });
		expect((await staff(t, "memberships/record", { memberId: orgId, plan: "gold", scope: "north" })).ok).toBe(true);
		const t2 = await setup();
		expect(await staff(t2, "memberships/record", { memberId: await orgWithOwner(t2), plan: "gold", scope: "kent" })).toEqual({ ok: false, error: "SCOPE_UNKNOWN" });
	});

	it("keeps the active year while a renewal awaits payment, then swaps over and reactivates a lapsed organisation", async () => {
		const t = await setup();
		const orgId = await orgWithOwner(t);
		const first = await staff(t, "memberships/record", { memberId: orgId, plan: "silver", startsOn: "2025-06-01", paid: true });
		expect((await staff(t, "organisations/get", { id: orgId })).organisation.status).toBe("active");
		await staff(t, "organisations/update", { id: orgId, status: "lapsed" });
		const renewal = await staff(t, "memberships/record", { memberId: orgId, plan: "gold", startsOn: "2026-06-01" });
		expect(terms(t).map((m) => m.status).sort()).toEqual(["active", "pending"]);
		expect(await staff(t, "memberships/pay", { id: renewal.id, paidOn: "2026-05-20" })).toEqual({ ok: true });
		const after = Object.fromEntries(terms(t).map((m) => [m.id, m]));
		expect(after[first.id]!.status).toBe("cancelled");
		expect(after[renewal.id]).toMatchObject({ status: "active", paidOn: "2026-05-20" });
		expect((await staff(t, "organisations/get", { id: orgId })).organisation.status).toBe("active");
		expect(await staff(t, "memberships/pay", { id: renewal.id })).toEqual({ ok: false, error: "NOT_PENDING" });
		expect(await staff(t, "memberships/pay", { id: "mem_none" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await staff(t, "memberships/record", {})).toMatchObject({ error: "INVALID_INPUT" });
		expect(await staff(t, "memberships/pay", {})).toMatchObject({ error: "INVALID_INPUT" });
	});

	it("activates a person's term without touching organisations", async () => {
		const t = await setup();
		await orgWithOwner(t);
		const personId = rows<any>(t, "people")[0]!.id;
		await staff(t, "memberships/record", { memberType: "person", memberId: personId, plan: "bronze", paid: true });
		expect(terms(t)[0]!.status).toBe("active");
		expect(rows<any>(t, "activities").filter((a) => a.data.text.startsWith("Membership:"))).toEqual([]);
	});

	it("dates a term from today in the site's time zone", async () => {
		at("2026-03-31T23:30:00Z");
		const t = await setup({ timeZone: "Europe/Berlin" });
		const orgId = await orgWithOwner(t);
		await staff(t, "memberships/record", { memberId: orgId, plan: "gold", paid: true });
		expect(terms(t)[0]).toMatchObject({ startsOn: "2026-04-01", paidOn: "2026-04-01" });
	});
});

describe("renewals", () => {
	async function activeTerm(t: TestContext, startsOn: string, extra: Record<string, unknown> = {}) {
		const orgId = await orgWithOwner(t, "Hooky", "sam@hooky.example");
		await submit(t, `add_person:${orgId}`, { name: "Accounts", email: "accounts@hooky.example", role: "billing" });
		await staff(t, "memberships/record", { memberId: orgId, plan: "gold", startsOn, amount: 250, paid: true, ...extra });
		t.sent.length = 0;
		return orgId;
	}

	it("reminds the billing role once per threshold, with the note from settings, then lapses after grace", async () => {
		at("2026-01-01T09:00:00Z");
		const t = await setup({ reminderNote: "Pay by bank transfer to 12-34-56.", graceDays: 10, senderName: "Team", replyTo: "billing@example.com" });
		const orgId = await activeTerm(t, "2025-03-01");
		expect(terms(t)[0]!.nextReminderOn).toBe("2026-01-01");
		const { calls } = await measured(t, () => runCron(t, "hourly"));
		expect(calls).toBeLessThanOrEqual(BUDGET);
		expect(t.sent).toHaveLength(1);
		expect(t.sent[0]).toMatchObject({ to: "accounts@hooky.example", replyTo: "billing@example.com", subject: "Hooky: membership renews in 59 days" });
		expect(t.sent[0]!.text).toContain("Pay by bank transfer to 12-34-56.");
		expect(t.sent[0]!.text).toContain("£250.00 last term");
		await runCron(t, "hourly");
		expect(t.sent).toHaveLength(1);
		at("2026-02-27T09:00:00Z");
		await runCron(t, "hourly");
		expect(t.sent.map((m) => m.subject)).toEqual(["Hooky: membership renews in 59 days", "Hooky: membership renews in 2 days"]);
		at("2026-03-01T09:00:00Z");
		await runCron(t, "hourly");
		expect(t.sent.at(-1)!.subject).toBe("Hooky: membership renews today");
		expect(terms(t)[0]).toMatchObject({ remindersSent: [60, 30, 7, 0], nextReminderOn: "9999-12-31" });
		at("2026-03-11T09:00:00Z");
		await runCron(t, "hourly");
		expect(terms(t)[0]!.status).toBe("active");
		at("2026-03-12T09:00:00Z");
		await runCron(t, "hourly");
		expect(terms(t)[0]!.status).toBe("lapsed");
		expect((await staff(t, "organisations/get", { id: orgId })).organisation.status).toBe("lapsed");
		expect(await t.kv.get("state:renewals")).toMatchObject({ lapsed: 1 });
	});

	it("falls back to the primary contact, and to a person's own address for individual members", async () => {
		at("2026-01-01T09:00:00Z");
		const t = await setup({ reminderDays: "7" });
		const orgId = await orgWithOwner(t, "Solo", "solo@x.example");
		await staff(t, "memberships/record", { memberId: orgId, plan: "gold", startsOn: "2025-01-05", paid: true });
		const personId = rows<any>(t, "people")[0]!.id;
		await staff(t, "memberships/record", { memberType: "person", memberId: personId, plan: "bronze", startsOn: "2025-01-06", paid: true, scope: "" });
		t.sent.length = 0;
		await runRenewals(t.ctx, await settings(t.ctx));
		expect(t.sent.map((m) => [m.to, m.subject]).sort()).toEqual([
			["solo@x.example", "Sam: membership renews in 5 days"],
			["solo@x.example", "Solo: membership renews in 4 days"],
		]);
		expect(t.sent[0]!.text).not.toContain("last term");
	});

	// Bug: a term paid after its renewal date was reminded with "renews today". It now says it's overdue.
	it("calls a late reminder overdue, and sends one reminder rather than one per missed threshold", async () => {
		at("2026-06-10T09:00:00Z");
		const t = await setup({ graceDays: 60 });
		await activeTerm(t, "2025-06-01");
		await runCron(t, "hourly");
		expect(t.sent).toHaveLength(1);
		expect(t.sent[0]!.subject).toBe("Hooky: membership renewal is overdue");
		expect(t.sent[0]!.text).toContain("was due to renew on 2026-06-01");
		expect(terms(t)[0]!.nextReminderOn).toBe("9999-12-31");
	});

	it("keeps an organisation active while another scope is still active, and records lapses for people", async () => {
		at("2026-06-10T09:00:00Z");
		const t = await setup({ scopes: "a,b", graceDays: 0 });
		const orgId = await orgWithOwner(t);
		await staff(t, "memberships/record", { memberId: orgId, plan: "gold", scope: "a", startsOn: "2025-06-01", paid: true });
		await staff(t, "memberships/record", { memberId: orgId, plan: "gold", scope: "b", startsOn: "2026-06-01", paid: true });
		const personId = rows<any>(t, "people")[0]!.id;
		await staff(t, "memberships/record", { memberType: "person", memberId: personId, plan: "gold", scope: "a", startsOn: "2025-06-01", paid: true });
		const res = await runRenewals(t.ctx, await settings(t.ctx));
		expect(res.lapsed).toBe(2);
		expect((await staff(t, "organisations/get", { id: orgId })).organisation.status).toBe("active");
	});

	it("skips a term another run already lapsed or reminded", async () => {
		at("2026-06-10T09:00:00Z");
		const t = await setup({ graceDays: 0 });
		await activeTerm(t, "2025-06-01");
		t.ctx.storage.memberships.updateIf = async () => ({ applied: false });
		expect(await runRenewals(t.ctx, await settings(t.ctx))).toEqual({ reminded: 0, lapsed: 0 });
	});

	it("handles many renewals over several runs within the call budget", async () => {
		at("2026-01-01T09:00:00Z");
		const t = await setup();
		for (let i = 0; i < 8; i++) {
			const orgId = await orgWithOwner(t, `Org ${i}`, `o${i}@x.example`);
			await staff(t, "memberships/record", { memberId: orgId, plan: "gold", startsOn: i < 4 ? "2025-01-20" : "2024-10-01", paid: true });
		}
		t.sent.length = 0;
		for (let run = 0; run < 4; run++) {
			const { calls } = await measured(t, () => runCron(t, "hourly"));
			expect(calls).toBeLessThanOrEqual(BUDGET);
		}
		expect(terms(t).filter((m) => m.status === "lapsed")).toHaveLength(4);
		expect(new Set(t.sent.map((m) => m.to)).size).toBe(4);
	});

	it("does nothing to emails without an email capability", async () => {
		at("2026-01-01T09:00:00Z");
		const t = await setup({}, { email: false });
		await activeTerm(t, "2025-02-01");
		expect(await runRenewals(t.ctx, await settings(t.ctx))).toEqual({ reminded: 0, lapsed: 0 });
	});

	it("uses the site's time zone for what day it is", async () => {
		// 23:30 UTC on 30 April is already 1 May in Sydney: a reminder due on 1 May goes out.
		at("2026-04-30T23:30:00Z");
		const t = await setup({ timeZone: "Australia/Sydney", reminderDays: "30" });
		const orgId = await orgWithOwner(t);
		await staff(t, "memberships/record", { memberId: orgId, plan: "gold", startsOn: "2025-05-31", paid: true });
		t.sent.length = 0;
		await runCron(t, "hourly");
		expect(t.sent.map((m) => m.subject)).toEqual(["Hook Norton Brewery: membership renews in 30 days"]);
		const utc = await setup({ reminderDays: "30" });
		const utcOrg = await orgWithOwner(utc);
		await staff(utc, "memberships/record", { memberId: utcOrg, plan: "gold", startsOn: "2025-05-31", paid: true });
		utc.sent.length = 0;
		await runCron(utc, "hourly");
		expect(utc.sent).toEqual([]);
	});
});

describe("model helpers", () => {
	it("does calendar arithmetic in whole days and clamps month ends", () => {
		expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
		expect(addMonths("2024-02-29", 12)).toBe("2025-02-28");
		expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
		expect(daysBetween("2026-03-28", "2026-03-30")).toBe(2);
		expect(isDay("2026-02-28")).toBe(true);
		expect(isDay("2026-02-29")).toBe(false);
		expect(isDay("26-02-01")).toBe(false);
		expect(today(new Date("2026-01-01T01:00:00Z"), "America/New_York")).toBe("2025-12-31");
		expect(today(new Date("2026-01-01T01:00:00Z"), "Not/AZone")).toBe("2026-01-01");
	});

	it("plans the next reminder from the thresholds not yet sent", () => {
		const s = { ...SETTINGS, reminderDays: "30, x, 7, 400, -1" };
		expect(nextReminder(s, "2026-06-30", [], "2026-01-01")).toBe("2026-05-31");
		expect(nextReminder(s, "2026-06-30", [30], "2026-01-01")).toBe("2026-06-23");
		expect(nextReminder(s, "2026-06-30", [30], "2026-06-29")).toBe("2026-06-29");
		expect(nextReminder(s, "2026-06-30", [30, 7], "2026-01-01")).toBe("9999-12-31");
	});

	it("falls back to the default roles when the roles setting is malformed", () => {
		const s = (roles: string) => ({ ...SETTINGS, roles });
		expect(Object.keys(roles(s("")))).toEqual(["owner", "manager", "billing", "contact"]);
		expect(roles(s("not json"))).toEqual(roles(s("")));
		expect(roles(s("[]"))).toEqual(roles(s("")));
		expect(roles(s("{}"))).toEqual(roles(s("")));
		// Bug: a role whose permissions weren't a list (e.g. {"owner": 5}) made every member route fail.
		expect(roles(s('{"owner": 5}'))).toEqual(roles(s("")));
		expect(roles(s('{"owner": ["*"], "helper": ["a"]}'))).toEqual({ owner: ["*"], helper: ["a"] });
		const custom = s('{"owner": ["*"], "helper": ["listing.update"]}');
		expect(permsFor(custom, "owner")).toEqual(expect.arrayContaining(["people.manage", "listing.update"]));
		expect(permsFor(custom, "nobody")).toEqual([]);
		expect(rankOf(custom, "helper")).toBe(1);
		expect(rankOf(custom, "nobody")).toBe(Number.MAX_SAFE_INTEGER);
	});

	it("clamps number settings to their ranges and replaces an unknown time zone or confirm page", async () => {
		const t = await setup({ graceDays: -5, callBudget: 5, claimLinkDays: 99, passMinutes: "abc", timeZone: "Mars/Olympus", claimConfirmUrl: "http://insecure.example/c" });
		const s = await settings(t.ctx);
		expect(s).toMatchObject({ graceDays: 0, callBudget: 10, claimLinkDays: 30, passMinutes: 15, timeZone: "UTC", claimConfirmUrl: "/claim/confirm" });
		const ok = await settings((await setup({ timeZone: "Europe/London", claimConfirmUrl: "https://x.example/c" })).ctx);
		expect(ok).toMatchObject({ timeZone: "Europe/London", claimConfirmUrl: "https://x.example/c" });
	});
});
