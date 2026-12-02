/**
 * Opportunities, the content scan, the editor panel, the weekly summary and alerts, and the reporting
 * currency.
 */
import { callRoute, runHook } from "@cherwell/emdash-kit/testing";
import { validateBlockResponse } from "@cherwell/emdash-kit";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ADMIN, EDITOR, POSTBACK, action, api, awin, click, clickRef, cron, noOverrun, page, plugin, postback, setup, submit, text } from "./helpers";
import { alertsFrom, recipientsOf, scheduleSummary, summaryHtml, summaryText } from "../../src/alerts";
import { convert, parseRates } from "../../src/currency";
import { outboundOf } from "../../src/core";
import { ignoreRules, ignored, rank, scanOnUpgrade, siteOf, startScan, workScan } from "../../src/opportunities";
import { settings } from "../../src/model";
import { strings } from "../../src/strings";
import { translator } from "@cherwell/emdash-kit";

afterEach(() => {
	vi.useRealTimers();
});

const save = (t: Awaited<ReturnType<typeof setup>>, id: string, content: Record<string, unknown>, collection = "places") => runHook(t, plugin, "content:afterSave", { collection, id, content });
const DAY = 86_400_000;
const iso = (offset: number) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);

describe("opportunities, pure", () => {
	it("groups hosts into sites and leaves out hosts that never pay", () => {
		expect([siteOf("secure.booking.com"), siteOf("shop.example.co.uk"), siteOf("example.com"), siteOf("a.b.example.io")]).toEqual(["booking.com", "example.co.uk", "example.com", "example.io"]);
		expect(ignoreRules("https://www.Foo.example/path\nbar.*, nodot\n")).toEqual(["foo.example", "bar.*"]);
		expect(ignored("www.google.co.uk".replace("www.", ""))).toBe(true);
		expect(ignored("en.wikipedia.org")).toBe(true);
		expect(ignored("www.gov.uk")).toBe(true);
		expect(ignored("www.awin1.com")).toBe(true);
		expect(ignored("example.com", [], ["example.com"])).toBe(true);
		expect(ignored("bar.co.uk", ["bar.*"])).toBe(true);
		expect(ignored("sykescottages.co.uk")).toBe(false);
		expect(outboundOf(["https://example.com/a", "https://www.example.com/b", "mailto:x@y", "https://shop.example/a", "https://shop.example/a", "ftp://x.example/"], ["example.com"])).toEqual(["https://shop.example/a"]);
		expect(outboundOf(Array.from({ length: 70 }, (_, i) => `https://s${i}.example/`), [])).toHaveLength(60);
	});

	it("ranks by links then pages, and flags a programme that isn't tracking", () => {
		const config = {
			prefix: "/go/",
			disclosure: "",
			links: [],
			programmes: [
				{ id: "p1", name: "Sykes", network: "awin", hosts: ["sykescottages.co.uk"], autoLink: true, active: true },
				{ id: "p2", name: "Old deal", network: "direct", hosts: ["oldshop.example"], autoLink: true, active: false },
				{ id: "p3", name: "Managed", network: "tracked", hosts: ["expedia.co.uk"], autoLink: false, active: true },
				{ id: "p4", name: "Ended", network: "direct", hosts: ["ended.example"], autoLink: true, active: false },
				{ id: "p5", name: "Later", network: "direct", hosts: ["later.example"], autoLink: true, active: false },
			],
		};
		const prog = (status: "active" | "paused", over: Record<string, unknown> = {}) => ({ name: "", network: "direct", hosts: [], params: {}, autoLink: true, status, starts: null, ends: null, terms: null, organisationId: null, createdAt: "", updatedAt: "", ...over });
		const progs = [
			{ id: "p1", data: prog("active") },
			{ id: "p2", data: prog("paused") },
			{ id: "p3", data: prog("active") },
			{ id: "p4", data: prog("active", { ends: "2020-01-01" }) },
			{ id: "p5", data: prog("active", { starts: "2999-01-01" }) },
		];
		const out = rank(
			[
				{ entry: "places:1", urls: ["https://www.sykescottages.co.uk/x", "https://shop.example/a", "https://oldshop.example/", "https://www.expedia.co.uk/h", "https://ended.example/", "https://later.example/"] },
				{ entry: "places:2", urls: ["https://shop.example/b", "https://www.shop.example/c", "https://bbc.co.uk/news", "nonsense"] },
				{ entry: "places:3", urls: ["https://shop.example/d", "https://cafe.example/"] },
				{ entry: "places:4", urls: ["https://shop.example/e"] },
			],
			config,
			progs,
		);
		expect(out.map((o) => [o.site, o.links, o.pages, o.programme?.status ?? null])).toEqual([
			["shop.example", 5, 4, null],
			["cafe.example", 1, 1, null],
			["ended.example", 1, 1, "ended"],
			["expedia.co.uk", 1, 1, "managed"],
			["later.example", 1, 1, "scheduled"],
			["oldshop.example", 1, 1, "paused"],
		]);
		expect(out[0]!.hosts).toEqual(["shop.example"]);
		expect(out[0]!.examples).toHaveLength(3);
	});
});

