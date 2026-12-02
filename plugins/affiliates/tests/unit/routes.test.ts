import { callRoute, runHook } from "@cherwell/emdash-kit/testing";
import { describe, expect, it } from "vitest";

import { EDITOR, KEY, POSTBACK, api, awin, click, clickRef, cron, noOverrun, plugin, postback, setup, submit } from "./helpers";

const pb = (q: string) => `network=awin&token=${POSTBACK}&${q}`;

describe("activation and hooks", () => {
	it("schedules its crons on activation", async () => {
		const t = await setup();
		expect([...t.cron.keys()].sort()).toEqual(["daily", "minute"]);
	});

	it("notes entries' merchant links on save and forgets them on permanent delete only", async () => {
		const t = await setup();
		await awin(t);
		t.calls.reset();
		await runHook(t, plugin, "content:afterSave", { collection: "places", content: { id: "p1", body: [{ markDefs: [{ href: "https://www.sykescottages.co.uk/c" }] }] } });
		expect(t.calls.count).toBeLessThanOrEqual(28);
		expect(await t.kv.get("refs:places:p1")).toEqual([{ programme: "Sykes Cottages", url: "https://www.sykescottages.co.uk/c" }]);
		await runHook(t, plugin, "content:afterSave", { collection: "places", id: "p1", content: { body: "no links" } });
		expect(await t.kv.get("refs:places:p1")).toBeNull();
		await runHook(t, plugin, "content:afterSave", { collection: "places", content: {} });
		await runHook(t, plugin, "content:afterSave", { collection: "places", id: "p2", content: { url: "https://sykescottages.co.uk/" } });
		await runHook(t, plugin, "content:afterDelete", { collection: "places", id: "p2", permanent: false });
		expect(await t.kv.get("refs:places:p2")).not.toBeNull();
		await runHook(t, plugin, "content:afterDelete", { collection: "places", id: "p2", permanent: true });
		expect(await t.kv.get("refs:places:p2")).toBeNull();
		// A failure while noting is logged, never thrown at the editor.
		t.ctx.kv.get = async () => {
			throw new Error("kv down");
		};
		await runHook(t, plugin, "content:afterSave", { collection: "places", id: "p3", content: {} });
		expect(t.logs.some((l) => l.level === "error")).toBe(true);
		noOverrun(t);
	});
});

