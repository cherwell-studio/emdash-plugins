/**
 * Placement and traffic-source tracking, the daily totals, conversion attribution, reports, comparisons and
 * CSV exports.
 */
import { callRoute } from "@cherwell/emdash-kit/testing";
import { validateBlockResponse } from "@cherwell/emdash-kit";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EDITOR, KEY, POSTBACK, api, awin, click, clickRef, cron, noOverrun, page, plugin, postback, setup, submit, text } from "./helpers";
import { campaignOf, change, periodOf, previousOf, rollupConversions } from "../../src/report";

afterEach(() => {
	vi.useRealTimers();
});

const today = () => new Date().toISOString().slice(0, 10);
const pb = (q: string) => `network=awin&token=${POSTBACK}&${q}`;
const go = (t: Awaited<ReturnType<typeof setup>>, visitor: Record<string, unknown>, target: Record<string, unknown> = { to: "https://www.sykescottages.co.uk/x" }) =>
	click(t, { ...target, visitor: { human: true, page: "/stay/feathers", country: "GB", device: "mobile", ...visitor } });

describe("placement and source on a click", () => {
	it("records the placement and channel, drops a bad placement, and never sends either to the merchant", async () => {
		const t = await setup();
		await awin(t);
		t.calls.reset();
		const res = await go(t, { placement: "hero", referrer: "www.google.co.uk" });
		expect(t.calls.count).toBeLessThanOrEqual(28);
		expect(res.url).not.toContain("hero");
		expect(res.url).not.toContain("google");
		await go(t, { placement: "Not Valid!", internal: true });
		await go(t, { utm: { source: " newsletter ", medium: "email", campaign: "spring" } });
		await go(t, { referrer: "visitengland.com" });
		await go(t, {});
		const byId = Object.fromEntries(t.storage.clicks!.all().map((c) => [c.id, c.data as Record<string, unknown>]));
		expect(byId[clickRef(res.url)]).toMatchObject({ placement: "hero", channel: "search", referrer: "google.co.uk", utm: null });
		const all = Object.values(byId);
		expect(all.map((c) => [c.placement, c.channel])).toEqual([
			["hero", "search"],
			[null, "internal"],
			[null, "campaign"],
			[null, "referral"],
			[null, "direct"],
		]);
		expect(all[2]).toMatchObject({ utm: { source: "newsletter", medium: "email", campaign: "spring" } });
		const day = (await t.kv.get(`day:${today()}`)) as { clicks: number; by: Record<string, Record<string, number>> };
		expect(day.clicks).toBe(5);
		expect(day.by.placement).toEqual({ hero: 1 });
		expect(day.by.channel).toEqual({ search: 1, internal: 1, campaign: 1, referral: 1, direct: 1 });
		expect(day.by.campaign).toEqual({ "newsletter / spring": 1 });
		noOverrun(t);
	});

	it("uses the site's own source rules and its own host", async () => {
		const t = await setup({ sourceHosts: "visitengland.com=social" });
		await awin(t);
		await go(t, { referrer: "visitengland.com" });
		await go(t, { referrer: "example.com" });
		expect(t.storage.clicks!.all().map((c) => (c.data as { channel: string }).channel)).toEqual(["social", "internal"]);
	});

	it("counts a managed link's clicks by link, and caps distinct placements a day", async () => {
		const t = await setup();
		await awin(t);
		await api(t, "links/create", { destination: "https://www.sykescottages.co.uk/x", slug: "x-link" });
		await go(t, { placement: "sidebar" }, { slug: "x-link" });
		const key = `day:${today()}`;
		const day = (await t.kv.get(key)) as { by: Record<string, Record<string, number>> };
		expect(day.by.link).toEqual({ "lnk_x-link": 1 });
		await t.kv.set(key, { ...day, by: { ...day.by, placement: Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`p${i}`, 1])) } });
		await go(t, { placement: "one-more" });
		expect(((await t.kv.get(key)) as { by: { placement: Record<string, number> } }).by.placement["one-more"]).toBeUndefined();
	});

	it("refuses only input it can't read at all", async () => {
		const t = await setup();
		await awin(t);
		expect(await go(t, { placement: "x".repeat(201) })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(await go(t, { placement: "x".repeat(60) })).toMatchObject({ ok: true, tracked: true });
		expect((t.storage.clicks!.all()[0]!.data as { placement: unknown }).placement).toBeNull();
	});
});