describe("opportunities through the plugin", () => {
	it("notes outbound links on save, lists the unearning merchants and forgets deleted entries", async () => {
		const t = await setup({ opportunityIgnore: "ignored.example" });
		const id = await awin(t);
		t.calls.reset();
		await save(t, "p1", { body: [{ markDefs: [{ href: "https://www.sykescottages.co.uk/c" }, { href: "https://www.cottages.com/x" }, { href: "https://example.com/own" }, { href: "https://ignored.example/" }] }] });
		expect(t.calls.count).toBeLessThanOrEqual(28);
		await save(t, "p2", { website: "https://cottages.com/y", other: "https://www.cottages.com/x" });
		expect(await t.kv.get("out:places:p1")).toMatchObject({ urls: ["https://www.sykescottages.co.uk/c", "https://www.cottages.com/x", "https://ignored.example/"] });
		t.calls.reset();
		const res = await api(t, "opportunities", {}, EDITOR);
		expect(t.calls.count).toBeLessThanOrEqual(28);
		expect(res.opportunities).toEqual([{ site: "cottages.com", hosts: ["cottages.com"], links: 3, pages: 2, examples: [{ entry: "places:p1", url: "https://www.cottages.com/x" }, { entry: "places:p2", url: "https://cottages.com/y" }], programme: null }]);
		expect(res).toMatchObject({ total: 1, entries: 2, scan: null });
		expect((await api(t, "opportunities", { limit: 0 })).ok).toBe(false);
		// Pause the programme: Sykes is an opportunity again, flagged.
		await api(t, "programmes/save", { id, name: "Sykes Cottages", network: "awin", status: "paused" });
		const paused = (await api(t, "opportunities", {})).opportunities.find((o: { site: string }) => o.site === "sykescottages.co.uk");
		expect(paused.programme).toMatchObject({ id, name: "Sykes Cottages", status: "paused" });
		const screen = text(await page(t, "/opportunities", EDITOR));
		expect(screen).toContain("cottages.com");
		expect(screen).toContain("Sykes Cottages: paused");
		expect(screen).not.toContain("Scan published content");
		await save(t, "p2", { website: "nothing" });
		expect(await t.kv.get("out:places:p2")).toBeNull();
		await runHook(t, plugin, "content:afterDelete", { collection: "places", id: "p1", permanent: true });
		expect(await t.kv.get("out:places:p1")).toBeNull();
		expect(text(await page(t, "/opportunities"))).toContain("Nothing yet");
		noOverrun(t);
	});

	it("scans published entries in budgeted batches, a page a minute", async () => {
		const posts = Array.from({ length: 30 }, (_, i) => ({ id: `post${i}`, data: { body: [{ markDefs: [{ href: `https://shop${i % 3}.example/p${i}` }] }] } }));
		const t = await setup({}, { schema: true, content: { posts, events: [{ id: "e1", data: { url: "https://tickets.example/e1" } }, { id: "e2", data: {} }] } });
		await awin(t);
		expect(await api(t, "opportunities/scan", {}, EDITOR)).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await api(t, "opportunities/scan", {})).toEqual({ ok: true, collections: ["posts", "events"] });
		expect(text(await page(t, "/opportunities"))).toContain("Scanning published content in the background: 0 of 2 collections");
		for (let i = 0; i < 6; i++) {
			t.calls.reset();
			await cron(t, "minute");
			expect(t.calls.count).toBeLessThanOrEqual(28);
		}
		const state = (await t.kv.get("scan:state")) as Record<string, unknown>;
		expect(state).toMatchObject({ index: 2, entries: 32, finishedAt: expect.any(String) });
		expect(t.kv.keys("out:")).toHaveLength(31);
		const res = await api(t, "opportunities", {});
		expect(res.opportunities.map((o: { site: string; links: number }) => [o.site, o.links])).toEqual([
			["shop0.example", 10],
			["shop1.example", 10],
			["shop2.example", 10],
			["tickets.example", 1],
		]);
		expect(text(await page(t, "/opportunities"))).toContain("Published content scanned");
		// Nothing more to do: the minute cron leaves it alone.
		expect(await workScan(t.ctx, await settings(t.ctx))).toBeNull();
		noOverrun(t);
	});

	it("starts from the screen, skips a collection it can't read, and needs schema:read", async () => {
		const t = await setup({}, { schema: true, content: { broken: [{ id: "b1" }], places: [{ id: "x", data: { url: "https://shop.example/" } }] } });
		const view = await action(t, "scan_content");
		expect(view.toast).toMatchObject({ type: "success", message: "Scanning 2 collections in the background, a page a minute." });
		expect((await action(t, "scan_content", undefined, EDITOR)).toast).toMatchObject({ type: "error" });
		const list = t.ctx.content.list;
		t.ctx.content.list = async (c: string, o: unknown) => {
			if (c === "broken") throw new Error("no access");
			return list(c, o);
		};
		await cron(t, "minute");
		expect(await t.kv.get("out:places:x")).toMatchObject({ urls: ["https://shop.example/"] });
		// Too little budget left, or no content access: nothing happens.
		expect(await workScan({ ...t.ctx, content: undefined }, await settings(t.ctx))).toBeNull();
		const bare = await setup();
		await expect(startScan(bare.ctx, "x")).rejects.toThrow();
		expect((await action(bare, "scan_content")).toast.message).toContain("schema:read");
		const empty = await setup({}, { schema: true });
		expect((await startScan(empty.ctx, "x")).finishedAt).not.toBeNull();
	});

	it("starts a scan once on upgrade when it can", async () => {
		const t = await setup({}, { schema: true, content: { posts: [{ id: "1", data: { u: "https://shop.example/" } }] } });
		// The next minute runs migration 2, which queues the scan.
		await cron(t, "minute");
		expect(await t.kv.get("scan:state")).toMatchObject({ collections: ["posts"], by: "upgrade" });
		expect(await t.kv.get("kit:schemaVersion")).toBe(2);
		expect(await scanOnUpgrade(t.ctx)).toBe(true);
		const bare = await setup();
		await cron(bare, "minute");
		expect(await bare.kv.get("scan:state")).toBeNull();
		const failing = await setup({}, { schema: true });
		failing.ctx.schema.listCollections = async () => {
			throw new Error("down");
		};
		await failing.kv.delete("scan:state");
		expect(await scanOnUpgrade(failing.ctx)).toBe(true);
	});
});

