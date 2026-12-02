import { describe, expect, it } from "vitest";

import { type Fetch, action, awin, cron, json, noOverrun, setup, submit } from "./helpers";
import { CONNECTORS } from "../../src/connectors";
import { runSync, scheduleSync } from "../../src/core";
import { settings } from "../../src/model";

/** Runs the daily schedule, then minute runs until the import queue is empty. */
async function syncAll(t: Awaited<ReturnType<typeof setup>>, minutes = 6) {
	await cron(t, "daily");
	for (let i = 0; i < minutes; i++) await cron(t, "minute");
}

const awinTxn = (id: number | string, extra: Record<string, unknown> = {}) => ({ id, clickRefs: { clickRef: "" }, commissionStatus: "pending", saleAmount: { amount: 100, currency: "GBP" }, commissionAmount: { amount: 5, currency: "GBP" }, transactionDate: "2026-11-21T10:00:00", ...extra });

describe("Awin", () => {
	it("reads transactions for the sync window in UTC and imports them", async () => {
		const urls: string[] = [];
		const fetch: Fetch = (url, init) => {
			urls.push(url);
			expect((init!.headers as Record<string, string>).Authorization).toBe("Bearer awin-token");
			return json([awinTxn(1), awinTxn(2, { commissionAmount: { amount: 7.5, currency: "EUR" } }), awinTxn("", {}), { id: 3 }]);
		};
		const t = await setup({ awinApiToken: "awin-token", syncDays: 7 }, { fetch });
		await awin(t);
		await syncAll(t);
		const u = new URL(urls[0]!);
		expect(u.pathname).toBe("/publishers/5678/transactions/");
		expect(u.searchParams.get("timezone")).toBe("UTC");
		expect(Date.parse(u.searchParams.get("endDate")!) - Date.parse(u.searchParams.get("startDate")!)).toBe(7 * 86_400_000);
		const convs = t.storage.conversions!.all().map((c) => c.data as Record<string, unknown>);
		expect(convs.map((c) => [c.externalId, c.commission, c.currency, c.occurredAt])).toEqual([
			["1", 500, "GBP", "2026-11-21T10:00:00.000Z"],
			["2", 750, "EUR", "2026-11-21T10:00:00.000Z"],
		]);
		const run = t.storage.imports!.all()[0]!.data as { source: string; problems: string[]; by: string };
		expect(run).toMatchObject({ source: "api", by: "sync", problems: ["no transaction id", "3: no commission"] });
		expect(await t.kv.get("sync:last:awin")).toMatchObject({ rows: 2, error: null });
		noOverrun(t);
	});

	it("records a refusal without the token, and a malformed answer as a failed request", async () => {
		let answer: () => Response = () => new Response("Bad token secret-awin-token? no: Unauthorised", { status: 401 });
		const t = await setup({ awinApiToken: "secret-awin-token" }, { fetch: () => answer() });
		await awin(t);
		await syncAll(t, 1);
		const last = (await t.kv.get("sync:last:awin")) as { error: string };
		expect(last.error).toMatch(/^api\.awin\.com answered 401/);
		answer = () => new Response("{oops", { status: 200 });
		await syncAll(t, 1);
		expect(await t.kv.get("sync:last:awin")).toMatchObject({ rows: 0, error: "The request failed." });
		expect(t.logs.some((l) => l.message === "affiliates sync failed")).toBe(true);
		answer = () => json({ error: "not a list" });
		await syncAll(t, 1);
		expect(await t.kv.get("sync:last:awin")).toMatchObject({ rows: 0, error: null });
		answer = () => new Response("", { status: 500 });
		await syncAll(t, 1);
		expect(await t.kv.get("sync:last:awin")).toMatchObject({ error: "api.awin.com answered 500" });
	});

	it("needs the publisher id, and network access", async () => {
		const t = await setup({ awinApiToken: "tok" }, { fetch: () => json([]) });
		await awin(t);
		await t.kv.set("account:awin", {});
		await syncAll(t, 1);
		expect((await t.kv.get("sync:last:awin")) as { error: string }).toMatchObject({ error: expect.stringContaining("publisher id") });
		const offline = await setup({ awinApiToken: "tok" });
		await awin(offline);
		await syncAll(offline, 1);
		expect(await offline.kv.get("sync:last:awin")).toMatchObject({ error: "Network access isn't available to this plugin." });
	});
});