describe("conversion attribution", () => {
	it("gives a conversion its click's page, placement, channel, link and campaign, even when the click id comes later", async () => {
		const t = await setup();
		await awin(t);
		await api(t, "links/create", { destination: "https://www.sykescottages.co.uk/x", slug: "x-link" });
		const cid = clickRef((await go(t, { placement: "hero", utm: { source: "newsletter", campaign: "spring" } }, { slug: "x-link" })).url);
		// Reported first without the click id, then again with it.
		expect(await postback(t, pb("id=T1&commission=10&amount=200&occurred_at=2026-11-10T10:00:00Z"))).toMatchObject({ outcome: "added", matched: false });
		expect(await postback(t, pb(`id=T1&click=${cid}&commission=10&amount=200&occurred_at=2026-11-10T10:00:00Z`))).toMatchObject({ outcome: "updated", matched: true });
		const conv = t.storage.conversions!.all()[0]!.data as Record<string, unknown>;
		expect(conv).toMatchObject({ clickId: cid, page: "/stay/feathers", linkId: "lnk_x-link", placement: "hero", channel: "campaign", utm: { source: "newsletter", campaign: "spring" }, rolled: 1 });
		const agg = (await t.kv.get("conv:2026-11-10")) as { total: Record<string, unknown>; by: Record<string, Record<string, Record<string, { count: number; commission: number }>>> };
		expect(agg.total.GBP).toEqual({ count: 1, commission: 1000, approved: 0, amount: 20000, sales: 1 });
		expect(agg.by.placement).toEqual({ hero: { GBP: expect.objectContaining({ count: 1, commission: 1000 }) }, _: { GBP: expect.objectContaining({ count: 0, commission: 0 }) } });
		expect(agg.by.channel!.campaign!.GBP).toMatchObject({ count: 1 });
		expect(agg.by.link!["lnk_x-link"]!.GBP).toMatchObject({ count: 1 });
		expect(agg.by.campaign!["newsletter / spring"]!.GBP).toMatchObject({ count: 1 });
		// A status change moves the approved total; a decline takes it all out; the attribution stays.
		await postback(t, pb("id=T1&status=approved&commission=10&amount=200"));
		expect(((await t.kv.get("conv:2026-11-10")) as any).by.placement.hero.GBP).toMatchObject({ count: 1, approved: 1000 });
		await postback(t, pb("id=T1&status=declined&commission=0&amount=200"));
		expect(((await t.kv.get("conv:2026-11-10")) as any).by.placement.hero.GBP).toMatchObject({ count: 0, commission: 0, approved: 0, amount: 0, sales: 0 });
		expect(t.storage.conversions!.all()[0]!.data).toMatchObject({ placement: "hero", status: "declined" });
		noOverrun(t);
	});

	it("re-reads a conversion changed under it, and gives up after a second clash", async () => {
		const t = await setup();
		await awin(t);
		await postback(t, pb("id=T1&commission=10&occurred_at=2026-11-10T10:00:00Z"));
		const real = t.ctx.storage.conversions.compareAndSet.bind(t.ctx.storage.conversions);
		let clashes = 1;
		t.ctx.storage.conversions.compareAndSet = async (...a: unknown[]) => (clashes-- > 0 ? { applied: false } : real(...(a as [string, string | null, unknown])));
		expect(await postback(t, pb("id=T1&commission=12&occurred_at=2026-11-10T10:00:00Z"))).toMatchObject({ outcome: "updated" });
		expect(((await t.kv.get("conv:2026-11-10")) as any).total.GBP.commission).toBe(1200);
		t.ctx.storage.conversions.compareAndSet = async () => ({ applied: false });
		expect(await postback(t, pb("id=T1&commission=15"))).toEqual({ ok: false, error: "INVALID_INPUT" });
		// Concurrent totals writes that keep losing give up after three tries rather than spin.
		t.ctx.storage.conversions.compareAndSet = real;
		t.ctx.kv.compareAndSet = async () => ({ applied: false });
		expect(await postback(t, pb("id=T2&commission=1"))).toMatchObject({ outcome: "added" });
	});

	it("counts conversions stored before 1.1 into the totals once, a page per run, whatever changes meanwhile", async () => {
		const t = await setup();
		await awin(t);
		const old = (i: number, extra: Record<string, unknown> = {}) => ({ network: "awin", externalId: `O${i}`, programmeId: null, clickId: null, page: "/old", status: "approved", amount: 1000, commission: 100, currency: "GBP", occurredAt: `2026-10-0${1 + (i % 3)}T00:00:00Z`, importId: null, updatedAt: "2026-10-05T00:00:00Z", ...extra });
		for (let i = 0; i < 30; i++) await t.ctx.storage.conversions.put(`cnv_old_${i}`, old(i));
		await t.ctx.storage.conversions.put("cnv_old_legacy", { ...old(99), updatedAt: undefined });
		await t.ctx.storage.conversions.put("cnv_old_declined", old(98, { status: "declined" }));
		await t.kv.set("kit:schemaVersion", 0);
		expect((await api(t, "report", { from: "2026-10-01", to: "2026-10-31" })).rebuilding).toBe(true);
		// One of them is updated by a postback while the migration runs: counted by the postback, skipped by the migration.
		await t.ctx.storage.conversions.put(`cnv_awin_x`, old(50, { externalId: "T9" }));
		for (let i = 0; i < 10 && ((await t.kv.get<number>("kit:schemaVersion")) ?? 0) < 1; i++) {
			await cron(t, "minute");
			if (i === 0) await postback(t, pb("id=T9&commission=2&status=approved&occurred_at=2026-10-02T00:00:00Z"));
		}
		expect(await t.kv.get("kit:schemaVersion")).toBe(1);
		expect(await t.kv.get("rollup:cursor")).toBeNull();
		const rep = await api(t, "report", { from: "2026-10-01", to: "2026-10-31" });
		expect(rep.rebuilding).toBe(false);
		// 30 old + the legacy one; T9 stays as stored (a new conversion of its own); the declined one counts nothing.
		expect(rep.totals.earnings.GBP.commission).toBe(31 * 100 + 100 + 200);
		expect(rep.totals.conversions).toBe(33);
		noOverrun(t);
	});

	it("the migration starts over after a cursor the store refuses, and stops at the budget", async () => {
		const t = await setup();
		await t.kv.set("rollup:cursor", "not-a-cursor");
		expect(await rollupConversions(t.ctx)).toBe(false);
		expect(await t.kv.get("rollup:cursor")).toBeNull();
		for (let i = 0; i < 5; i++) await t.ctx.storage.conversions.put(`c${i}`, { network: "awin", externalId: `X${i}`, programmeId: null, clickId: null, page: null, status: "pending", amount: 0, commission: 1, currency: "GBP", occurredAt: "2026-10-01T00:00:00Z", importId: null, updatedAt: "" });
		const { budgeted } = await import("@cherwell/emdash-kit");
		const tight = budgeted(t.ctx, "tight", 14);
		expect(await rollupConversions(tight)).toBe(false);
		expect(await rollupConversions(t.ctx)).toBe(true);
		expect(((await t.kv.get("conv:2026-10-01")) as any).total.GBP.count).toBe(5);
	});
});

