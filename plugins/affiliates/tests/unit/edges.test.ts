/**
 * The less travelled paths: legacy records, races, budget limits, odd input and the fallbacks the screens
 * and routes take, through the same routes, hooks and exported functions the other tests use.
 */
import { budgeted } from "@cherwell/emdash-kit";
import { callRoute } from "@cherwell/emdash-kit/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EDITOR, POSTBACK, action, admin, api, awin, click, clickRef, cron, json, noOverrun, page, plugin, postback, setup, submit, text } from "./helpers";
import { CONNECTORS } from "../../src/connectors";
import { checkHealth, prune, upsertConversion } from "../../src/core";
import { parseRates } from "../../src/currency";
import { settings } from "../../src/model";
import { NETWORKS, SettingsError, buildLink, hostsOf, networkName, toMinor } from "../../src/networks";
import { ignoreRules, rank } from "../../src/opportunities";
import { NONE, applyConversion, bumpDay, metrics, rollupConversions } from "../../src/report";
import { tagsOf } from "../../src/routing";
import { parseSourceHosts } from "../../src/source";

afterEach(() => {
	vi.restoreAllMocks();
});

type T = Awaited<ReturnType<typeof setup>>;
const ago = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
const prog = (over: Record<string, unknown> = {}) => ({ name: "Legacy", network: "gone", hosts: [], params: {}, autoLink: true, status: "active", starts: null, ends: null, terms: null, organisationId: null, createdAt: "2026-01-01T00:00:00Z", updatedAt: "", ...over });

describe("pure helpers", () => {
	it("read null and odd input without throwing", () => {
		expect(parseRates(null as never, "")).toBeNull();
		expect(parseRates("gbp", null as never, null as never)).toEqual({ currency: "GBP", rates: { GBP: 1 }, date: "", problems: [] });
		expect(ignoreRules(null as never)).toEqual([]);
		expect(tagsOf([null, "ok"])).toEqual(["ok"]);
		expect(parseSourceHosts("bare.example\nnews.example=search")).toEqual({ "news.example": "search" });
	});

	it("reads amounts with both separators and no whole part", () => {
		expect(toMinor("1,234.50")).toBe(123450);
		expect(toMinor("1.234,50")).toBe(123450);
		expect(toMinor(".50")).toBe(50);
		expect(toMinor(",5")).toBe(50);
	});

	it("checks tracking domains, and a CJ link on its own domain", () => {
		const l = (programme: Record<string, string>, account: Record<string, string>) => ({ destination: new URL("https://m.example/"), click: "abcdefghijklmnop", account, programme });
		expect(() => buildLink("impact", l({ tracking_domain: "not a host", ad_id: "1", campaign_id: "2" }, { media_partner_id: "3" }))).toThrow(SettingsError);
		expect(() => buildLink("cj", l({ ad_id: "1", tracking_domain: "bad_host!" }, { website_id: "3" }))).toThrow(SettingsError);
		expect(buildLink("cj", l({ ad_id: "1", tracking_domain: "WWW.Kqzyfj.com" }, { website_id: "3" })).hostname).toBe("www.kqzyfj.com");
		expect(() => buildLink("partnerize", l({ camref: "a/b" }, {}))).toThrow(SettingsError);
	});

	it("names a network no longer listed by its key, and gives a programme its network's hosts", () => {
		expect(networkName("awin")).toBe("Awin");
		expect(networkName("gone")).toBe("gone");
		expect(hostsOf({ hosts: [], network: "booking" })).toEqual(NETWORKS.booking!.hosts);
		expect(hostsOf({ hosts: [], network: "gone" })).toEqual([]);
		expect(hostsOf({ hosts: ["a.example"], network: "awin" })).toEqual(["a.example"]);
	});

	it("skips a currency with nothing in it, and counts a legacy day's totals as not recorded", () => {
		const tot = { count: 0, commission: 0, approved: 0, amount: 0, sales: 0 };
		expect(metrics({ clicks: 2, money: { GBP: tot, EUR: { ...tot, commission: 5 } } } as never).earnings).toEqual({ EUR: { count: 0, commission: 5, approved: 0, amount: 0, epc: 3, aov: null } });
		const conv = { network: "awin", externalId: "X", programmeId: "p", clickId: null, page: null, status: "pending", amount: 0, commission: 100, currency: "GBP", occurredAt: "2026-10-01T00:00:00Z", importId: null, updatedAt: "" } as never;
		const agg = { total: { GBP: { ...tot, count: 1, commission: 50 } }, by: { programme: { p: { GBP: { ...tot, count: 1, commission: 50 } } } } } as never as Parameters<typeof applyConversion>[0];
		applyConversion(agg, conv, 1);
		expect(agg.by.tag).toEqual({ [NONE]: { GBP: { ...tot, count: 2, commission: 150 } } });
		// At a dimension's cap, a new key counts under "not recorded".
		const full = { total: {}, by: { channel: Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`c${i}`, {}])) } } as never as Parameters<typeof applyConversion>[0];
		applyConversion(full, { ...(conv as object), channel: "search" } as never, 1);
		expect(full.by.channel![NONE]).toMatchObject({ GBP: { count: 1 } });
		expect(full.by.channel!.search).toBeUndefined();
	});

	it("ranks a site's hosts by links, then by name, and keeps the first programme found", () => {
		const config = { prefix: "/go/", disclosure: "", links: [], programmes: [{ id: "p", name: "Shop", network: "direct", hosts: ["shop.example"], autoLink: false, active: false }] };
		const progs = [{ id: "p", data: prog({ name: "Shop", network: "direct", hosts: ["shop.example"], status: "paused" }) }] as never;
		const out = rank([{ entry: "a", urls: ["https://b.shop.example/1", "https://a.shop.example/1", "https://c.shop.example/1", "https://c.shop.example/2"] }], config, progs);
		expect(out).toHaveLength(1);
		expect(out[0]).toMatchObject({ site: "shop.example", hosts: ["c.shop.example", "a.shop.example", "b.shop.example"], links: 4, programme: { id: "p", status: "paused" } });
	});
});

