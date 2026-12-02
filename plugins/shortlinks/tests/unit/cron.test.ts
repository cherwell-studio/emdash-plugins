import { createTestContext, runHook } from "@cherwell/emdash-kit/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { endOfDay, localDate, normalise, SETTINGS, zoneOf } from "../../src/links";
import { monthsAgo } from "../../src/plugin";
import { api, cron, dir, overruns, plugin, setup, submit, visit } from "./helpers";

afterEach(() => {
	vi.useRealTimers();
});

const stat = (linkId: string, month: string) => ({ id: `${linkId}:${month}`, data: { linkId, month, days: {}, qr: 0, bots: 0, countries: {}, referrers: {} } });

describe("activation and cron", () => {
	it("schedules the minute and daily jobs on activation", async () => {
		const t = createTestContext({ dir });
		await runHook(t, plugin, "plugin:activate");
		expect([...t.cron.keys()].sort()).toEqual(["daily", "minute"]);
		expect(t.cron.get("daily")!.schedule).toBe("40 3 * * *");
	});

	it("delivers webhooks and processes imports every minute, within the configured budget", async () => {
		const t = await setup({}, { fetch: () => new Response("ok") });
		await submit(t, "kit:webhook_add", { url: "https://hooks.example.net/in", events: "*" });
		await t.kv.set("import:queue", { rows: Array.from({ length: 30 }, (_, i) => ({ target: `https://example.org/${i}`, code: `q-${i}` })), done: 0, skipped: 0, total: 30, actor: "user_admin", errors: [] });
		await cron(t, "minute");
		expect(t.storage.links!.all().length).toBeGreaterThan(0);
		expect(t.storage.links!.all().length).toBeLessThan(30);
		for (let i = 0; i < 10; i++) await cron(t, "minute");
		expect(t.storage.links!.all()).toHaveLength(30);
		expect(t.requests.length).toBeGreaterThan(0);
		expect(overruns(t)).toEqual([]);

		const u = await setup({ callBudget: 500 });
		await u.kv.set("import:queue", { rows: Array.from({ length: 30 }, (_, i) => ({ target: `https://example.org/${i}` })), done: 0, skipped: 0, total: 30, actor: null, errors: [] });
		await cron(u, "minute");
		expect(u.storage.links!.all()).toHaveLength(30);
	});

	it("sweeps expired repeat-click rows every minute, and leaves current ones", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-06-01T09:00:00Z"));
		const t = await setup();
		await api(t, "links/create", { target: "https://example.org/a", code: "busy" });
		await visit(t, "busy");
		const rows = Array.from({ length: 250 }, (_, i) => ({ id: `click:old:60:${i}`, data: { slot: 1, count: 1, expiresAt: 1000 } }));
		await t.storage.rate_limits!.putMany(rows);
		await cron(t, "minute");
		expect(t.storage.rate_limits!.all()).toHaveLength(1);
		expect(overruns(t)).toEqual([]);
	});

	it("drains rate-limit keys left in KV by earlier versions, daily", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-06-01T09:00:00Z"));
		const t = await setup();
		for (let i = 0; i < 15; i++) await t.kv.set(`kit:rl:click:sl___a:60:hash${i}:100`, 1);
		await t.kv.set(`kit:rl:click:sl___a:60:fresh:${Math.floor(Date.now() / 60_000)}`, 1);
		await cron(t, "daily");
		expect(t.kv.keys("kit:rl:")).toHaveLength(1);
		expect(overruns(t)).toEqual([]);
	});

	it("deletes statistics past retention, old deliveries and old audit entries daily", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-06-15T03:40:00Z"));
		const t = await setup({ statsMonths: 3, auditDays: 30 });
		await t.storage.stats!.putMany([stat("sl___a", "2026-02"), stat("sl___a", "2026-03"), stat("sl___a", "2026-06")]);
		await t.storage.audit!.put("aud_old", { at: "2026-01-01T00:00:00Z", actor: "x", action: "a", target: "t", before: null, after: null });
		await t.storage.deliveries!.put("whd_old", { endpointId: "e", url: "https://h.example", event: "e", body: "{}", status: "delivered", attempts: 1, nextAt: "2026-01-01", lastStatus: 200, createdAt: "2026-01-01T00:00:00Z" });
		await cron(t, "daily");
		expect(t.storage.stats!.all().map((r) => r.id)).toEqual(["sl___a:2026-03", "sl___a:2026-06"]);
		expect(t.storage.audit!.all()).toHaveLength(0);
		expect(t.storage.deliveries!.all()).toHaveLength(0);
	});

	it("ignores cron jobs it doesn't know", async () => {
		const t = await setup();
		await cron(t, "weekly");
		expect(overruns(t)).toEqual([]);
	});
});

describe("settings", () => {
	it("keeps defaults for a fresh install", async () => {
		expect(normalise({ ...SETTINGS })).toEqual(SETTINGS);
	});

	it("falls back to the default for values out of range or malformed", () => {
		const s = normalise({ ...SETTINGS, codeLength: 99, codeAlphabet: "abc", redirectStatus: "303", repeatSeconds: -5, timeZone: "Mars/Olympus", qrLevel: "Z", qrScale: Number.NaN, qrMargin: 50, statsMonths: 0 });
		expect(s).toMatchObject({ codeLength: 32, codeAlphabet: SETTINGS.codeAlphabet, redirectStatus: "302", repeatSeconds: 0, timeZone: "UTC", qrLevel: "M", qrScale: 8, qrMargin: 16, statsMonths: 1 });
		expect(normalise({ ...SETTINGS, codeAlphabet: "AABBCCDDEEFFGGHHIIJJ", qrLevel: "q", redirectStatus: "308" })).toMatchObject({ codeAlphabet: "abcdefghij", qrLevel: "Q", redirectStatus: "308" });
	});

	it("reads settings once per invocation, falling back per key when one can't be decoded", async () => {
		const t = await setup({ codeLength: "9" });
		t.ctx.settings.list = async () => {
			throw new Error("undecodable");
		};
		const { link } = await api(t, "links/create", { target: "https://example.org/a" });
		expect(link.code).toHaveLength(9);
	});

	it("knows time zones and calendar days", () => {
		expect(zoneOf(" Europe/London ")).toBe("Europe/London");
		expect(zoneOf("")).toBe("UTC");
		expect(zoneOf(42)).toBe("UTC");
		expect(localDate(new Date("2026-01-01T02:00:00Z"), "America/Los_Angeles")).toBe("2025-12-31");
		expect(localDate(new Date("2026-01-01T02:00:00Z"), "UTC")).toBe("2026-01-01");
		expect(endOfDay("2026-03-29", "Europe/London")).toBe("2026-03-29T22:59:59Z"); // the day the clocks go forward
		expect(endOfDay("2026-01-15", "Australia/Sydney")).toBe("2026-01-15T12:59:59Z");
		expect(endOfDay("2026-01-15", "UTC")).toBe("2026-01-15T23:59:59Z");
	});

	it("counts retention months on the calendar, whatever the day of the month", () => {
		expect(monthsAgo(1, new Date("2026-03-31T12:00:00Z"))).toBe("2026-02");
		expect(monthsAgo(24, new Date("2026-01-31T00:00:00Z"))).toBe("2024-01");
		expect(monthsAgo(1)).toMatch(/^\d{4}-\d{2}$/);
	});
});