describe("reports", () => {
	async function seeded() {
		const t = await setup();
		const id = await awin(t);
		const d = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
		// This period: 10 clicks; the previous 7 days: 4.
		await t.kv.set(`day:${d(1)}`, { clicks: 10, byProgramme: { [id]: 10 }, byPage: { "/a": 6 }, by: { placement: { hero: 7, inline: 3 }, channel: { search: 8, direct: 2 }, link: {}, campaign: {} } });
		await t.kv.set(`day:${d(9)}`, { clicks: 4, byProgramme: { [id]: 4, prg_gone: 0 }, byPage: { "/a": 4 } });
		const money = (count: number, commission: number, amount: number, sales: number) => ({ GBP: { count, commission, approved: commission, amount, sales } });
		await t.kv.set(`conv:${d(1)}`, { total: { ...money(2, 3000, 40000, 2), EUR: { count: 1, commission: 500, approved: 0, amount: 0, sales: 0 } }, by: { programme: { [id]: money(2, 3000, 40000, 2) }, placement: { hero: money(2, 3000, 40000, 2) }, channel: { search: money(2, 3000, 40000, 2) }, network: { awin: money(2, 3000, 40000, 2) } } });
		await t.kv.set(`conv:${d(9)}`, { total: money(1, 1000, 0, 0), by: { programme: { [id]: money(1, 1000, 0, 0) } } });
		return { t, id };
	}

	it("gives totals, rates, EPC, AOV and the change on the previous period, per currency", async () => {
		const { t, id } = await seeded();
		t.calls.reset();
		const r = await api(t, "report", { days: 7, top: 5 }, EDITOR);
		expect(t.calls.count).toBeLessThanOrEqual(28);
		expect(r).toMatchObject({ ok: true, days: 7, clicks: 10, rebuilding: false });
		expect(r.totals).toMatchObject({ clicks: 10, conversions: 3, conversionRate: 0.3 });
		expect(r.totals.earnings.GBP).toEqual({ count: 2, commission: 3000, approved: 3000, amount: 40000, epc: 300, aov: 20000 });
		expect(r.totals.earnings.EUR).toMatchObject({ commission: 500, epc: 50, aov: null });
		expect(r.previous).toMatchObject({ clicks: 4, conversions: 1 });
		expect(r.change).toEqual({ clicks: 150, conversions: 200, commission: { GBP: 200, EUR: null } });
		expect(r.daily).toHaveLength(7);
		expect(r.breakdowns.placement.map((x: { key: string; clicks: number }) => [x.key, x.clicks])).toEqual([
			["hero", 7],
			["inline", 3],
		]);
		expect(r.breakdowns.placement[0].earnings.GBP).toMatchObject({ commission: 3000, epc: 429 });
		expect(r.breakdowns.page.map((x: { key: string; label: string | null }) => [x.key, x.label])).toEqual([
			["/a", "/a"],
			["_", null],
		]);
		expect(r.breakdowns.programme[0]).toMatchObject({ key: id, label: "Sykes Cottages", clicksChange: 150, previous: { clicks: 4, conversions: 1, commission: { GBP: 1000 } } });
		expect(r.breakdowns.network[0]).toMatchObject({ key: "awin", label: "Awin", clicks: 10 });
		expect(r.breakdowns.channel.map((x: { key: string }) => x.key)).toEqual(["search", "direct"]);
		const older = await api(t, "report", { days: 30 });
		// The 1.0 shape is still there; clicks recorded before 1.1 count as "nothing recorded".
		expect(older.programmes[0]).toMatchObject({ name: "Sykes Cottages", clicks: 14, earnings: { GBP: { count: 3, commission: 4000, approved: 4000 } } });
		expect(older.pages).toEqual([{ page: "/a", clicks: 10, earnings: {} }]);
		expect(older.breakdowns.placement.find((x: { key: string }) => x.key === "_").clicks).toBe(4);
		expect(older.breakdowns.network.map((x: { key: string }) => x.key)).toEqual(["awin"]);
		expect(older.change.clicks).toBeNull();
		noOverrun(t);
	});

	it("takes from–to dates, at most 400 days, and refuses dates that aren't dates", async () => {
		const { t } = await seeded();
		expect(await api(t, "report", { from: "yesterday" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(await api(t, "report", { top: 0 })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		const r = await api(t, "report", { from: "2020-01-01", to: "2026-01-31" });
		expect(r).toMatchObject({ from: "2024-12-28", to: "2026-01-31", days: 400 });
		expect(periodOf({ from: "2026-02-01", to: "2026-01-01" }, "2026-03-31")).toEqual({ from: "2026-03-02", to: "2026-03-31", days: 30 });
		expect(periodOf({ days: 0 }, "2026-03-31").days).toBe(30);
		expect(periodOf({ from: "2026-02-30", to: "2026-03-01" }, "2026-03-31").days).toBe(30);
		expect(periodOf({ from: "2026-13-45", to: "2026-03-01" }, "2026-03-31").days).toBe(30);
		expect(previousOf({ from: "2026-03-01", to: "2026-03-07", days: 7 })).toEqual({ from: "2026-02-22", to: "2026-02-28", days: 7 });
		expect(change(5, 0)).toBeNull();
		expect(change(5, -10)).toBe(150);
		expect(campaignOf(null)).toBeNull();
		expect(campaignOf({ source: null, medium: "email", campaign: null })).toBe("email");
	});

	it("shows the Performance screen with each breakdown, within Block Kit's limits and the call budget", async () => {
		const { t } = await seeded();
		const channel = text(await submit(t, "period", { days: "7", by: "channel" }));
		expect(channel).toContain("Search");
		expect(channel).toContain("Direct or unknown");
		expect(channel).toContain("+150%");
		expect(channel).toContain("EPC");
		expect(text(await submit(t, "period", { days: "30", by: "placement" }))).toContain("No placement");
		expect(text(await submit(t, "period", { days: "7", by: "day" }))).toContain("Conversions");
		// Editors see the report but not the export links.
		expect(text(await page(t, "/report", EDITOR))).not.toContain("/export?t=");
		expect(text(await page(t, "/report"))).toContain("/export?t=");
		const big = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`/page-${i}`, 1]));
		for (let i = 2; i < 365; i += 1) await t.kv.set(`day:${new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10)}`, { clicks: 300, byProgramme: { x: 300 }, byPage: big });
		for (const by of ["programme", "network", "page", "placement", "channel", "link", "campaign", "day"]) {
			t.calls.reset();
			const view = await submit(t, "period", { days: "365", by }, EDITOR);
			expect(t.calls.count).toBeLessThanOrEqual(28);
			expect(validateBlockResponse(view, {}).errors).toEqual([]);
			expect(text(view)).not.toContain("Something went wrong");
		}
		noOverrun(t);
	});

	it("says while older conversions are still being counted", async () => {
		const t = await setup();
		await awin(t);
		await go(t, {});
		await t.kv.set("kit:schemaVersion", 0);
		expect(text(await page(t, "/report"))).toContain("still being added");
	});
});

describe("CSV exports", () => {
	const download = (t: Awaited<ReturnType<typeof setup>>, url: string) => callRoute(t, plugin, "export", { t: new URL(url).searchParams.get("t") }, { method: "GET", url });
	const disposition = (res: { headers: Array<[string, string]> }) => res.headers.find(([k]) => k === "content-disposition")?.[1] ?? "";

	it("gives administrators a signed link; clicks come as totals by day and dimension, conversions one per row", async () => {
		const t = await setup();
		await awin(t);
		const cid = clickRef((await go(t, { placement: "hero", referrer: "bing.com" })).url);
		await postback(t, pb(`id=T1&click=${cid}&commission=10.50&amount=200&occurred_at=${today()}T09:00:00Z`));
		await postback(t, pb("id=T2&commission=-1&occurred_at=2020-01-01T00:00:00Z"));
		expect(await api(t, "export/link", { kind: "clicks" }, EDITOR)).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await api(t, "export/link", { kind: "visitors" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		const link = await api(t, "export/link", { kind: "clicks", days: 7 });
		expect(link).toMatchObject({ ok: true, url: expect.stringContaining("/_emdash/api/plugins/affiliates/export?t="), expiresIn: 600 });
		t.calls.reset();
		const clicks = await download(t, link.url);
		expect(t.calls.count).toBeLessThanOrEqual(28);
		expect(clicks.status).toBe(200);
		expect(disposition(clicks)).toContain(`affiliate-clicks-${link.from}-to-${link.to}.csv`);
		const csv = clicks.body.value as string;
		expect(csv.split("\r\n")[0]).toBe("day,dimension,value,clicks");
		expect(csv).toContain(`${today()},total,,1`);
		expect(csv).toContain(`${today()},placement,hero,1`);
		expect(csv).toContain(`${today()},channel,search,1`);
		expect(csv).not.toContain(cid);
		const conv = await download(t, (await api(t, "export/link", { kind: "conversions", from: "2026-01-01", to: today() })).url);
		const lines = (conv.body.value as string).trim().split("\r\n");
		expect(lines).toHaveLength(2);
		expect(lines[1]).toContain(",T1,Sykes Cottages,pending,200.00,10.50,GBP,/stay/feathers,hero,search,");
		expect(disposition(conv)).not.toContain("partial");
		noOverrun(t);
	});

	it("refuses a link that's expired, forged or for something else", async () => {
		const t = await setup();
		await awin(t);
		const link = (await api(t, "export/link", { kind: "clicks" })).url as string;
		expect((await download(t, `${link}x`)).status).toBe(403);
		expect((await callRoute(t, plugin, "export", {}, { method: "GET", url: "https://example.com/_emdash/api/plugins/affiliates/export" })).status).toBe(403);
		const { signLink } = await import("@cherwell/emdash-kit");
		const other = await signLink(t.ctx, "affiliates-export", "not json", 600);
		expect((await callRoute(t, plugin, "export", { t: other }, { method: "GET" })).status).toBe(403);
		vi.useFakeTimers();
		vi.setSystemTime(Date.now() + 11 * 60_000);
		expect((await download(t, link)).status).toBe(403);
	});

	it("marks a conversions file partial when the period holds more than one download takes", async () => {
		const t = await setup();
		await awin(t);
		await t.ctx.storage.conversions.putMany(Array.from({ length: 2101 }, (_, i) => ({ id: `c${i}`, data: { network: "awin", externalId: `X${i}`, programmeId: null, clickId: null, page: null, status: "pending", amount: 0, commission: 1, currency: "GBP", occurredAt: `2026-10-01T00:${String(i % 60).padStart(2, "0")}:00Z`, importId: null, updatedAt: "" } })));
		const res = await download(t, (await api(t, "export/link", { kind: "conversions", from: "2026-10-01", to: "2026-10-01" })).url);
		expect(disposition(res)).toContain("-partial.csv");
		expect((res.body.value as string).trim().split("\r\n").length).toBeGreaterThan(1500);
		noOverrun(t);
	});
});

describe("MCP", () => {
	it("offers the report with dates and the export link", () => {
		const tools = plugin.mcp!.tools as Record<string, { route: string; destructive: boolean }>;
		expect(tools.affiliate_export_link).toMatchObject({ route: "export/link", destructive: false });
		expect(plugin.routes!["export/link"]).toBeDefined();
	});

	it("previews decoration with a placement", async () => {
		const t = await setup();
		await awin(t);
		const res = await api(t, "links/decorate", { urls: ["https://sykescottages.co.uk/a"], placement: "hero" });
		expect(res.links[0]).toMatchObject({ href: `/go/u?to=${encodeURIComponent("https://sykescottages.co.uk/a")}&pl=hero`, placement: "hero" });
	});

	it("keeps the server key check on clicks with source data", async () => {
		const t = await setup();
		await awin(t);
		expect(await callRoute(t, plugin, "click", { to: "https://sykescottages.co.uk/", visitor: { human: true, placement: "hero" } }, { headers: { "x-server-key": `${KEY}x` } })).toEqual({ ok: false, error: "FORBIDDEN" });
	});
});
