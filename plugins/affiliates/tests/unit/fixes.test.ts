/**
 * Regressions: each test here failed before the fix it names.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { EDITOR, api, awin, click, clickRef, cron, drain, noOverrun, postback, setup, submit } from "./helpers";
import { toMinor } from "../../src/networks";

afterEach(() => {
	vi.useRealTimers();
});

describe("fixes", () => {
	it("editors can't change network accounts, programmes or imports through the admin screens", async () => {
		const t = await setup();
		await awin(t);
		const view = await submit(t, "account:awin", { publisher_id: "9999" }, EDITOR);
		expect(view.toast).toMatchObject({ type: "error" });
		expect(await t.kv.get("account:awin")).toEqual({ publisher_id: "5678" });
		const saved = await submit(t, "save_programme", { name: "Mine", network: "booking", status: "paused" }, EDITOR);
		expect(saved.toast).toMatchObject({ type: "error" });
		expect(t.storage.programmes!.all()).toHaveLength(1);
		const imp = await submit(t, "import", { network: "awin", csv: "id,commission\nX,1\n" }, EDITOR);
		expect(imp.toast).toMatchObject({ type: "error" });
		expect(await t.kv.get("import:queue")).toBeNull();
		const hook = await submit(t, "kit:webhook_add", { url: "https://evil.example/hook", events: "*" }, EDITOR);
		expect(hook.toast).toMatchObject({ type: "error" });
		expect(t.storage.webhooks!.all()).toHaveLength(0);
		noOverrun(t);
	});

	it("a later report that brings the click id still links the conversion to its click", async () => {
		const t = await setup();
		await awin(t);
		const cid = clickRef((await click(t, { to: "https://www.sykescottages.co.uk/x" })).url);
		expect(await postback(t, "network=awin&token=pb-secret-0123456789&id=T1&commission=5")).toMatchObject({ outcome: "added", matched: false });
		expect(await postback(t, `network=awin&token=pb-secret-0123456789&id=T1&commission=5&click=${cid}`)).toMatchObject({ outcome: "updated", matched: true });
		const c = t.storage.conversions!.all()[0]!.data as Record<string, unknown>;
		expect(c).toMatchObject({ clickId: cid, page: "/stay/feathers" });
		expect(c.programmeId).toMatch(/^prg_/);
	});

	it("a stale row whose status can't move doesn't roll back the amounts", async () => {
		const t = await setup();
		await awin(t);
		const pb = (q: string) => postback(t, `network=awin&token=pb-secret-0123456789&id=T1&${q}`);
		await pb("status=approved&commission=12.50");
		await pb("status=declined&commission=0");
		expect(await pb("status=approved&commission=12.50")).toMatchObject({ outcome: "unchanged" });
		expect(t.storage.conversions!.all()[0]!.data).toMatchObject({ status: "declined", commission: 0 });
	});

	it("reads zone-less date-times as UTC, whatever the server's time zone", async () => {
		const tz = process.env.TZ;
		process.env.TZ = "America/New_York";
		try {
			const t = await setup();
			await awin(t);
			await postback(t, "network=awin&token=pb-secret-0123456789&id=T1&commission=5&occurred_at=2026-11-30T22:00:00");
			expect(t.storage.conversions!.all()[0]!.data).toMatchObject({ occurredAt: "2026-11-30T22:00:00.000Z" });
		} finally {
			process.env.TZ = tz;
		}
	});

	it("normalises a currency symbol or junk to an ISO code", async () => {
		const t = await setup();
		await awin(t);
		await postback(t, "network=awin&token=pb-secret-0123456789&id=T1&commission=5&currency=%C2%A3");
		await postback(t, "network=awin&token=pb-secret-0123456789&id=T2&commission=5&currency=12");
		expect(t.storage.conversions!.all().map((c) => (c.data as { currency: string }).currency)).toEqual(["GBP", "GBP"]);
	});

	it("rounds money exactly and refuses absurd amounts", () => {
		expect(toMinor("1.005")).toBe(101);
		expect(toMinor("0.285")).toBe(29);
		expect(toMinor("1.234,56")).toBe(123456);
		expect(toMinor("(3.20)")).toBe(-320);
		expect(toMinor("1e30")).toBeNull();
		expect(toMinor("99999999999999999999")).toBeNull();
	});

	it("filters Pages linking by host, not by any host that ends the same way", async () => {
		const t = await setup();
		await awin(t);
		await t.kv.set("refs:places:p1", [{ programme: "Sykes Cottages", url: "https://www.sykescottages.co.uk/a" }]);
		await t.kv.set("refs:places:p2", [{ programme: "Sykes Cottages", url: "https://notsykescottages.co.uk/a" }]);
		await t.kv.set("refs:places:p3", [{ programme: "Sykes Cottages", url: "https://shop.sykescottages.co.uk/a" }]);
		const res = await api(t, "pages", { host: "SykesCottages.co.uk" });
		expect(res.pages.map((p: { entry: string }) => p.entry)).toEqual(["places:p1", "places:p3"]);
	});

	it("retention keeps up with more than 50 clicks a day", async () => {
		const t = await setup();
		const old = new Date(Date.now() - 500 * 86_400_000).toISOString().slice(0, 10);
		await t.ctx.storage.clicks.putMany(Array.from({ length: 260 }, (_, i) => ({ id: `c${i}`, data: { programmeId: "p", linkId: null, page: null, device: null, country: null, day: old, at: `${old}T00:00:00Z` } })));
		await cron(t, "daily");
		for (let i = 0; i < 5; i++) await cron(t, "minute");
		expect(t.storage.clicks!.all()).toHaveLength(0);
		noOverrun(t);
	});

	it("health checks reach links beyond the first 50", async () => {
		const seen: string[] = [];
		const t = await setup({}, { fetch: (url) => (seen.push(url), new Response(null, { status: 200 })) });
		await awin(t);
		const now = new Date().toISOString();
		await t.ctx.storage.links.putMany(Array.from({ length: 60 }, (_, i) => ({ id: `lnk_l${String(i).padStart(2, "0")}`, data: { slug: `l${i}`, programmeId: "p", name: null, destination: `https://www.sykescottages.co.uk/${i}`, retiredAt: null, createdAt: `2026-01-01T00:00:${String(i).padStart(2, "0")}Z`, health: i < 50 ? { status: 200, at: now } : null } })));
		for (let i = 0; i < 4; i++) await cron(t, "daily");
		expect(seen.some((u) => u.endsWith("/55"))).toBe(true);
		noOverrun(t);
	});

	it("a HEAD-refusing merchant isn't reported broken", async () => {
		const t = await setup({}, { fetch: (_url, init) => new Response(null, { status: init?.method === "HEAD" ? 405 : 200 }) });
		await awin(t);
		await api(t, "links/create", { destination: "https://www.sykescottages.co.uk/x", slug: "x-link" });
		await cron(t, "daily");
		expect((t.storage.links!.all()[0]!.data as { health: { status: number } }).health.status).toBe(200);
	});

	it("one failing background task doesn't stop the others", async () => {
		const t = await setup();
		await awin(t);
		await submit(t, "import", { network: "awin", csv: "id,commission\nA,1\n" });
		await submit(t, "kit:webhook_add", { url: "https://hooks.example/x", events: "*" });
		t.ctx.storage.conversions.get = async () => {
			throw new Error("storage down");
		};
		const sent: string[] = [];
		t.ctx.http = { fetch: async (u: string) => (sent.push(u), new Response("ok")) };
		await t.ctx.storage.deliveries.put("whd_1", { endpointId: "e", url: "https://hooks.example/x", event: "affiliates.link.created", body: "{}", status: "pending", attempts: 0, nextAt: new Date(0).toISOString(), lastStatus: null, createdAt: new Date().toISOString() });
		await cron(t, "minute");
		expect(sent).toContain("https://hooks.example/x");
	});

	it("says when a CSV is longer than one import takes", async () => {
		const t = await setup({ callBudget: 10000 });
		await awin(t);
		const csv = `id,commission\n${Array.from({ length: 5003 }, (_, i) => `R${i},1`).join("\n")}\n`;
		await submit(t, "import", { network: "awin", csv });
		await drain(t, 30);
		const run = t.storage.imports!.all()[0]!.data as { problems: string[]; added: number };
		expect(run.added).toBe(5000);
		expect(run.problems.join(" ")).toContain("5000");
		// Five thousand rows under coverage, beside every other package's tests, can outlast the 5-second default on CI.
	}, 20_000);

	it("reads uppercase click ids", async () => {
		const t = await setup();
		await awin(t);
		const cid = clickRef((await click(t, { to: "https://www.sykescottages.co.uk/x" })).url);
		expect(await postback(t, `network=awin&token=pb-secret-0123456789&id=T1&commission=5&click=${cid.toUpperCase()}`)).toMatchObject({ matched: true });
	});

});