describe("public routes", () => {
	it("serves the public config without its cache date, rebuilt after a change", async () => {
		const t = await setup({ prefix: "out" });
		const first = await callRoute(t, plugin, "config", {}, { method: "GET" });
		expect(first).toEqual({ ok: true, config: { programmes: [], links: [], prefix: "/out/", disclosure: expect.any(String) } });
		await awin(t);
		await api(t, "links/create", { destination: "https://www.sykescottages.co.uk/x", slug: "x-link" });
		t.calls.reset();
		const cfg = (await callRoute(t, plugin, "config", {}, { method: "GET" })).config;
		expect(t.calls.count).toBeLessThanOrEqual(28);
		expect(cfg.programmes[0]).toMatchObject({ name: "Sykes Cottages", hosts: ["sykescottages.co.uk"], active: true });
		expect(cfg.links).toEqual([{ slug: "x-link", programmeId: expect.stringMatching(/^prg_/), destination: "https://www.sykescottages.co.uk/x" }]);
		t.calls.reset();
		await callRoute(t, plugin, "config", {}, { method: "GET" });
		expect(t.calls.log).toEqual(["settings.list", "kv.get"]);
	});

	it("click: needs the server key and a target, validates input, and stays in budget", async () => {
		const t = await setup();
		await awin(t);
		expect(await click(t, { to: "https://sykescottages.co.uk/" }, "wrong")).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await callRoute(t, plugin, "click", { to: "https://sykescottages.co.uk/" })).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await click(t, {})).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await click(t, { visitor: { device: "fridge" }, to: "https://sykescottages.co.uk/" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(await click(t, { to: "not a url" })).toEqual({ ok: false, error: "NOT_FOUND" });
		t.calls.reset();
		const res = await callRoute(t, plugin, "click", { to: "https://sykescottages.co.uk/c" }, { headers: { "x-server-key": KEY } });
		expect(res).toMatchObject({ ok: true, tracked: true });
		expect(t.calls.count).toBeLessThanOrEqual(28);
		// No visitor given: not counted as a person.
		expect(t.storage.clicks!.all()).toHaveLength(0);
		const unkeyed = await setup({ serverKey: "" });
		expect(await click(unkeyed, { to: "https://x.example/" }, "")).toEqual({ ok: false, error: "FORBIDDEN" });
	});

	it("click: managed links, retired links, missing programmes and broken settings all still reach the merchant", async () => {
		const t = await setup();
		const id = await awin(t);
		await api(t, "links/create", { destination: "https://www.sykescottages.co.uk/x", slug: "x-link" });
		const tracked = await click(t, { slug: "X-Link" });
		expect(tracked).toMatchObject({ ok: true, tracked: true });
		expect(t.storage.clicks!.all()[0]!.data).toMatchObject({ linkId: "lnk_x-link", page: "/stay/feathers" });
		expect(await t.kv.get(`day:${new Date().toISOString().slice(0, 10)}`)).toMatchObject({ clicks: 1, byPage: { "/stay/feathers": 1 } });
		// The account loses its publisher id: the link can't be built, so the visitor goes untracked.
		await t.kv.set("account:awin", {});
		expect(await click(t, { slug: "x-link" })).toEqual({ ok: true, url: "https://www.sykescottages.co.uk/x", tracked: false });
		await t.kv.set("account:awin", { publisher_id: "5678" });
		// The programme record disappears under a cached config.
		const saved = t.storage.programmes!.all()[0]!;
		await t.ctx.storage.programmes.delete(id);
		expect(await click(t, { slug: "x-link" })).toMatchObject({ tracked: false });
		await t.ctx.storage.programmes.put(id, saved.data);
		await api(t, "links/retire", { slug: "x-link" });
		expect(await click(t, { slug: "x-link" })).toEqual({ ok: true, url: "https://www.sykescottages.co.uk/x", tracked: false });
		expect(await api(t, "links/retire", { slug: "x-link" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await api(t, "links/retire", {})).toMatchObject({ ok: false, error: "INVALID_INPUT" });
	});

	it("click: a failure to record never costs the redirect, and page counts are capped", async () => {
		const t = await setup();
		await awin(t);
		const day = `day:${new Date().toISOString().slice(0, 10)}`;
		await t.kv.set(day, { clicks: 300, byProgramme: {}, byPage: Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`/p${i}`, 1])) });
		await click(t, { to: "https://sykescottages.co.uk/", visitor: { human: true, page: "/new-page" } });
		await click(t, { to: "https://sykescottages.co.uk/", visitor: { human: true, page: "/p1" } });
		const agg = (await t.kv.get(day)) as { clicks: number; byPage: Record<string, number> };
		expect(agg.clicks).toBe(302);
		expect(agg.byPage["/new-page"]).toBeUndefined();
		expect(agg.byPage["/p1"]).toBe(2);
		// A write that keeps losing its race gives up after three tries.
		t.ctx.kv.compareAndSet = async () => ({ applied: false });
		expect(await click(t, { to: "https://sykescottages.co.uk/" })).toMatchObject({ ok: true, tracked: true });
		t.ctx.storage.clicks.put = async () => {
			throw new Error("full");
		};
		expect(await click(t, { to: "https://sykescottages.co.uk/" })).toMatchObject({ ok: true, tracked: true });
	});

	it("click: anything unexpected is INTERNAL, logged without the input", async () => {
		const t = await setup();
		t.ctx.kv.get = async () => {
			throw new Error("kv down for user@example.com");
		};
		expect(await click(t, { to: "https://sykescottages.co.uk/" })).toEqual({ ok: false, error: "INTERNAL" });
		expect(JSON.stringify(t.logs)).not.toContain("user@example.com");
	});

	it("postback: JSON, form and query fields, network headings, token checks", async () => {
		const t = await setup();
		await awin(t);
		expect(await postback(t, "network=awin&id=T1&commission=1")).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await postback(t, "network=nope&id=T1&commission=1", "", { "x-postback-token": POSTBACK })).toEqual({ ok: false, error: "UNKNOWN_NETWORK" });
		expect(await postback(t, pb("commission=1"))).toEqual({ ok: false, error: "INVALID_INPUT" });
		expect(await postback(t, pb("id=T0"))).toEqual({ ok: false, error: "INVALID_INPUT" });
		expect(await postback(t, "network=awin", JSON.stringify({ token: POSTBACK, id: "T1", commission: 2.5, status: "approved", amount: 50, currency: "eur" }))).toMatchObject({ ok: true, outcome: "added", matched: false });
		expect(await postback(t, "network=awin", { token: POSTBACK, id: "T2", commission: "1.00" })).toMatchObject({ outcome: "added" });
		expect(await postback(t, "network=awin", "Transaction+Id=T3&Commission+Amount=3.00&Commission+Status=1", { "x-postback-token": POSTBACK })).toMatchObject({ outcome: "added" });
		expect(await postback(t, pb("id=T4&commission=1"), "{not json")).toMatchObject({ outcome: "added" });
		expect(await postback(t, pb("id=T5&commission=1"), "[1]")).toMatchObject({ outcome: "added" });
		expect(await postback(t, pb("id=T6&commission=1"), "null")).toMatchObject({ outcome: "added" });
		expect(await postback(t, pb("id=T7&commission=1"), "   ")).toMatchObject({ outcome: "added" });
		const byId = Object.fromEntries(t.storage.conversions!.all().map((c) => [(c.data as { externalId: string }).externalId, c.data as Record<string, unknown>]));
		expect(byId.T1).toMatchObject({ status: "approved", commission: 250, amount: 5000, currency: "EUR" });
		expect(byId.T3).toMatchObject({ status: "approved", commission: 300, currency: "GBP" });
		const noSecret = await setup({ postbackSecret: "" });
		expect(await postback(noSecret, "network=awin&token=&id=T1&commission=1")).toEqual({ ok: false, error: "FORBIDDEN" });
	});

	it("postback: retried posts are idempotent, reversals and month moves keep totals right, all within budget", async () => {
		const t = await setup({ currency: "eur" });
		await awin(t);
		const cid = clickRef((await click(t, { to: "https://sykescottages.co.uk/" })).url);
		t.calls.reset();
		expect(await postback(t, pb(`id=T1&click=${cid}&commission=10&occurred_at=2026-10-31T23:00:00Z`))).toMatchObject({ outcome: "added", matched: true });
		expect(t.calls.count).toBeLessThanOrEqual(28);
		expect(await postback(t, pb(`id=T1&commission=10&occurred_at=2026-10-31T23:00:00Z`))).toMatchObject({ outcome: "unchanged", matched: true });
		// Moved into November with a new amount: October loses it, November gains it.
		await postback(t, pb(`id=T1&commission=12&status=approved&occurred_at=2026-11-01T01:00:00Z`));
		expect(((await t.kv.get("conv:2026-10-31")) as any).by.programme).toMatchObject({ [t.storage.programmes!.all()[0]!.id]: { EUR: { count: 0, commission: 0, approved: 0 } } });
		expect(((await t.kv.get("conv:2026-11-01")) as any).by.page["/stay/feathers"].EUR).toEqual({ count: 1, commission: 1200, approved: 1200, amount: 0, sales: 0 });
		await postback(t, pb("id=T1&commission=-12&status=declined"));
		expect(((await t.kv.get("conv:2026-11-01")) as any).by.page["/stay/feathers"].EUR).toEqual({ count: 0, commission: 0, approved: 0, amount: 0, sales: 0 });
		const conv = t.storage.conversions!.all()[0]!.data as Record<string, unknown>;
		expect(conv).toMatchObject({ status: "declined", commission: -1200, currency: "EUR", occurredAt: "2026-11-01T01:00:00.000Z" });
		// Without a usable date, the conversion keeps its date; a new one takes today.
		await postback(t, pb("id=T2&commission=1&occurred_at=yesterday"));
		expect((t.storage.conversions!.all()[1]!.data as { occurredAt: string }).occurredAt.slice(0, 10)).toBe(new Date().toISOString().slice(0, 10));
		noOverrun(t);
	});

	it("postback: day-first dates when the site says so", async () => {
		const t = await setup({ dateOrder: "dmy" });
		await awin(t);
		await postback(t, pb("id=T1&commission=1&occurred_at=02/11/2026"));
		expect(t.storage.conversions!.all()[0]!.data).toMatchObject({ occurredAt: "2026-11-02T00:00:00.000Z" });
	});
});