describe("managed links, the less common paths", () => {
	it("refuses a destination that isn't a URL or that no programme covers, and names a link from its host", async () => {
		const t = await setup();
		const sykes = await awin(t);
		await submit(t, "account:booking", { aid: "123" });
		const booking = (await api(t, "programmes/save", { name: "Booking.com", network: "booking", status: "active" })).id as string;
		expect((await submit(t, "add_link", { destination: "not a url" })).toast).toMatchObject({ type: "error" });
		expect((await submit(t, "add_link", { destination: "https://nobody.example/x" })).toast.message).toBe((await submit(t, "add_link", { destination: "https://nobody.example/y" })).toast.message);
		expect(await api(t, "links/create", { destination: "https://nobody.example/x" })).toEqual({ ok: false, error: "NO_PROGRAMME" });
		expect(await api(t, "links/create", { destination: "https://www.booking.com/h", programmeId: sykes })).toEqual({ ok: false, error: "DESTINATION_NOT_MERCHANT" });
		// A programme without hosts of its own takes its network's; a subdomain of a host is on it.
		expect(await api(t, "links/create", { destination: "https://www.booking.com/h", programmeId: booking })).toMatchObject({ ok: true, programmeId: booking });
		const sub = await api(t, "links/create", { destination: "https://m.sykescottages.co.uk/x", programmeId: sykes, name: "!!!" });
		expect(sub).toMatchObject({ ok: true, programmeId: sykes });
		expect(sub.slug).toMatch(/^link-[0-9a-f]{4}$/);
		noOverrun(t);
	});

	it("updates edge cases: no countries, the same arms, a bad arm, a programme gone, and a race", async () => {
		const t = await setup();
		await awin(t);
		await api(t, "links/create", { destination: "https://www.sykescottages.co.uk/c", slug: "plain" });
		// No tags on the link: the event says none.
		expect(await api(t, "links/update", { slug: "plain", name: "Renamed", geo: {} })).toMatchObject({ ok: true, link: { name: "Renamed", geo: null } });
		const arms = [{ url: "https://www.sykescottages.co.uk/a" }, { url: "https://www.sykescottages.co.uk/b" }];
		const first = await api(t, "links/update", { slug: "plain", variants: arms });
		expect(first.link.split.id).toBe(1);
		// The same arms, weights left out: the running test carries on.
		expect((await api(t, "links/update", { slug: "plain", variants: arms })).link.split).toEqual(first.link.split);
		expect(await api(t, "links/update", { slug: "plain", variants: [arms[0], { url: "not a url" }] })).toEqual({ ok: false, error: "DESTINATION_INVALID" });
		expect(await api(t, "links/update", { name: "no slug" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(await api(t, "links/split/end", { slug: "plain", keep: "z" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		// Someone else saved it meanwhile.
		vi.spyOn(t.storage.links!, "compareAndSet").mockResolvedValueOnce({ applied: false } as never);
		expect(await api(t, "links/update", { slug: "plain", name: "Again" })).toEqual({ ok: false, error: "CHANGED" });
		vi.spyOn(t.storage.links!, "compareAndSet").mockResolvedValueOnce({ applied: false } as never);
		expect(await api(t, "links/split/end", { slug: "plain" })).toEqual({ ok: false, error: "CHANGED" });
		expect(await api(t, "links/split/end", { slug: "plain" })).toMatchObject({ ok: true, link: { split: null, lastSplit: { kept: null } } });
		await t.ctx.storage.links.put("lnk_orphan", { slug: "orphan", programmeId: "prg_gone", name: null, destination: "https://x.example/", retiredAt: null, createdAt: "2026-01-01", health: null });
		expect(await api(t, "links/update", { slug: "orphan", name: "x" })).toEqual({ ok: false, error: "NO_PROGRAMME" });
		// A user without a role is no administrator.
		expect(await api(t, "links/update", { slug: "plain", name: "x" }, { id: "user_x" })).toEqual({ ok: false, error: "FORBIDDEN" });
		noOverrun(t);
	});

	it("pages the list with its cursor, ignoring one too long, and takes no input at all", async () => {
		const t = await setup();
		for (let i = 0; i < 51; i++) await t.ctx.storage.links.put(`lnk_l${i}`, { slug: `l${i}`, programmeId: "p", name: null, destination: "https://x.example/", retiredAt: null, createdAt: `2026-01-01T00:00:${String(i).padStart(2, "0")}Z`, health: null });
		const first = await callRoute(t, plugin, "links/list", null, { user: EDITOR });
		expect(first.links).toHaveLength(50);
		expect(typeof first.cursor).toBe("string");
		const next = await api(t, "links/list", { cursor: first.cursor }, EDITOR);
		expect(next).toMatchObject({ ok: true, cursor: null });
		expect(next.links).toHaveLength(1);
		expect((await api(t, "links/list", { cursor: "x".repeat(600) }, EDITOR)).links).toHaveLength(50);
		expect(await callRoute(t, plugin, "opportunities", null, { user: EDITOR })).toMatchObject({ ok: true });
		noOverrun(t);
	});

	it("answers NOT_FOUND for an unknown slug or no destination at all", async () => {
		const t = await setup();
		await awin(t);
		expect(await click(t, { slug: "nope" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await click(t, {})).toEqual({ ok: false, error: "NOT_FOUND" });
		noOverrun(t);
	});

	it("shows a link without tags for editing", async () => {
		const t = await setup();
		await awin(t);
		await api(t, "links/create", { destination: "https://www.sykescottages.co.uk/c", slug: "plain" });
		const view = await submit(t, "edit_link", { slug: "plain" });
		expect(text(view)).toContain('"action_id":"tags"');
		noOverrun(t);
	});
});

describe("postbacks and conversions", () => {
	it("reads a GET with no body, a missing network and a null field", async () => {
		const t = await setup();
		await awin(t);
		const url = `https://example.com/_emdash/api/plugins/affiliates/postback?token=${POSTBACK}`;
		expect(await callRoute(t, plugin, "postback", null, { method: "GET", url })).toEqual({ ok: false, error: "UNKNOWN_NETWORK" });
		const body = JSON.stringify({ network: "direct", token: POSTBACK, id: "N1", commission: "1.00", note: null });
		expect(await callRoute(t, plugin, "postback", body, { method: "POST", url: "https://example.com/_emdash/api/plugins/affiliates/postback" })).toMatchObject({ ok: true, outcome: "added" });
		noOverrun(t);
	});

	it("matches a click recorded before placements and channels existed", async () => {
		const t = await setup();
		const id = await awin(t);
		const ref = "abcdefghijklmnop";
		await t.ctx.storage.clicks.put(ref, { programmeId: id, linkId: null, page: "/old", device: null, country: null, day: ago(1), at: new Date().toISOString() });
		expect(await postback(t, `network=awin&token=${POSTBACK}&id=OLD1&click=${ref}&commission=2`)).toMatchObject({ ok: true, matched: true });
		const conv = t.storage.conversions!.all()[0]!.data as Record<string, unknown>;
		expect(conv).toMatchObject({ page: "/old", placement: null, channel: null, utm: null });
		noOverrun(t);
	});

	it("keeps at most 50 problems from an import, and counts matched rows", async () => {
		const t = await setup();
		await api(t, "programmes/save", { name: "Shop", network: "direct", hosts: ["shop.example"], status: "active" });
		const ref = clickRef((await click(t, { to: "https://shop.example/x" })).url.replace("ref=", "clickref="));
		const rows = ["id,click,commission", `M1,${ref},1.00`, ...Array.from({ length: 55 }, () => ",,1.00")].join("\n");
		await submit(t, "import", { network: "direct", csv: rows });
		for (let i = 0; i < 5 && (await t.kv.get("import:queue")); i++) await cron(t, "minute");
		const run = t.storage.imports!.all()[0]!.data as { added: number; unmatched: number; problems: string[] };
		expect(run).toMatchObject({ added: 1, unmatched: 0 });
		expect(run.problems).toHaveLength(50);
		noOverrun(t);
	});

	it("leaves a conversion a postback changed meanwhile for the next migration run", async () => {
		const t = await setup();
		await t.ctx.storage.conversions.put("c1", { network: "awin", externalId: "X1", programmeId: null, clickId: null, page: null, status: "pending", amount: 0, commission: 1, currency: "GBP", occurredAt: "2026-10-01T00:00:00Z", importId: null, updatedAt: "" });
		vi.spyOn(t.storage.conversions!, "updateIf").mockResolvedValueOnce({ applied: false } as never);
		expect(await rollupConversions(t.ctx)).toBe(true);
		expect(await t.kv.get("conv:2026-10-01")).toBeNull();
	});

	it("records a conversion straight through upsertConversion when the store refuses twice", async () => {
		const t = await setup();
		vi.spyOn(t.storage.conversions!, "compareAndSet").mockResolvedValue({ applied: false } as never);
		const s = await settings(t.ctx);
		expect(await upsertConversion(t.ctx, s, "direct", { id: "R1", click: null, status: null, amount: null, commission: "1", currency: null, occurredAt: null }, null)).toMatchObject({ outcome: "refused", problem: "R1: changed while saving; send it again" });
	});
});

describe("background work at the budget's edge", () => {
	const oldClick = (i: number) => ({ programmeId: "p", linkId: null, page: null, device: null, country: null, day: "2020-01-01", at: "2020-01-01T00:00:00Z", placement: null });

	it("prunes as far as the budget goes, asks the minute cron to carry on, and stops when done", async () => {
		const t = await setup();
		for (let i = 0; i < 250; i++) await t.ctx.storage.clicks.put(`c${i}`, oldClick(i));
		const s = await settings(t.ctx);
		// Two pages, then no room for the daily totals: the rest is left for the minute cron.
		expect(await prune(budgeted(t.ctx, "p", 6), s)).toBe(200);
		expect(await t.kv.get("prune:more")).toBe(true);
		await cron(t, "minute");
		expect(t.storage.clicks!.all()).toHaveLength(0);
		expect(await t.kv.get("prune:more")).toBeNull();
		noOverrun(t);
	});

	it("deletes old daily totals while calls are left", async () => {
		const t = await setup();
		const s = await settings(t.ctx);
		for (const d of ["2020-01-01", "2020-01-02", "2020-01-03"]) await t.kv.set(`day:${d}`, { clicks: 1 });
		await prune(budgeted(t.ctx, "p", 5), s);
		expect(t.kv.keys("day:")).toEqual(["day:2020-01-03"]);
		for (const d of ["2020-01-01", "2020-01-02", "2020-01-03", "2020-01-04"]) await t.kv.set(`conv:${d}`, { total: {} });
		await t.kv.delete("day:2020-01-03");
		await prune(budgeted(t.ctx, "p", 7), s);
		expect(t.kv.keys("conv:")).toEqual(["conv:2020-01-04"]);
	});

	it("leaves health checks and a sync for a run with calls to spare", async () => {
		const t = await setup({ awinApiToken: "tok" }, { fetch: () => json([]) });
		await awin(t);
		expect(await checkHealth(budgeted(t.ctx, "h", 4), { healthDays: 7 })).toBe(0);
		await t.kv.set("sync:due", ["awin"]);
		const { runSync } = await import("../../src/core");
		expect(await runSync(budgeted(t.ctx, "s", 10), (await settings(t.ctx)) as never)).toBeNull();
		expect(await t.kv.get("sync:due")).toEqual(["awin"]);
	});

	it("logs a task that fails and runs the rest", async () => {
		const t = await setup();
		vi.spyOn(t.storage.clicks!, "query").mockRejectedValue(new Error("storage down"));
		await cron(t, "daily");
		expect(t.logs.some((l) => l.message.includes("cron:daily:prune") || JSON.stringify(l.data ?? "").includes("cron:daily:prune"))).toBe(true);
		noOverrun(t);
	});
});

describe("reports and screens", () => {
	it("shows a fall in clicks as down, a currency earned only before, and a rebuild in progress", async () => {
		const t = await setup();
		const id = await awin(t);
		await t.kv.set(`day:${ago(1)}`, { clicks: 2, byProgramme: { [id]: 2 }, byPage: {} });
		await t.kv.set(`day:${ago(9)}`, { clicks: 10, byProgramme: { [id]: 10 }, byPage: {} });
		await t.kv.set(`conv:${ago(9)}`, { total: { USD: { count: 1, commission: 500, approved: 0, amount: 0, sales: 0 } }, by: {} });
		await t.kv.delete("kit:schemaVersion");
		const r = await api(t, "report", { days: 7 });
		expect(r).toMatchObject({ change: { clicks: -80, commission: { USD: -100 } }, rebuilding: true });
		expect(text(await submit(t, "period", { days: "7" }))).toContain("-80%");
		noOverrun(t);
	});

	it("exports a day's clicks with each dimension most clicks first", async () => {
		const t = await setup();
		await t.kv.set(`day:${ago(1)}`, { clicks: 3, byProgramme: { p: 3 }, byPage: {}, by: { placement: { inline: 1, hero: 2 } } });
		const link = await api(t, "export/link", { kind: "clicks", days: 7 });
		const res = await callRoute(t, plugin, "export", { t: new URL(link.url).searchParams.get("t") }, { method: "GET", url: link.url });
		const body = res.body.value as string;
		expect(body.indexOf("placement,hero")).toBeLessThan(body.indexOf("placement,inline"));
		noOverrun(t);
	});

	it("counts a legacy click without a placement as not recorded", async () => {
		const t = await setup();
		await bumpDay(t.ctx, { programmeId: "p", linkId: null, page: null, device: null, country: null, day: "2026-11-01", at: "" } as never);
		expect(((await t.kv.get("day:2026-11-01")) as { by: Record<string, unknown> }).by.placement).toEqual({});
	});

	it("takes a form with no values, a sync for a network without a connector, and lists sync runs", async () => {
		const t = await setup({ awinApiToken: "tok" }, { fetch: () => json([{ id: 1, clickRefs: {}, commissionStatus: "pending", commissionAmount: { amount: 5, currency: "GBP" }, transactionDate: "2026-11-21T10:00:00" }]) });
		await awin(t);
		expect(await admin(t, { type: "form_submit", action_id: "period" })).toMatchObject({ blocks: expect.any(Array) });
		const missing = await action(t, "sync:booking");
		expect(missing.toast).toMatchObject({ type: "error" });
		await action(t, "sync:awin");
		for (let i = 0; i < 3; i++) await cron(t, "minute");
		const v = text(await page(t, "/conversions"));
		expect(v).toContain("api");
		noOverrun(t);
	});

	it("shows an opportunity's hosts when they differ from its site, and reads a legacy entry's links as none", async () => {
		const t = await setup();
		await t.kv.set("out:posts:a", { urls: ["https://shop.example/a", "https://m.shop.example/b"], at: "" });
		await t.kv.set("out:posts:b", { at: "" });
		const v = text(await page(t, "/opportunities"));
		expect(v).toContain("shop.example (m.shop.example, shop.example)");
		noOverrun(t);
	});

	it("shows a programme from a network this version no longer lists", async () => {
		const t = await setup();
		await t.ctx.storage.programmes.put("prg_old", prog());
		expect(text(await page(t, "/programmes"))).toContain('"network":"gone"');
		noOverrun(t);
	});
});

describe("connectors, alerts, settings and site helpers", () => {
	const from = new Date("2026-11-01T00:00:00Z");
	const to = new Date("2026-11-08T00:00:00Z");

	it("reads answers with parts missing, and an error whose body can't be read", async () => {
		const answers: Record<string, unknown> = { "/v2/reports/orders": { orders: [{ order_reference_id: "O1", commission_excl_vat: "1.00", currency: "EUR" }] }, "/v2/reports/refunds": { orders: [{ refunded_at: "2026-11-02" }] } };
		const t = await setup({}, { fetch: (url) => (url.startsWith("https://api.impact.com") ? json({}) : json(answers[new URL(url).pathname])) });
		const tiq = await CONNECTORS.tiqets!.fetch(t.ctx, {}, "tok", from, to);
		expect(tiq.rows.map((r) => r.id)).toEqual(["O1"]);
		expect(tiq.problems).toEqual(["no transaction id"]);
		expect(await CONNECTORS.impact!.fetch(t.ctx, { account_sid: "IR1" }, "tok", from, to)).toEqual({ rows: [], problems: [] });
		const broken = await setup({}, { fetch: () => ({ status: 502, text: () => Promise.reject(new Error("reset")) }) as never });
		await expect(CONNECTORS.awin!.fetch(broken.ctx, { publisher_id: "5" }, "tok", from, to)).rejects.toThrow(/^api\.awin\.com answered 502$/);
	});

	it("names the site by its address when it has no name", async () => {
		const t = await setup({ weeklySummary: true, summaryTo: "owner@example.com" }, { site: { name: "", url: "https://example.com" } });
		await t.kv.set("summary:due", ago(1));
		await cron(t, "minute");
		expect(t.sent[0]!.subject).toContain("https://example.com");
		noOverrun(t);
	});

	it("keeps an account setting left out as empty, and a weekday it knows", async () => {
		const t = await setup({ summaryDay: "fri" });
		expect((await settings(t.ctx)).summaryDay).toBe("fri");
		expect((await settings((await setup({ summaryDay: "funday" })).ctx)).summaryDay).toBe("mon");
		await submit(t, "account:viator", { pid: "P1" });
		expect(await t.kv.get("account:viator")).toEqual({ pid: "P1", mcid: "" });
		const l = { destination: new URL("https://m.example/"), click: "abcdefghijklmnop", account: { website_id: "3" }, programme: { ad_id: "1" } };
		expect(buildLink("cj", l).hostname).toBe("www.anrdoezrs.net");
	});

	it("sends /go/u without a destination on for the plugin to refuse", async () => {
		const { goRoute } = await import("../../src/astro");
		const handle = vi.fn(async () => ({ data: { ok: false, error: "NOT_FOUND" } }));
		const url = "https://example.com/go/u";
		const res = await goRoute({ key: "k" }).GET({ request: new Request(url), url: new URL(url), params: { path: "u" }, locals: { emdash: { handlePublicPluginApiRoute: handle } } } as never);
		expect(res.status).toBe(404);
		expect(await (handle.mock.calls[0] as unknown as [string, string, string, Request])[3].json()).toMatchObject({ to: "" });
	});
});

describe("content without the data wrapper, and hosts without content access", () => {
	it("scans and shows entries whose fields aren't under data, and skips a scan without content access", async () => {
		const flat = { id: "f1", body: [{ markDefs: [{ href: "https://shop.example/x" }] }] };
		const t = await setup({}, { content: { posts: [flat] }, schema: true, publicUrls: { "posts:f1": "http://[bad" } });
		await api(t, "opportunities/scan", {});
		await cron(t, "minute");
		expect(await t.kv.get("out:posts:f1")).toMatchObject({ urls: ["https://shop.example/x"] });
		const view = await callRoute(t, plugin, "panel", { type: "panel_load" }, { user: EDITOR, ui: { surface: "content-editor-panel", locale: "en", direction: "ltr", entry: { collection: "posts", id: "f1", locale: null, version: 1 }, extensionId: "affiliates" } });
		expect(text(view)).toContain("https://shop.example/x");
		await t.kv.set("scan:state", { collections: ["posts"], index: 0, cursor: null, entries: 0, startedAt: "", finishedAt: null, by: "x" });
		const { workScan } = await import("../../src/opportunities");
		expect(await workScan({ ...t.ctx, content: undefined }, await settings(t.ctx))).toBeNull();
		noOverrun(t);
	});
});