describe("Impact", () => {
	async function impact(fetch: Fetch) {
		const t = await setup({ impactAuthToken: "imp-token" }, { fetch });
		await submit(t, "account:impact", { media_partner_id: "111", account_sid: "IRabc" });
		const res = await t.ctx.storage.programmes.put("prg_imp", { name: "Brand", network: "impact", hosts: ["brand.example"], params: { tracking_domain: "brand.sjv.io", ad_id: "1", campaign_id: "2" }, autoLink: true, status: "active", starts: null, ends: null, terms: null, organisationId: null, createdAt: "2026-01-01", updatedAt: "2026-01-01" });
		return { t, res };
	}
	const action = (id: string, extra: Record<string, unknown> = {}) => ({ Id: id, SubId1: "", State: "APPROVED", Amount: "40.00", Payout: "4.00", Currency: "USD", EventDate: "2026-11-20T10:00:00-05:00", ...extra });

	it("follows next pages on the same host, with basic auth", async () => {
		const urls: string[] = [];
		const { t } = await impact((url, init) => {
			urls.push(url);
			expect((init!.headers as Record<string, string>).Authorization).toBe(`Basic ${btoa("IRabc:imp-token")}`);
			return urls.length === 1 ? json({ Actions: [action("A1"), action("A2", { Payout: null })], "@nextpageuri": "/Mediapartners/IRabc/Actions?Page=2" }) : json({ Actions: [action("A3", { State: "REVERSED", Payout: "-4.00" })], "@nextpageuri": "" });
		});
		await syncAll(t);
		expect(urls[1]).toBe("https://api.impact.com/Mediapartners/IRabc/Actions?Page=2");
		const convs = t.storage.conversions!.all().map((c) => c.data as Record<string, unknown>);
		expect(convs.map((c) => [c.externalId, c.status, c.commission, c.currency, c.occurredAt])).toEqual([
			["A1", "approved", 400, "USD", "2026-11-20T15:00:00.000Z"],
			["A3", "declined", -400, "USD", "2026-11-20T15:00:00.000Z"],
		]);
		noOverrun(t);
	});

	it("stops at five pages, and refuses a next page on another host", async () => {
		let n = 0;
		const { t } = await impact(() => json({ Actions: [action(`A${++n}`)], "@nextpageuri": "/next" }));
		await syncAll(t);
		expect(n).toBe(5);
		const run = t.storage.imports!.all()[0]!.data as { problems: string[] };
		expect(run.problems[0]).toContain("next sync");
		const other = await impact(() => json({ Actions: [], "@nextpageuri": "https://evil.example/steal" }));
		await syncAll(other.t, 1);
		expect(await other.t.kv.get("sync:last:impact")).toMatchObject({ error: "Impact's next page isn't a path." });
	});

	it("needs the account SID", async () => {
		const { t } = await impact(() => json({}));
		await t.kv.set("account:impact", { media_partner_id: "111" });
		await syncAll(t, 1);
		expect(await t.kv.get("sync:last:impact")).toMatchObject({ error: expect.stringContaining("account SID") });
	});
});

