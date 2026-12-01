import { afterEach, describe, expect, it, vi } from "vitest";

import { SETTINGS, addDays, addMonths, daysBetween, isDay, settings, today } from "../../src/model";
import { nextReminder, runRenewals } from "../../src/terms";
import { BUDGET, type Setup, measured, orgWithOwner, runCron, setup, staff, terms } from "./helpers";

afterEach(() => vi.useRealTimers());

const at = (iso: string) => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date(iso));
};

describe("recording terms", () => {
	it("records a pending term for an organisation or a person, in pence, with the term length from settings", async () => {
		const t = await setup({ termMonths: 6, currency: "EUR" });
		const orgId = orgWithOwner(t);
		const res = await staff(t, "terms/record", { memberId: orgId, plan: "gold", startsOn: "2026-01-31", amount: 120.5, invoiceRef: "INV-1" });
		expect(res.ok).toBe(true);
		expect(terms(t)[0]).toMatchObject({ memberName: "Hook Norton Brewery", status: "pending", startsOn: "2026-01-31", renewsOn: "2026-07-31", amountMinor: 12050, currency: "EUR", invoiceRef: "INV-1", nextReminderOn: "9999-12-31" });
		expect(t.crm.records[0]).toMatchObject({ actor: "user_editor", action: "term.create", target: res.id, event: "memberships.term.created" });
		const personId = [...t.crm.people.keys()][0]!;
		expect((await staff(t, "terms/record", { memberType: "person", memberId: personId, plan: "bronze" })).ok).toBe(true);
		expect(terms(t)[1]!.memberName).toBe("Sam");
		expect(await staff(t, "terms/record", { memberType: "person", memberId: "per_none", plan: "bronze" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await staff(t, "terms/record", { memberId: "org_none", plan: "bronze" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await staff(t, "terms/record", { memberId: orgId, plan: "platinum" })).toEqual({ ok: false, error: "PLAN_UNKNOWN" });
	});

	it("refuses impossible dates", async () => {
		const t = await setup();
		const orgId = orgWithOwner(t);
		expect(await staff(t, "terms/record", { memberId: orgId, plan: "gold", startsOn: "2026-13-01" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(await staff(t, "terms/record", { memberId: orgId, plan: "gold", startsOn: "2026-02-30" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		const { id } = await staff(t, "terms/record", { memberId: orgId, plan: "gold" });
		expect(await staff(t, "terms/pay", { id, paidOn: "2026-02-31" })).toEqual({ ok: false, error: "INVALID_INPUT" });
	});

	it("requires a known scope when scopes are set", async () => {
		const t = await setup({ scopes: "north,south" });
		const orgId = orgWithOwner(t);
		expect(await staff(t, "terms/record", { memberId: orgId, plan: "gold" })).toEqual({ ok: false, error: "SCOPE_REQUIRED" });
		expect(await staff(t, "terms/record", { memberId: orgId, plan: "gold", scope: "kent" })).toEqual({ ok: false, error: "SCOPE_UNKNOWN" });
		expect((await staff(t, "terms/record", { memberId: orgId, plan: "gold", scope: "north" })).ok).toBe(true);
		const t2 = await setup();
		expect(await staff(t2, "terms/record", { memberId: orgWithOwner(t2), plan: "gold", scope: "kent" })).toEqual({ ok: false, error: "SCOPE_UNKNOWN" });
	});

	it("keeps the active year while a renewal awaits payment, then swaps over, sends the plans and reactivates a lapsed organisation", async () => {
		const t = await setup();
		const orgId = orgWithOwner(t);
		const first = await staff(t, "terms/record", { memberId: orgId, plan: "silver", startsOn: "2025-06-01", paid: true });
		expect(t.crm.orgs.get(orgId)).toMatchObject({ status: "active", plans: { "": "silver" }, renewals: { "": "2026-06-01" } });
		expect(t.crm.activities[0]).toMatchObject({ orgId, kind: "system", text: "Membership: silver, 2025-06-01 to 2026-06-01", visibleToMember: true });
		expect(t.crm.records.map((r) => r.event)).toEqual(["memberships.term.created", "memberships.term.activated"]);
		t.crm.orgs.get(orgId)!.status = "lapsed";
		const renewal = await staff(t, "terms/record", { memberId: orgId, plan: "gold", startsOn: "2026-06-01" });
		expect(terms(t).map((m) => m.status).sort()).toEqual(["active", "pending"]);
		expect(await staff(t, "terms/pay", { id: renewal.id, paidOn: "2026-05-20" })).toEqual({ ok: true });
		const after = Object.fromEntries(terms(t).map((m) => [m.id, m]));
		expect(after[first.id]!.status).toBe("cancelled");
		expect(after[renewal.id]).toMatchObject({ status: "active", paidOn: "2026-05-20" });
		expect(t.crm.orgs.get(orgId)).toMatchObject({ status: "active", plans: { "": "gold" }, renewals: { "": "2027-06-01" } });
		expect(t.crm.updates.at(-1)).toMatchObject({ statusFrom: ["prospect", "lapsed"], status: "active" });
		expect(await staff(t, "terms/pay", { id: renewal.id })).toEqual({ ok: false, error: "NOT_PENDING" });
		expect(await staff(t, "terms/pay", { id: "mem_none" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await staff(t, "terms/record", {})).toMatchObject({ error: "INVALID_INPUT" });
		expect(await staff(t, "terms/pay", {})).toMatchObject({ error: "INVALID_INPUT" });
	});

	it("keeps other scopes' plans when a term in one scope is paid", async () => {
		const t = await setup({ scopes: "north,south" });
		const orgId = orgWithOwner(t);
		await staff(t, "terms/record", { memberId: orgId, plan: "silver", scope: "north", paid: true });
		await staff(t, "terms/record", { memberId: orgId, plan: "gold", scope: "south", paid: true });
		expect(t.crm.orgs.get(orgId)!.plans).toEqual({ north: "silver", south: "gold" });
	});

	it("activates a person's term without touching organisations", async () => {
		const t = await setup();
		orgWithOwner(t);
		const personId = [...t.crm.people.keys()][0]!;
		await staff(t, "terms/record", { memberType: "person", memberId: personId, plan: "bronze", paid: true });
		expect(terms(t)[0]!.status).toBe("active");
		expect(t.crm.activities).toEqual([]);
		expect(t.crm.updates).toEqual([]);
	});

	it("dates a term from today in the site's time zone", async () => {
		at("2026-03-31T23:30:00Z");
		const t = await setup({ timeZone: "Europe/Berlin" });
		await staff(t, "terms/record", { memberId: orgWithOwner(t), plan: "gold", paid: true });
		expect(terms(t)[0]).toMatchObject({ startsOn: "2026-04-01", paidOn: "2026-04-01" });
	});

	it("ends a term, takes its plan off the organisation, and refuses an ended one", async () => {
		const t = await setup();
		const orgId = orgWithOwner(t);
		const { id } = await staff(t, "terms/record", { memberId: orgId, plan: "gold", paid: true });
		expect(await staff(t, "terms/cancel", { id })).toEqual({ ok: true });
		expect(terms(t)[0]).toMatchObject({ status: "cancelled", nextReminderOn: "9999-12-31" });
		expect(t.crm.orgs.get(orgId)!.plans).toEqual({});
		expect(t.crm.records.at(-1)).toMatchObject({ action: "term.cancel", event: "memberships.term.cancelled" });
		expect(await staff(t, "terms/cancel", { id })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await staff(t, "terms/cancel", { id: "mem_none" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await staff(t, "terms/cancel", {})).toMatchObject({ error: "INVALID_INPUT" });
		// A pending term ends without a CRM update: it never gave a plan.
		const pending = await staff(t, "terms/record", { memberId: orgId, plan: "gold" });
		const before = t.crm.updates.length;
		await staff(t, "terms/cancel", { id: pending.id });
		expect(t.crm.updates).toHaveLength(before);
	});
});

describe("renewals", () => {
	function activeOrg(t: Setup) {
		const orgId = orgWithOwner(t, "Hooky", "sam@hooky.example");
		t.crm.addPerson("Accounts", "accounts@hooky.example", orgId, "billing", false);
		return orgId;
	}
	async function activeTerm(t: Setup, startsOn: string, extra: Record<string, unknown> = {}) {
		const orgId = activeOrg(t);
		await staff(t, "terms/record", { memberId: orgId, plan: "gold", startsOn, amount: 250, paid: true, ...extra });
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
		expect(t.sent[0]!.text).toMatch(/\n\nTeam$/);
		// EmDash's layout by default: the subject as a heading, the text as paragraphs, no button.
		expect(t.sent[0]!.html).toContain('<h1 style="font-size: 24px; margin-bottom: 20px;">Hooky: membership renews in 59 days</h1>');
		expect(t.sent[0]!.html).toContain("<p>Pay by bank transfer to 12-34-56.</p>\n  <p>Reply to this email if anything has changed.</p>\n  <p>Team</p>");
		expect(t.sent[0]!.html).not.toContain("<a href");
		expect(t.crm.activities.at(-1)).toMatchObject({ kind: "email", text: "Renewal reminder sent (59 days before)", visibleToMember: false });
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
		expect(t.crm.orgs.get(orgId)).toMatchObject({ status: "lapsed", plans: {}, renewals: {} });
		expect(t.crm.activities.at(-1)).toMatchObject({ text: "Membership lapsed (renewal was 2026-03-01)" });
		expect(t.crm.records.at(-1)).toMatchObject({ actor: "system", event: "memberships.term.lapsed" });
		expect(await t.kv.get("state:renewals")).toMatchObject({ lapsed: 1 });
	});

	it("falls back to the primary contacts, and to a person's own address for individual members, and keeps the name up to date", async () => {
		at("2026-01-01T09:00:00Z");
		const t = await setup({ reminderDays: "7" });
		const orgId = orgWithOwner(t, "Solo", "solo@x.example");
		t.crm.addPerson("Not primary", "np@x.example", orgId, "contact", false);
		await staff(t, "terms/record", { memberId: orgId, plan: "gold", startsOn: "2025-01-05", paid: true });
		const personId = [...t.crm.people.keys()][0]!;
		await staff(t, "terms/record", { memberType: "person", memberId: personId, plan: "bronze", startsOn: "2025-01-06", paid: true, scope: "" });
		t.crm.orgs.get(orgId)!.name = "Solo Ltd";
		t.sent.length = 0;
		await runRenewals(t.ctx, await settings(t.ctx));
		expect(t.sent.map((m) => [m.to, m.subject]).sort()).toEqual([
			["solo@x.example", "Solo Ltd: membership renews in 4 days"],
			["solo@x.example", "Solo: membership renews in 5 days"],
		]);
		expect(t.sent[0]!.text).not.toContain("last term");
		expect(terms(t).find((m) => m.memberId === orgId)!.memberName).toBe("Solo Ltd");
	});

	it("still claims a reminder when the member is gone from the CRM, and sends nothing", async () => {
		at("2026-01-01T09:00:00Z");
		const t = await setup({ reminderDays: "7" });
		const orgId = orgWithOwner(t, "Gone");
		const personId = [...t.crm.people.keys()][0]!;
		await staff(t, "terms/record", { memberId: orgId, plan: "gold", startsOn: "2025-01-05", paid: true });
		await staff(t, "terms/record", { memberType: "person", memberId: personId, plan: "gold", startsOn: "2025-01-05", paid: true });
		t.crm.orgs.delete(orgId);
		t.crm.people.delete(personId);
		t.sent.length = 0;
		expect(await runRenewals(t.ctx, await settings(t.ctx))).toEqual({ reminded: 0, lapsed: 0 });
		expect(terms(t).every((m) => m.remindersSent.includes(7))).toBe(true);
		expect(terms(t)[0]!.memberName).toBe("Gone");
	});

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

	it("keeps an organisation active while another scope is still active, and lapses people's terms", async () => {
		at("2026-06-10T09:00:00Z");
		const t = await setup({ scopes: "a,b", graceDays: 0 });
		const orgId = orgWithOwner(t);
		await staff(t, "terms/record", { memberId: orgId, plan: "gold", scope: "a", startsOn: "2025-06-01", paid: true });
		await staff(t, "terms/record", { memberId: orgId, plan: "silver", scope: "b", startsOn: "2026-06-01", paid: true });
		const personId = [...t.crm.people.keys()][0]!;
		await staff(t, "terms/record", { memberType: "person", memberId: personId, plan: "gold", scope: "a", startsOn: "2025-06-01", paid: true });
		const res = await runRenewals(t.ctx, await settings(t.ctx));
		expect(res.lapsed).toBe(2);
		expect(t.crm.orgs.get(orgId)).toMatchObject({ status: "active", plans: { b: "silver" } });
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
			const orgId = orgWithOwner(t, `Org ${i}`, `o${i}@x.example`);
			await staff(t, "terms/record", { memberId: orgId, plan: "gold", startsOn: i < 4 ? "2025-01-20" : "2024-10-01", paid: true });
		}
		t.sent.length = 0;
		for (let run = 0; run < 4; run++) {
			const { calls } = await measured(t, () => runCron(t, "hourly"));
			expect(calls).toBeLessThanOrEqual(BUDGET);
		}
		expect(terms(t).filter((m) => m.status === "lapsed")).toHaveLength(4);
		expect(new Set(t.sent.map((m) => m.to)).size).toBe(4);
	});

	it("sends nothing without an email capability", async () => {
		at("2026-01-01T09:00:00Z");
		const t = await setup({}, { email: false });
		await activeTerm(t, "2025-02-01");
		expect(await runRenewals(t.ctx, await settings(t.ctx))).toEqual({ reminded: 0, lapsed: 0 });
	});

	it("uses the site's time zone for what day it is", async () => {
		// 23:30 UTC on 30 April is already 1 May in Sydney: a reminder due on 1 May goes out.
		at("2026-04-30T23:30:00Z");
		const t = await setup({ timeZone: "Australia/Sydney", reminderDays: "30" });
		await staff(t, "terms/record", { memberId: orgWithOwner(t), plan: "gold", startsOn: "2025-05-31", paid: true });
		t.sent.length = 0;
		await runCron(t, "hourly");
		expect(t.sent.map((m) => m.subject)).toEqual(["Hook Norton Brewery: membership renews in 30 days"]);
		const utc = await setup({ reminderDays: "30" });
		await staff(utc, "terms/record", { memberId: orgWithOwner(utc), plan: "gold", startsOn: "2025-05-31", paid: true });
		utc.sent.length = 0;
		await runCron(utc, "hourly");
		expect(utc.sent).toEqual([]);
	});
});

describe("when the CRM can't be reached", () => {
	it("stops a renewals run without lapsing or claiming anything, and says why", async () => {
		at("2026-06-10T09:00:00Z");
		const t = await setup({ graceDays: 0 });
		const orgId = orgWithOwner(t);
		await staff(t, "terms/record", { memberId: orgId, plan: "gold", startsOn: "2025-06-01", paid: true });
		t.crm.down = true;
		expect(await runRenewals(t.ctx, await settings(t.ctx))).toEqual({ reminded: 0, lapsed: 0, crmError: "UNAVAILABLE" });
		expect(terms(t)[0]!.status).toBe("active");
		expect(await t.kv.get("state:renewals")).toMatchObject({ crmError: "UNAVAILABLE" });
		t.crm.down = false;
		expect((await runRenewals(t.ctx, await settings(t.ctx))).lapsed).toBe(1);
	});

	it("stops reminders when the CRM refuses the key, and lapses a term whose organisation is gone", async () => {
		at("2026-01-01T09:00:00Z");
		const t = await setup({ graceDays: 0 });
		const gone = orgWithOwner(t, "Gone");
		await staff(t, "terms/record", { memberId: gone, plan: "gold", startsOn: "2024-12-01", paid: true });
		const orgId = orgWithOwner(t);
		await staff(t, "terms/record", { memberId: orgId, plan: "gold", startsOn: "2025-02-01", paid: true });
		t.crm.orgs.delete(gone);
		t.crm.failNext.set("config", "SERVICE_KEY");
		t.sent.length = 0;
		expect(await runRenewals(t.ctx, await settings(t.ctx))).toEqual({ reminded: 0, lapsed: 1, crmError: "SERVICE_KEY" });
		expect(t.sent).toEqual([]);
		expect(terms(t).find((m) => m.memberId === orgId)!.remindersSent).toEqual([]);
	});

	it("queues an organisation's plans when the CRM misses them, and sends them on the next run", async () => {
		at("2026-01-01T09:00:00Z");
		const t = await setup();
		const orgId = orgWithOwner(t);
		const { id } = await staff(t, "terms/record", { memberId: orgId, plan: "gold" });
		t.crm.failNext.set("organisation/update", "UNAVAILABLE");
		t.crm.failNext.set("activity", "UNAVAILABLE");
		expect(await staff(t, "terms/pay", { id })).toEqual({ ok: true });
		expect(t.logs.filter((l) => l.level === "warn").map((l) => (l.data as any).what ?? l.message)).toEqual(["CRM plans not updated; queued", "activity"]);
		expect(t.crm.orgs.get(orgId)!.status).toBe("prospect");
		expect(await t.kv.get("state:resync")).toEqual({ [orgId]: { status: "active", statusFrom: ["prospect", "lapsed"] } });
		// A second miss keeps the status change it owes.
		t.crm.failNext.set("organisation/update", "UNAVAILABLE");
		await runCron(t, "hourly");
		expect(await t.kv.get("state:resync")).toEqual({ [orgId]: { status: "active", statusFrom: ["prospect", "lapsed"] } });
		await runCron(t, "hourly");
		expect(t.crm.orgs.get(orgId)).toMatchObject({ status: "active", plans: { "": "gold" } });
		expect(await t.kv.get("state:resync")).toEqual({});
		await runCron(t, "hourly");
	});

	it("drops a queued organisation the CRM no longer has, and doesn't queue one it never had", async () => {
		const t = await setup();
		const orgId = orgWithOwner(t);
		const { id } = await staff(t, "terms/record", { memberId: orgId, plan: "gold" });
		t.crm.orgs.delete(orgId);
		await staff(t, "terms/pay", { id });
		expect(await t.kv.get("state:resync")).toBeNull();
		await t.kv.set("state:resync", { org_gone: {} });
		await runCron(t, "hourly");
		expect(await t.kv.get("state:resync")).toEqual({});
	});

	it("refuses to record without a key or network, and reports a CRM refusal", async () => {
		const t = await setup({ crmKey: "" });
		const orgId = orgWithOwner(t);
		expect(await staff(t, "terms/record", { memberId: orgId, plan: "gold" })).toEqual({ ok: false, error: "UNAVAILABLE" });
		const offline = await setup({}, { network: false });
		expect(await staff(offline, "terms/record", { memberId: orgId, plan: "gold" })).toEqual({ ok: false, error: "UNAVAILABLE" });
		const wrong = await setup({ crmKey: "not-the-key" });
		expect(await staff(wrong, "terms/record", { memberId: orgWithOwner(wrong), plan: "gold" })).toEqual({ ok: false, error: "SERVICE_KEY" });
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

	it("clamps number settings to their ranges and replaces an unknown time zone", async () => {
		const t = await setup({ graceDays: -5, callBudget: 5, termMonths: 99, timeZone: "Mars/Olympus" });
		expect(await settings(t.ctx)).toMatchObject({ graceDays: 0, callBudget: 10, termMonths: 60, timeZone: "UTC" });
		expect(await settings((await setup({ timeZone: "Europe/London" })).ctx)).toMatchObject({ timeZone: "Europe/London" });
	});
});