describe("the editor panel", () => {
	const ui = (collection: string, id: string) => ({ surface: "content-editor-panel", locale: "en", direction: "ltr", entry: { collection, id, locale: null, version: 1 }, extensionId: "affiliates" });
	const panel = (t: Awaited<ReturnType<typeof setup>>, entry: { collection: string; id: string } | null, user: { id: string; role?: number } = EDITOR) =>
		callRoute(t, plugin, "panel", { type: "panel_load" }, { user, ui: entry ? ui(entry.collection, entry.id) : undefined });

	it("shows the entry's links, what it earned in 30 days and its opportunities, within budget", async () => {
		const body = [{ markDefs: [{ href: "https://www.sykescottages.co.uk/c" }, { href: "https://www.cottages.com/x" }, { href: "https://paused.example/" }, { href: "https://en.wikipedia.org/wiki/X" }, { href: "https://example.com/own" }] }];
		const t = await setup({}, { content: { places: [{ id: "p1", data: { body } }, { id: "p2", data: {} }] }, publicUrls: { "places:p1": "https://example.com/stay/feathers/" } });
		await awin(t);
		await submit(t, "account:booking", { aid: "1" });
		await api(t, "programmes/save", { name: "Paused deal", network: "direct", hosts: ["paused.example"], status: "paused" });
		await api(t, "programmes/save", { name: "Managed only", network: "tracked", hosts: ["cottages.com"], autoLink: false, status: "active" });
		const cid = clickRef((await click(t, { to: "https://sykescottages.co.uk/c" })).url);
		await postback(t, `network=awin&token=${POSTBACK}&id=T1&click=${cid}&commission=12.50&status=approved`);
		t.calls.reset();
		const view = await panel(t, { collection: "places", id: "p1" });
		expect(t.calls.count).toBeLessThanOrEqual(28);
		expect(validateBlockResponse(view, {}).errors).toEqual([]);
		const v = text(view);
		expect(v).toContain('"value":"1"');
		expect(v).toContain("£12.50");
		expect(v).toContain("Last 30 days on /stay/feathers");
		expect(v).toContain("Tracked");
		expect(v).toContain("Programme paused");
		expect(v).toContain("Programme tracks managed links only");
		expect(v).toContain("Plain link");
		expect(v).not.toContain("example.com/own");
		expect(v).toContain("No programme earns from these sites yet: cottages.com (Managed only: managed links only), paused.example (Paused deal: paused)");
		expect(text(await panel(t, { collection: "places", id: "p2" }))).toContain("no public address");
		expect(text(await panel(t, { collection: "places", id: "nope" }))).toContain("Save the entry");
		expect(text(await panel(t, null))).toContain("Save the entry");
		noOverrun(t);
	});

	it("tells apart an ended programme, a link with no programme, and works without getPublicUrl", async () => {
		const t = await setup({}, { content: { places: [{ id: "p1", data: { a: "https://ended.example/", b: "https://new.example/" } }] } });
		await api(t, "programmes/save", { name: "Ended deal", network: "direct", hosts: ["ended.example"], status: "active", ends: "2020-01-01" });
		delete t.ctx.content.getPublicUrl;
		const v = text(await panel(t, { collection: "places", id: "p1" }));
		expect(v).toContain("Programme ended or not started");
		expect(v).toContain("No programme");
		expect(v).toContain("no public address");
		const failing = await setup({}, { content: { places: [{ id: "p1", data: {} }] } });
		failing.ctx.content.getPublicUrl = async () => {
			throw new Error("down");
		};
		expect(text(await panel(failing, { collection: "places", id: "p1" }))).toContain("No links to other sites.");
		const odd = await setup({}, { content: { places: [{ id: "p1", data: {} }] }, publicUrls: { "places:p1": "/" } });
		expect(text(await panel(odd, { collection: "places", id: "p1" }))).toContain("Last 30 days on /");
	});
});

