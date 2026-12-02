import { createTestContext, readManifest } from "@cherwell/emdash-kit/testing";
import { describe, expect, it } from "vitest";

import { SETTINGS, settings } from "../../src/model";
import { dir } from "./helpers";

const load = (values: Record<string, unknown>) => settings(createTestContext({ dir, settings: values }).ctx);

describe("settings", () => {
	it("default to the manifest's defaults, so existing installs don't change", async () => {
		const schema = readManifest(dir).admin.settingsSchema as Record<string, { type: string; default?: unknown }>;
		for (const [key, field] of Object.entries(schema)) {
			expect(key in SETTINGS, key).toBe(true);
			if (field.type !== "secret") expect(SETTINGS[key as keyof typeof SETTINGS], key).toEqual(field.default);
		}
		expect(Object.keys(SETTINGS).sort()).toEqual(Object.keys(schema).sort());
		expect(await load({})).toEqual(SETTINGS);
	});

	it("hold stored values to their ranges and shapes", async () => {
		const s = await load({ clickDays: 5, auditDays: 99999, syncDays: 0, healthDays: 1000, deliveryDays: -3, currency: "eur", prefix: "out/links", dateOrder: "dmy" });
		expect(s).toMatchObject({ clickDays: 30, auditDays: 3650, syncDays: 1, healthDays: 90, deliveryDays: 1, currency: "EUR", prefix: "/out/links/", dateOrder: "dmy" });
		const bad = await load({ currency: "pounds", prefix: "https://evil.example/", dateOrder: "ymd", clickDays: "lots" });
		expect(bad).toMatchObject({ currency: "GBP", prefix: "/go/", dateOrder: "mdy", clickDays: 400 });
		expect((await load({ prefix: "/go" })).prefix).toBe("/go/");
		expect((await load({ healthDays: "14" })).healthDays).toBe(14);
	});

	it("health checks follow healthDays, and webhook records deliveryDays", async () => {
		const { setup, cron } = await import("./helpers");
		const seen: string[] = [];
		const t = await setup({ healthDays: 30 }, { fetch: (u) => (seen.push(u), new Response(null, { status: 200 })) });
		const tenDaysAgo = new Date(Date.now() - 10 * 86_400_000).toISOString();
		await t.ctx.storage.links.put("lnk_a", { slug: "a", programmeId: "p", name: null, destination: "https://a.example/", retiredAt: null, createdAt: "2026-01-01", health: { status: 200, at: tenDaysAgo } });
		await t.ctx.storage.deliveries.put("whd_old", { endpointId: "e", url: "https://h.example/", event: "x", body: "{}", status: "delivered", attempts: 1, nextAt: tenDaysAgo, lastStatus: 200, createdAt: tenDaysAgo });
		await cron(t, "daily");
		expect(seen).toEqual([]);
		expect(t.storage.deliveries!.all()).toHaveLength(1);
		const short = await setup({ healthDays: 7, deliveryDays: 5, healthChecks: false }, { fetch: (u) => (seen.push(u), new Response(null, { status: 200 })) });
		await short.ctx.storage.deliveries.put("whd_old", { endpointId: "e", url: "https://h.example/", event: "x", body: "{}", status: "delivered", attempts: 1, nextAt: tenDaysAgo, lastStatus: 200, createdAt: tenDaysAgo });
		await short.ctx.storage.links.put("lnk_a", { slug: "a", programmeId: "p", name: null, destination: "https://a.example/", retiredAt: null, createdAt: "2026-01-01", health: { status: 200, at: tenDaysAgo } });
		await cron(short, "daily");
		expect(seen).toEqual([]);
		expect(short.storage.deliveries!.all()).toHaveLength(0);
	});
});