describe("editor and admin routes", () => {
	it("saves programmes for administrators only, validating and auditing them", async () => {
		const t = await setup();
		expect(await api(t, "programmes/save", { name: "X", network: "booking" }, EDITOR)).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await api(t, "programmes/save", { name: "", network: "nope" })).toMatchObject({ ok: false, error: "INVALID_INPUT", fields: { name: expect.any(String), network: expect.any(String) } });
		expect(await api(t, "programmes/save", { id: "prg_missing", name: "X", network: "booking" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await api(t, "programmes/save", { name: "Booking", network: "booking" })).toEqual({ ok: false, error: "SETTING_MISSING:account.aid" });
		expect(await api(t, "programmes/save", { name: "Shop", network: "direct" })).toEqual({ ok: false, error: "HOSTS_REQUIRED" });
		expect(await api(t, "programmes/save", { name: "Shop", network: "direct", hosts: ["not_a host"] })).toEqual({ ok: false, error: "HOST_INVALID" });
		const tracked = await api(t, "programmes/save", { name: "Expedia", network: "tracked", autoLink: false });
		expect(tracked).toMatchObject({ ok: true });
		const shop = await api(t, "programmes/save", { name: "Shop", network: "direct", hosts: ["https://WWW.Shop.example/path", "shop.example", " "], params: { click_param: " sub ", unknown: "x" }, starts: "2026-01-01", ends: null, terms: "5%", organisationId: "org_1" });
		expect(shop).toMatchObject({ ok: true });
		expect(t.storage.programmes!.all().find((p) => p.id === shop.id)!.data).toMatchObject({ hosts: ["shop.example"], params: { click_param: "sub", template: "" }, starts: "2026-01-01", terms: "5%", organisationId: "org_1", autoLink: true, status: "active" });
		// An update keeps what it isn't given.
		await api(t, "programmes/save", { id: shop.id, name: "Shop 2", network: "direct", status: "paused" });
		expect(t.storage.programmes!.all().find((p) => p.id === shop.id)!.data).toMatchObject({ name: "Shop 2", hosts: ["shop.example"], params: { click_param: "sub" }, terms: "5%", status: "paused" });
		// A broken template is refused when active, with the setting named.
		expect(await api(t, "programmes/save", { id: shop.id, name: "Shop 2", network: "direct", status: "active", params: { template: "http://x/{url}" } })).toEqual({ ok: false, error: "SETTING_MISSING:template" });
		const list = await api(t, "programmes/list", {}, EDITOR);
		expect(list.programmes.map((p: { name: string }) => p.name)).toEqual(["Expedia", "Shop 2"]);
		const actions = t.storage.audit!.all().map((a) => (a.data as { action: string }).action);
		expect(actions).toEqual(expect.arrayContaining(["affiliates.programme.create", "affiliates.programme.update"]));
	});

	it("creates managed links on the merchant's hosts with unique, valid paths", async () => {
		const t = await setup();
		const id = await awin(t);
		const tracked = (await api(t, "programmes/save", { name: "Expedia", network: "tracked", hosts: ["expedia.co.uk"], autoLink: false })).id;
		expect(await api(t, "links/create", { destination: "ftp://sykescottages.co.uk/x" })).toEqual({ ok: false, error: "DESTINATION_INVALID" });
		expect(await api(t, "links/create", { destination: "nope" })).toMatchObject({ error: "INVALID_INPUT" });
		const auto = await api(t, "links/create", { destination: "https://www.sykescottages.co.uk/cottage/1", name: "The Old Barn!" }, EDITOR);
		expect(auto).toMatchObject({ ok: true, path: expect.stringMatching(/^\/go\/the-old-barn-[0-9a-f]{4}$/), programmeId: id });
		const fromHost = await api(t, "links/create", { destination: "https://sykescottages.co.uk/" });
		expect(fromHost.slug).toMatch(/^sykescottages-co-uk-/);
		expect(await api(t, "links/create", { destination: "https://sykescottages.co.uk/", slug: "u" })).toEqual({ ok: false, error: "SLUG_INVALID" });
		expect(await api(t, "links/create", { destination: "https://sykescottages.co.uk/", slug: "a" })).toEqual({ ok: false, error: "SLUG_INVALID" });
		// A network-built tracked link may go anywhere: the network built it.
		expect(await api(t, "links/create", { destination: "https://www.expedia.co.uk/Hotel.h1?affcid=x", programmeId: tracked, slug: "hotel" })).toMatchObject({ ok: true });
		const page1 = await api(t, "links/list", {}, EDITOR);
		expect(page1.links).toHaveLength(3);
		expect(page1.cursor).toBeNull();
		expect((await api(t, "links/list", { cursor: 5 })).ok).toBe(true);
		const decorated = await api(t, "links/decorate", { urls: ["https://www.expedia.co.uk/Hotel.h1?affcid=x", "https://sykescottages.co.uk/a", "https://example.com/go/hotel", "https://plain.example/"] });
		expect(decorated.links.map((l: { href: string }) => l.href)).toEqual(["/go/hotel", `/go/u?to=${encodeURIComponent("https://sykescottages.co.uk/a")}`, "/go/hotel", "https://plain.example/"]);
		expect(await api(t, "links/decorate", { urls: Array.from({ length: 51 }, () => "x") })).toMatchObject({ error: "INVALID_INPUT" });
	});

	it("reports and lists conversions and pages", async () => {
		const t = await setup();
		await awin(t);
		const cid = clickRef((await click(t, { to: "https://sykescottages.co.uk/" })).url);
		await postback(t, pb(`id=T1&click=${cid}&commission=10&status=approved`));
		await postback(t, pb(`id=T2&commission=5`));
		await t.kv.set("day:2020-01-01", { clicks: 9, byProgramme: { x: 9 }, byPage: {} });
		await t.kv.set("conv:2020-01-01", { total: { GBP: { count: 1, commission: 1, approved: 0, amount: 0, sales: 0 } }, by: { programme: { x: { GBP: { count: 1, commission: 1, approved: 0, amount: 0, sales: 0 } } } } });
		const rep = await api(t, "report", {}, EDITOR);
		expect(rep).toMatchObject({ ok: true, days: 30, clicks: 1 });
		expect(rep.programmes.map((p: { name: string }) => p.name)).toEqual(["Sykes Cottages", "Unmatched"]);
		expect(rep.pages).toEqual([{ page: "/stay/feathers", clicks: 1, earnings: { GBP: { count: 1, commission: 1000 } } }]);
		expect((await api(t, "report", { days: 5000 })).ok).toBe(false);
		const year = await api(t, "report", { days: 400 });
		expect(year.programmes.map((p: { name: string }) => p.name)).toContain("Sykes Cottages");
		const approved = await api(t, "conversions/list", { status: "approved" }, EDITOR);
		expect(approved.conversions.map((c: { externalId: string }) => c.externalId)).toEqual(["T1"]);
		const one = await api(t, "conversions/list", { limit: 1 });
		expect(one.cursor).toEqual(expect.any(String));
		expect((await api(t, "conversions/list", { cursor: one.cursor })).conversions).toHaveLength(1);
		expect(await api(t, "conversions/list", { status: "lost" })).toMatchObject({ error: "INVALID_INPUT" });
		expect((await api(t, "pages", {})).pages).toEqual([]);
		expect(await api(t, "pages", { host: "x".repeat(300) })).toMatchObject({ error: "INVALID_INPUT" });
	});
});

describe("MCP tools", () => {
	it("point at routes that exist", () => {
		for (const tool of Object.values(plugin.mcp!.tools as Record<string, { route: string }>)) expect(plugin.routes![tool.route]).toBeDefined();
	});
});

describe("background runs", () => {
	it("leave no overrun on a quiet site", async () => {
		const t = await setup();
		await cron(t, "minute");
		await cron(t, "daily");
		await runHook(t, plugin, "cron", { name: "other" });
		noOverrun(t);
	});

	it("sweep expired rate-limit rows from storage every minute", async () => {
		const t = await setup();
		await t.ctx.storage.rate_limits.put("x:60:abc", { slot: 1, count: 3, expiresAt: Date.now() - 1000 });
		await t.ctx.storage.rate_limits.put("y:60:abc", { slot: 1, count: 3, expiresAt: Date.now() + 60_000 });
		await cron(t, "minute");
		expect(t.storage.rate_limits!.all().map((r) => r.id)).toEqual(["y:60:abc"]);
	});
});


describe("programme dates and link health edges", () => {
	it("a programme outside its dates is inactive, so its links go untracked", async () => {
		const t = await setup();
		const id = await awin(t);
		await api(t, "links/create", { destination: "https://sykescottages.co.uk/x", slug: "x-link" });
		await api(t, "programmes/save", { id, name: "Sykes Cottages", network: "awin", starts: "2999-01-01" });
		expect(await click(t, { slug: "x-link" })).toMatchObject({ tracked: false });
		await api(t, "programmes/save", { id, name: "Sykes Cottages", network: "awin", starts: null, ends: "2000-01-01" });
		expect(await click(t, { slug: "x-link" })).toMatchObject({ tracked: false });
		expect(await click(t, { to: "https://sykescottages.co.uk/x" })).toEqual({ ok: false, error: "NOT_FOUND" });
	});

	it("records an unreachable destination, and starts over after a cursor the store refuses", async () => {
		const t = await setup({}, { fetch: () => Promise.reject(new Error("dns")) });
		await awin(t);
		await api(t, "links/create", { destination: "https://sykescottages.co.uk/x", slug: "x-link" });
		await t.kv.set("health:cursor", "not-a-cursor");
		await cron(t, "daily");
		expect(await t.kv.get("health:cursor")).toBeNull();
		await cron(t, "daily");
		expect((t.storage.links!.all()[0]!.data as { health: unknown }).health).toMatchObject({ status: null });
		noOverrun(t);
	});

	it("unexpected errors while saving a programme are INTERNAL", async () => {
		const t = await setup();
		await submit(t, "account:booking", { aid: "1" });
		t.ctx.kv.get = async () => {
			throw new Error("down");
		};
		expect(await api(t, "programmes/save", { name: "B", network: "booking" })).toEqual({ ok: false, error: "INTERNAL" });
	});
});