describe("weekly summary and alerts", () => {
	it("reads recipients and finds each kind of alert", () => {
		expect(recipientsOf("a@example.com, bad, b@example.com;a@example.com\nc@example.com d@example.com e@example.com f@example.com")).toEqual(["a@example.com", "b@example.com", "c@example.com", "d@example.com", "e@example.com"]);
		expect(recipientsOf(undefined as never)).toEqual([]);
		const today = "2026-12-07";
		const prog = (over: Record<string, unknown>) => ({ name: "P", network: "awin", hosts: [], params: {}, autoLink: true, status: "active", starts: null, ends: null, terms: null, organisationId: null, createdAt: "2026-01-01T00:00:00Z", updatedAt: "", ...over });
		const progs = [
			{ id: "quiet", data: prog({ name: "Quiet" }) },
			{ id: "new", data: prog({ name: "New", createdAt: "2026-12-01T00:00:00Z" }) },
			{ id: "ending", data: prog({ name: "Ending", ends: "2026-12-15" }) },
			{ id: "later", data: prog({ name: "Later", ends: "2027-03-01" }) },
		] as never;
		const dayRows = [
			{ key: "day:2026-11-25", value: { clicks: 100, byProgramme: { quiet: 60, ending: 40 }, byPage: {} } },
			{ key: "day:2026-12-03", value: { clicks: 30, byProgramme: { quiet: 20, new: 5, ending: 5 }, byPage: {} } },
		];
		const convRows = [{ key: "conv:2026-12-02", value: { total: { GBP: { count: 1, commission: 100, approved: 0, amount: 0, sales: 0 } }, by: { programme: { ending: { GBP: { count: 1, commission: 100, approved: 0, amount: 0, sales: 0 } } } } } }];
		const links = [
			{ slug: "ok", destination: "https://a/", retiredAt: null, health: { status: 200, at: "2026-12-01" } },
			{ slug: "gone", destination: "https://b/", retiredAt: null, health: { status: 404, at: "2026-12-01" } },
			{ slug: "down", destination: "https://c/", retiredAt: null, health: { status: null, at: "2026-12-01" } },
			{ slug: "old", destination: "https://d/", retiredAt: "2026-01-01", health: { status: 500, at: "2026-12-01" } },
			{ slug: "unchecked", destination: "https://e/", retiredAt: null, health: null },
		] as never;
		const a = alertsFrom(today, { dayRows, convRows }, progs, links, { quietDays: 30, dropPercent: 50 });
		expect(a.linkFailing.map((l) => [l.slug, l.status])).toEqual([
			["gone", 404],
			["down", null],
		]);
		expect(a.programmeEnding).toEqual([{ id: "ending", name: "Ending", ends: "2026-12-15" }]);
		expect(a.noConversions).toEqual([{ id: "quiet", name: "Quiet", clicks: 80, days: 30 }]);
		expect(a.clicksDropped).toEqual({ clicks: 30, previous: 100, change: -70 });
		expect(alertsFrom(today, { dayRows, convRows }, progs, links, { quietDays: 30, dropPercent: 80 }).clicksDropped).toBeNull();
		expect(alertsFrom(today, { dayRows: [], convRows: [] }, [], [], { quietDays: 30, dropPercent: 50 })).toEqual({ linkFailing: [], programmeEnding: [], noConversions: [], clicksDropped: null });
	});

	it("is marked due on the chosen weekday only, when on", async () => {
		const t = await setup();
		const s = await settings(t.ctx);
		const monday = new Date("2026-12-07T03:30:00Z");
		expect(await scheduleSummary(t.ctx, s, monday)).toBe(false);
		expect(await scheduleSummary(t.ctx, { ...s, weeklySummary: true }, new Date("2026-12-08T03:30:00Z"))).toBe(false);
		expect(await scheduleSummary(t.ctx, { ...s, weeklySummary: true }, monday)).toBe(true);
		expect(await t.kv.get("summary:due")).toBe("2026-12-07");
		expect(await scheduleSummary(t.ctx, { ...s, weeklySummary: true, summaryDay: "sun" }, new Date("2026-12-06T03:30:00Z"))).toBe(true);
	});

	it("emails the summary once, sends alerts as webhook events, and stays within budget", async () => {
		const t = await setup({ weeklySummary: true, summaryTo: "owner@example.com, team@example.com", summaryDay: "mon", reportCurrency: "GBP", exchangeRates: "EUR=0.85", ratesDate: "2026-11-30" });
		await awin(t);
		await api(t, "programmes/save", { name: "Ending soon", network: "direct", hosts: ["ending.example"], status: "active", ends: iso(5) });
		await submit(t, "kit:webhook_add", { url: "https://hooks.example/in", events: "*" });
		const cid = clickRef((await click(t, { to: "https://sykescottages.co.uk/c" })).url);
		await postback(t, `network=awin&token=${POSTBACK}&id=T1&click=${cid}&commission=10&status=approved&occurred_at=${iso(-1)}`);
		await t.kv.set("summary:due", iso(1));
		t.calls.reset();
		await cron(t, "minute");
		expect(t.calls.count).toBeLessThanOrEqual(28);
		expect(t.sent.map((m) => m.to)).toEqual(["owner@example.com", "team@example.com"]);
		expect(t.sent[0]!.subject).toContain("Affiliate summary for Example");
		expect(t.sent[0]!.text).toContain("Clicks: 1");
		expect(t.sent[0]!.text).toContain("Converted: £10.00 at your rates (EUR 0.85) from 30 Nov 2026.");
		expect(t.sent[0]!.text).toContain("Sykes Cottages: 1 clicks, £10.00");
		expect(t.sent[0]!.text).toContain("Ending soon ends on");
		// HTML in EmDash's email layout, with the summary as lists.
		expect(t.sent[0]!.html).toContain('<h1 style="font-size: 24px; margin-bottom: 20px;">Affiliate summary for Example');
		expect(t.sent[0]!.html).toContain("<li>Sykes Cottages: 1 clicks, £10.00</li>");
		const events = t.storage.deliveries!.all().map((d) => (d.data as { event: string }).event);
		expect(events).toContain("affiliates.summary.weekly");
		expect(events).toContain("affiliates.alert.programme_ending");
		expect(await t.kv.get("summary:due")).toBeNull();
		expect(await t.kv.get("summary:last")).toMatchObject({ emails: 2, alerts: 1 });
		// Once only.
		await cron(t, "minute");
		expect(t.sent).toHaveLength(2);
		noOverrun(t);
	});

	it("uses the site's own template and layout from the Emails screen", async () => {
		const t = await setup({ weeklySummary: true, summaryTo: "owner@example.com" });
		await awin(t);
		await submit(t, "kit:email_save:weekly-summary", { subject: "{{site}} this week: {{clicks}} clicks", text: "{{summary}}", html: "<p>{{clicks}} clicks{{#alertCount}}, {{alertCount}} alerts{{/alertCount}}</p>" });
		await submit(t, "kit:email_layout_save", { layout: "<main class='brand'>{{{content}}}</main>" });
		await t.kv.set("summary:due", iso(0));
		await cron(t, "minute");
		expect(t.sent[0]).toMatchObject({ subject: "Example this week: 0 clicks" });
		expect(t.sent[0]!.html).toMatch(/^<main class='brand'><!--email:content-->\n<p>0 clicks<\/p>/);
		noOverrun(t);
	});

	it("skips email without a transport, stops when switched off, and survives a failing send", async () => {
		const quiet = await setup({ weeklySummary: true, summaryTo: "owner@example.com" }, { email: false });
		await awin(quiet);
		await quiet.kv.set("summary:due", iso(0));
		await cron(quiet, "minute");
		expect(await quiet.kv.get("summary:last")).toMatchObject({ emails: 0 });
		const off = await setup({ weeklySummary: false, summaryTo: "owner@example.com" });
		await off.kv.set("summary:due", iso(0));
		await cron(off, "minute");
		expect(off.sent).toHaveLength(0);
		expect(await off.kv.get("summary:due")).toBeNull();
		const failing = await setup({ weeklySummary: true, summaryTo: "owner@example.com" });
		failing.ctx.email.send = async () => {
			throw new Error("smtp down");
		};
		await failing.kv.set("summary:due", iso(0));
		await cron(failing, "minute");
		expect(await failing.kv.get("summary:last")).toMatchObject({ emails: 0 });
		expect(failing.logs.some((l) => l.level === "error")).toBe(true);
	});

	it("sends every kind of alert as its own event, and the daily cron marks it due", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-12-07T03:30:00Z"));
		const t = await setup({ weeklySummary: true, quietDays: 7 }, { fetch: () => new Response("", { status: 404 }) });
		const id = await awin(t);
		await submit(t, "kit:webhook_add", { url: "https://hooks.example/in", events: "affiliates.alert.*" });
		t.storage.programmes!.rows.get(id)!.data = { ...(t.storage.programmes!.rows.get(id)!.data as object), createdAt: "2026-01-01T00:00:00Z" };
		await api(t, "links/create", { destination: "https://www.sykescottages.co.uk/gone", slug: "gone" });
		await t.kv.set("day:2026-11-25", { clicks: 100, byProgramme: { [id]: 100 }, byPage: {} });
		await t.kv.set("day:2026-12-03", { clicks: 10, byProgramme: { [id]: 10 }, byPage: {} });
		await cron(t, "daily");
		expect(await t.kv.get("summary:due")).toBe("2026-12-07");
		await cron(t, "minute");
		const events = t.storage.deliveries!.all().map((d) => (d.data as { event: string }).event).sort();
		expect(events).toEqual(["affiliates.alert.clicks_dropped", "affiliates.alert.link_failing", "affiliates.alert.no_conversions"]);
		const summary = (await api(t, "alerts", {}, EDITOR)).summary;
		expect(summary.alerts.linkFailing[0]).toMatchObject({ slug: "gone", status: 404 });
		const report = text(await page(t, "/report"));
		expect(report).toContain("3 alerts");
		expect(report).toContain("/go/gone: its destination answered 404");
	});

	it("writes the summary as plain text, alerts or not", () => {
		const t = translator(strings, "en");
		const x = { from: "2026-11-30", to: "2026-12-06", previous: { from: "", to: "", clicks: 0, conversions: 0, commission: {} }, clicks: 0, conversions: 0, commission: {}, change: { clicks: null, conversions: null, commission: {} }, converted: null, topPages: [], topProgrammes: [], alerts: { linkFailing: [], programmeEnding: [], noConversions: [], clicksDropped: null } };
		const out = summaryText(t, "Example", x as never, "/go/");
		expect(out).toContain("Commission: 0");
		expect(out).toContain("None.");
		expect(out).not.toContain("Converted");
		const withAlerts = summaryText(t, "Example", { ...x, change: { clicks: -20, conversions: 5, commission: {} }, alerts: { ...x.alerts, clicksDropped: { clicks: 10, previous: 50, change: -80 }, linkFailing: [{ slug: "x", destination: "", status: null, checkedAt: "2026-12-01T00:00:00Z" }] } } as never, "/go/");
		expect(withAlerts).toContain("Clicks: 0 (-20%)");
		expect(withAlerts).toContain("- Clicks fell 80% on the week before (50 to 10)");
		expect(withAlerts).toContain("- /go/x: its destination answered nothing");
		const html = summaryHtml(t, "<Example>", x as never, "/go/");
		expect(html).toContain("&lt;Example&gt;");
		expect(html).toContain("<p>None.</p>");
		expect(summaryHtml(t, "Example", { ...x, alerts: withAlerts && { ...x.alerts, linkFailing: [{ slug: "x", destination: "", status: 500, checkedAt: "2026-12-01T00:00:00Z" }] } } as never, "/go/")).toContain("<li>/go/x: its destination answered 500");
	});
});