describe("Tiqets", () => {
	async function tiqets(fetch: Fetch) {
		const t = await setup({ tiqetsApiToken: "tq-token" }, { fetch });
		await submit(t, "account:tiqets", { partner: "p1" });
		await t.ctx.storage.programmes.put("prg_tq", { name: "Tiqets", network: "tiqets", hosts: [], params: {}, autoLink: true, status: "active", starts: null, ends: null, terms: null, organisationId: null, createdAt: "2026-01-01", updatedAt: "2026-01-01" });
		return t;
	}
	const order = (ref: string, extra: Record<string, unknown> = {}) => ({ order_reference_id: ref, click_id: "", sale_order_value_incl_vat: 30, commission_excl_vat: 2.4, currency: "EUR", order_fulfilled_at: "2026-11-01T09:00:00Z", visit_date: "2020-01-01", ...extra });

	it("reads orders then refunds, the refund declining its order", async () => {
		const urls: string[] = [];
		const t = await tiqets((url, init) => {
			urls.push(url);
			expect((init!.headers as Record<string, string>).Authorization).toBe("Token tq-token");
			if (url.includes("/orders")) return json({ orders: [order("O1"), order("O2", { visit_date: "2999-01-01" }), order("")], pagination: { total: 3 } });
			return json({ orders: [order("O1", { refunded_at: "2026-11-03T09:00:00Z" })], pagination: { total: 1 } });
		});
		await syncAll(t);
		expect(urls.map((u) => new URL(u).pathname)).toEqual(["/v2/reports/orders", "/v2/reports/refunds"]);
		const byRef = Object.fromEntries(t.storage.conversions!.all().map((c) => [(c.data as { externalId: string }).externalId, c.data as Record<string, unknown>]));
		expect(byRef.O1).toMatchObject({ status: "declined", commission: 0 });
		expect(byRef.O2).toMatchObject({ status: "pending", commission: 240 });
		// The next day's sync sends the same order again: the refund stands.
		await syncAll(t);
		expect(t.storage.conversions!.all().find((c) => (c.data as { externalId: string }).externalId === "O1")!.data).toMatchObject({ status: "declined", commission: 0 });
	});

	it("reads up to three pages of each, then leaves the rest for the next sync", async () => {
		let calls = 0;
		const t = await tiqets((url) => {
			calls++;
			const p = Number(new URL(url).searchParams.get("page"));
			return json({ orders: [order(`${url.includes("refunds") ? "R" : "O"}${p}`)], pagination: { total: 1000 } });
		});
		await syncAll(t);
		expect(calls).toBe(6);
		const run = t.storage.imports!.all()[0]!.data as { problems: string[] };
		expect(run.problems.filter((p) => p.includes("next sync"))).toHaveLength(2);
		const empty = await tiqets(() => json({}));
		await syncAll(empty, 1);
		expect(await empty.kv.get("sync:last:tiqets")).toMatchObject({ rows: 0, error: null });
		expect(empty.storage.imports!.all()).toHaveLength(0);
	});
});

describe("scheduling", () => {
	it("syncs only networks with a token and a programme, one per run, waiting for a running import", async () => {
		const t = await setup({ awinApiToken: "a", tiqetsApiToken: "t" }, { fetch: () => json([]) });
		const s = await settings(t.ctx);
		expect(await scheduleSync(t.ctx, s)).toEqual([]);
		await awin(t);
		expect(await scheduleSync(t.ctx, s)).toEqual(["awin"]);
		expect(await scheduleSync(t.ctx, s, "impact")).toEqual([]);
		await t.kv.set("import:queue", { network: "awin", rows: [], run: {}, runId: "imp_x" });
		expect(await runSync(t.ctx, s)).toBeNull();
		await t.kv.delete("import:queue");
		expect(await runSync(t.ctx, s)).toMatchObject({ network: "awin", rows: 0, error: null });
		expect(await runSync(t.ctx, s)).toBeNull();
	});

	it("the Sync now button queues one network, or says what's missing", async () => {
		const t = await setup({ awinApiToken: "a" }, { fetch: () => json([]) });
		await awin(t);
		const ok = await action(t, "sync:awin");
		expect(ok.toast).toMatchObject({ type: "success" });
		expect(await t.kv.get("sync:due")).toEqual(["awin"]);
		const missing = await action(t, "sync:impact");
		expect(missing.toast).toMatchObject({ type: "error" });
	});

	it("each connector stays inside the call budget it declares", () => {
		for (const c of Object.values(CONNECTORS)) expect(c.maxRequests + 8).toBeLessThanOrEqual(20);
	});
});
