import { createTestContext, runHook } from "@cherwell/emdash-testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BUDGET, dir, measured, plugin, rows, runCron, setup, staff } from "./helpers";

afterEach(() => vi.useRealTimers());

describe("activation and cron", () => {
	it("schedules the three crons on activation", async () => {
		const t = createTestContext({ dir });
		await runHook(t, plugin, "plugin:activate");
		expect([...t.cron.keys()].sort()).toEqual(["daily", "hourly", "minute"]);
		expect(t.kv.keys("kit:over:")).toEqual([]);
	});

	it("sweeps expired rate-limit rows every minute, within the call budget", async () => {
		const t = await setup();
		for (let i = 0; i < 3; i++) await t.storage.rate_limits!.put(`old${i}`, { slot: 1, count: 1, expiresAt: Date.now() - 1000 });
		await t.storage.rate_limits!.put("live", { slot: 1, count: 1, expiresAt: Date.now() + 60_000 });
		const { calls } = await measured(t, () => runCron(t, "minute"));
		expect(calls).toBeLessThanOrEqual(BUDGET);
		expect(rows(t, "rate_limits").map((r) => r.id)).toEqual(["live"]);
	});

	it("still sweeps old KV buckets daily for installs that limited before the collection existed", async () => {
		const t = await setup();
		await t.kv.set("kit:rl:claim-ip:3600:abc:1", 3);
		await runCron(t, "daily");
		expect(t.kv.keys("kit:rl:")).toEqual([]);
	});

	it("delivers queued webhooks every minute", async () => {
		const posts: string[] = [];
		const t = await setup({ webhookSecret: "s" }, { fetch: (url) => (posts.push(url), new Response("ok")) });
		await t.storage.webhooks!.put("whe_1", { url: "https://hooks.example.net/crm", events: ["*"], active: true, description: null, createdAt: "" });
		await staff(t, "organisations/create", { name: "Hooked" });
		await runCron(t, "minute");
		expect(posts).toEqual(["https://hooks.example.net/crm"]);
		expect(rows<any>(t, "deliveries")[0]!.data.status).toBe("delivered");
	});

	it("prunes the audit trail and delivery records by their retention settings", async () => {
		const t = await setup({ auditDays: 30, deliveryDays: 5 });
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-06-30T12:00:00Z"));
		const old = "2026-05-01T00:00:00.000Z";
		const recent = "2026-06-28T00:00:00.000Z";
		await t.storage.audit!.put("a_old", { at: old, actor: "x", action: "y", target: "z" });
		await t.storage.audit!.put("a_new", { at: recent, actor: "x", action: "y", target: "z" });
		await t.storage.deliveries!.put("d_old", { status: "delivered", createdAt: "2026-06-20T00:00:00.000Z", nextAt: old });
		await t.storage.deliveries!.put("d_pending", { status: "pending", createdAt: "2026-06-20T00:00:00.000Z", nextAt: "2099-01-01T00:00:00.000Z" });
		await t.storage.deliveries!.put("d_new", { status: "delivered", createdAt: recent, nextAt: recent });
		const { calls } = await measured(t, () => runCron(t, "daily"));
		expect(calls).toBeLessThanOrEqual(BUDGET);
		expect(rows(t, "audit").map((r) => r.id)).toEqual(["a_new"]);
		expect(rows(t, "deliveries").map((r) => r.id).sort()).toEqual(["d_new", "d_pending"]);
	});

	it("ignores crons it doesn't know", async () => {
		const t = await setup();
		await runCron(t, "weekly" as never);
		expect(t.kv.keys("kit:over:")).toEqual([]);
	});
});