describe("reporting currency", () => {
	it("reads rates as lines or JSON and lists what it can't read", () => {
		expect(parseRates("", "EUR=0.85")).toBeNull();
		expect(parseRates("gbp", "EUR=0.85\nusd: 0.79; JPY=bad, nope\nGBP=2", "2026-11-30")).toEqual({ currency: "GBP", rates: { GBP: 1, EUR: 0.85, USD: 0.79 }, date: "2026-11-30", problems: ["nope", "JPY"] });
		expect(parseRates("GBP", '{"EUR": 0.85, "USD": "0.79", "XX": 1, "CHF": -1}')!.rates).toEqual({ GBP: 1, EUR: 0.85, USD: 0.79 });
		expect(parseRates("GBP", "[1,2]")!.problems).toEqual(["[1", "2]"]);
		expect(parseRates("GBP", "{bad")!.problems).toEqual(["The JSON can't be read"]);
		expect(parseRates("GBP", '{"a": [1]}')!.problems).toEqual(["a"]);
		expect(parseRates("GBP", "{}")!.rates).toEqual({ GBP: 1 });
		expect(parseRates("GBP", '"x"')!.problems).toEqual(['"x"']);
		expect(parseRates("GBP", "null" as string, undefined as never)!.date).toBe("");
		const r = parseRates("GBP", "EUR=0.85")!;
		expect(convert({ GBP: 1000, EUR: 1000, USD: 500, JPY: 0 }, r)).toEqual({ amount: 1850, missing: ["USD"] });
	});

	it("adds a converted total to the report and the screen, labelled with the rates and their date", async () => {
		const t = await setup({ reportCurrency: "gbp", exchangeRates: "EUR=0.85\nbad line", ratesDate: "2026-11-30" });
		await awin(t);
		const cid = clickRef((await click(t, { to: "https://sykescottages.co.uk/c" })).url);
		await postback(t, `network=awin&token=${POSTBACK}&id=T1&click=${cid}&commission=10&status=approved`);
		await postback(t, `network=awin&token=${POSTBACK}&id=T2&commission=20&currency=EUR&status=pending`);
		await postback(t, `network=awin&token=${POSTBACK}&id=T3&commission=5&currency=USD`);
		const r = await api(t, "report", { days: 7 });
		expect(r.totals.earnings.GBP.commission).toBe(1000);
		expect(r.converted).toMatchObject({ currency: "GBP", ratesDate: "2026-11-30", commission: 2700, approved: 1000, epc: 2700, previousCommission: 0, change: null, missing: ["USD"] });
		const screen = text(await page(t, "/report"));
		expect(screen).toContain("Commission in GBP");
		expect(screen).toContain("Converted: £27.00 at your rates (EUR 0.85) from 30 Nov 2026");
		expect(screen).toContain("Not included, as no rate is set: USD.");
		expect(screen).toContain("Some exchange rates can't be read: bad line");
		const plain = await setup({ reportCurrency: "pounds" });
		expect((await api(plain, "report", {})).converted).toBeNull();
		const undated = await setup({ reportCurrency: "EUR" });
		await awin(undated);
		expect(text(await page(undated, "/report"))).toContain("an unstated date");
		expect((await settings(undated.ctx)).ratesDate).toBe("");
		void ADMIN;
	});
});
