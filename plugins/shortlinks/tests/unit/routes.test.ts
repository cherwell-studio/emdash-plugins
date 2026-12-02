import { callRoute, routeHandler } from "@cherwell/emdash-kit/testing";
import { signLink } from "@cherwell/emdash-kit";
import { afterEach, describe, expect, it, vi } from "vitest";

import { api, human, overruns, plugin, setup, visit } from "./helpers";

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const header = (res: { headers: Array<[string, string]> }, name: string) => res.headers.find(([k]) => k === name)?.[1];

describe("short links, unit", () => {
	it("creates a link and resolves it within the call budget", async () => {
		const t = await setup();
		const made = await api(t, "links/create", { target: "https://example.org/a", code: "spring" });
		expect(made).toMatchObject({ ok: true });
		t.calls.reset();
		expect(await visit(t, "spring")).toMatchObject({ ok: true, status: "active", url: "https://example.org/a", redirect: 302 });
		expect(t.calls.count).toBeLessThanOrEqual(28);
	});

	it("refuses a wrong server key and unknown codes", async () => {
		const t = await setup();
		expect(await visit(t, "spring", {}, "wrong")).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await visit(t, "nope-code")).toMatchObject({ ok: true, status: "missing" });
	});
});

describe("resolve", () => {
	it("refuses everything until a server key is set, and with no key header", async () => {
		const t = await setup({ serverKey: "" });
		expect(await visit(t, "spring")).toEqual({ ok: false, error: "FORBIDDEN" });
		const u = await setup();
		expect(await callRoute(u, plugin, "resolve", { code: "spring" }, { headers: {} })).toEqual({ ok: false, error: "FORBIDDEN" });
	});

	it("answers INVALID_INPUT for malformed input and missing for codes that can't exist", async () => {
		const t = await setup();
		expect(await visit(t, "x".repeat(40))).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(await visit(t, "a_b")).toMatchObject({ status: "missing", url: "/" });
		expect(await visit(t, "-ab")).toMatchObject({ status: "missing" });
	});

	it("never passes visitor parameters that aren't allow-listed, never lets them replace the target's own, and clips values", async () => {
		const t = await setup({ passParams: "ref, id" });
		await api(t, "links/create", { target: "https://partner.example/book?id=7#top", code: "book", utmCampaign: "spring" });
		const r = await visit(t, "book", { query: `id=666&ref=${"r".repeat(300)}&gclid=x&utm_campaign=evil&next=javascript:alert(1)` });
		const u = new URL(r.url);
		expect(u.searchParams.get("id")).toBe("7");
		expect(u.searchParams.get("ref")).toHaveLength(200);
		expect(u.searchParams.has("gclid")).toBe(false);
		expect(u.searchParams.has("next")).toBe(false);
		expect(u.searchParams.get("utm_campaign")).toBe("spring");
		expect(u.hash).toBe("#top");
	});

	it("sends entry links to the entry's current address, and to the fallback when it has none", async () => {
		const publicUrls: Record<string, string> = { "posts:p1": "https://example.com/news/first" };
		const t = await setup({ fallback: "/gone" }, { content: { posts: [{ id: "p1", slug: "first", data: { title: "First post" } }, { id: "p2", slug: "second", data: {} }] }, publicUrls });
		expect(await api(t, "links/create", { target: "posts:p1", code: "news", utmSource: "mail" })).toMatchObject({ ok: true });
		expect(await visit(t, "news")).toMatchObject({ url: "https://example.com/news/first?utm_source=mail", entry: true });
		// The entry moves: the link follows.
		publicUrls["posts:p1"] = "https://example.com/stories/first";
		expect((await visit(t, "news")).url).toBe("https://example.com/stories/first?utm_source=mail");
		await api(t, "links/create", { target: "posts:p2", code: "draft" });
		expect((await visit(t, "draft", { query: "ref=x" })).url).toBe("/gone?ref=x");
		// A failing lookup is the fallback too, never an error.
		t.ctx.content.getPublicUrl = async () => {
			throw new Error("down");
		};
		expect(await visit(t, "news")).toMatchObject({ ok: true, status: "active", url: "/gone?utm_source=mail" });
	});

	it("uses the redirect status setting for live links", async () => {
		const t = await setup({ redirectStatus: "301" });
		await api(t, "links/create", { target: "https://example.org/a", code: "perm" });
		expect(await visit(t, "perm")).toMatchObject({ redirect: 301 });
	});

	it("treats a link as expired after the end of its day in the site's time zone", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-06-30T12:00:00Z"));
		const t = await setup({ timeZone: "America/New_York" });
		await api(t, "links/create", { target: "https://example.org/a", code: "june", expiresOn: "2026-06-30" });
		expect((await api(t, "links/get", { code: "june" })).link.expiresAt).toBe("2026-07-01T03:59:59Z");
		vi.setSystemTime(new Date("2026-07-01T03:00:00Z")); // 11pm in New York
		expect(await visit(t, "june")).toMatchObject({ status: "active" });
		vi.setSystemTime(new Date("2026-07-01T04:00:01Z"));
		expect(await visit(t, "june")).toMatchObject({ status: "inactive", url: "/" });
		expect((await api(t, "links/get", { code: "june" })).link.status).toBe("expired");
	});

	it("counts people once per window per address, everyone when the window is 0, and bots apart", async () => {
		const t = await setup();
		await api(t, "links/create", { target: "https://example.org/a", code: "spring" });
		for (let i = 0; i < 3; i++) await visit(t, "spring");
		await visit(t, "spring", { visitor: { ...human, ip: null } });
		await visit(t, "spring", { visitor: { userAgent: "Slackbot", human: false } });
		await visit(t, "spring", { method: "HEAD" });
		await visit(t, "spring", { visitor: undefined });
		const got = await api(t, "links/get", { code: "spring" });
		expect(got.link.clicks).toBe(2);
		expect(got.report).toMatchObject({ total: 2, bots: 2 });

		const u = await setup({ repeatSeconds: 0 });
		await api(u, "links/create", { target: "https://example.org/a", code: "every" });
		for (let i = 0; i < 3; i++) await visit(u, "every");
		expect((await api(u, "links/get", { code: "every" })).link.clicks).toBe(3);
		expect(u.storage.rate_limits!.all()).toHaveLength(0);
	});

	it("keeps one rate-limit row per link and address however busy the link is", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		const start = Date.parse("2026-06-01T09:00:00Z");
		vi.setSystemTime(new Date(start));
		const t = await setup();
		await api(t, "links/create", { target: "https://example.org/a", code: "busy" });
		for (let i = 0; i < 5; i++) {
			vi.setSystemTime(new Date(start + i * 61_000));
			await visit(t, "busy");
			await visit(t, "busy");
		}
		expect(t.storage.rate_limits!.all()).toHaveLength(1);
		expect(t.kv.keys("kit:rl:")).toEqual([]);
		expect((await api(t, "links/get", { code: "busy" })).link.clicks).toBe(5);
	});

	it("records countries and referrer hosts unless turned off, and only well-formed ones", async () => {
		const t = await setup({ repeatSeconds: 0 });
		await api(t, "links/create", { target: "https://example.org/a", code: "geo" });
		await visit(t, "geo", { visitor: { ...human, country: "gb", referer: "https://www.news.example.org/x" } });
		await visit(t, "geo", { visitor: { ...human, country: "T1", referer: "not a url" } });
		await visit(t, "geo", { visitor: { ...human, country: null, referer: null } });
		const r = (await api(t, "links/get", { code: "geo" })).report;
		expect(r.countries).toEqual([["GB", 1]]);
		expect(r.referrers).toEqual([["news.example.org", 1]]);

		const u = await setup({ recordCountries: false, recordReferrers: "false" });
		await api(u, "links/create", { target: "https://example.org/a", code: "geo" });
		await visit(u, "geo");
		expect((await api(u, "links/get", { code: "geo" })).report).toMatchObject({ total: 1, countries: [], referrers: [] });
	});

	it("counts QR scans, caps referrer hosts per month, and books clicks on the site's calendar day", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-06-30T23:30:00Z")); // 1 July in Paris
		const t = await setup({ repeatSeconds: 0, timeZone: "Europe/Paris" });
		await api(t, "links/create", { target: "https://example.org/a", code: "scan" });
		await visit(t, "scan", { query: "qr=1" });
		for (let i = 0; i < 55; i++) await visit(t, "scan", { visitor: { ...human, referer: `https://r${i}.example/` } });
		const doc = t.storage.stats!.all()[0]!.data as { month: string; days: Record<string, number>; referrers: Record<string, number>; qr: number };
		expect(doc.month).toBe("2026-07");
		expect(doc.days).toEqual({ "01": 56 });
		expect(doc.qr).toBe(1);
		expect(Object.keys(doc.referrers)).toHaveLength(50);
		const r = (await api(t, "links/get", { code: "scan", days: 2 })).report;
		expect(r.series).toEqual([
			["2026-06-30", 0],
			["2026-07-01", 56],
		]);
		expect(r.referrers).toHaveLength(5);
	});

	it("still redirects when counting fails, and logs it", async () => {
		const t = await setup();
		await api(t, "links/create", { target: "https://example.org/a", code: "spring" });
		t.ctx.storage.stats.getVersioned = async () => {
			throw new Error("D1_ERROR: busy");
		};
		expect(await visit(t, "spring")).toMatchObject({ ok: true, status: "active" });
		expect(t.logs.some((l) => l.level === "error")).toBe(true);
	});

	it("gives up quietly when the monthly document keeps changing under it", async () => {
		const t = await setup();
		await api(t, "links/create", { target: "https://example.org/a", code: "race" });
		t.ctx.storage.stats.compareAndSet = async () => ({ applied: false });
		expect(await visit(t, "race")).toMatchObject({ status: "active" });
		expect((await api(t, "links/get", { code: "race" })).link.clicks).toBe(1);
	});

	it("a busy link's redirect stays inside the call budget on its most expensive path", async () => {
		const t = await setup({}, { content: { posts: [{ id: "p1", slug: "p", data: {} }] }, publicUrls: { "posts:p1": "https://example.com/p" } });
		await api(t, "links/create", { target: "posts:p1", code: "costly" });
		t.calls.reset();
		await visit(t, "costly", { scope: "north" }); // misses its own scope, then finds the shared one
		expect(t.calls.count).toBeLessThanOrEqual(14);
		expect(overruns(t)).toEqual([]);
	});

	it("hides unexpected errors behind INTERNAL", async () => {
		const t = await setup();
		t.ctx.storage.links.get = async () => {
			throw new Error("secret detail at db.internal");
		};
		expect(await visit(t, "spring")).toEqual({ ok: false, error: "INTERNAL" });
		expect(t.logs.find((l) => l.level === "error")?.data).toMatchObject({ where: "route:resolve" });
	});
});

describe("links routes", () => {
	it("creates with every field, defaulting the campaign to the UTM campaign", async () => {
		const t = await setup({ linkFields: JSON.stringify([{ key: "printRun", label: "Print run", type: "number" }]) });
		const res = await api(t, "links/create", { target: "https://example.org/a", code: "Full", title: "Full", utmSource: "s", utmMedium: "m", utmCampaign: "c", expiresOn: "2099-01-01", custom: { printRun: 500 } });
		expect(res.link).toMatchObject({ code: "full", campaign: "c", utm: { source: "s", medium: "m", campaign: "c" }, expiresAt: "2099-01-01T23:59:59Z", custom: { printRun: 500 }, status: "active" });
		expect(await api(t, "links/create", { target: "https://example.org/a", custom: { printRun: "lots" } })).toEqual({ ok: false, error: "INVALID_INPUT" });
		expect(await api(t, "links/create", { target: "https://example.org/a", scope: "bad scope" })).toEqual({ ok: false, error: "INVALID_INPUT" });
		expect(await api(t, "links/create", { target: "ftp://example.org/a" })).toEqual({ ok: false, error: "TARGET_INVALID" });
		expect(await api(t, "links/create", { target: "data:text/html,hi" })).toEqual({ ok: false, error: "TARGET_INVALID" });
		expect(await api(t, "links/create", { target: "https:" })).toEqual({ ok: false, error: "TARGET_INVALID" });
		expect(await api(t, "links/create", {})).toMatchObject({ ok: false, error: "INVALID_INPUT", fields: { target: expect.any(String) } });
	});

	it("labels entry targets with the entry's title or slug, and refuses missing entries", async () => {
		const t = await setup({}, { content: { posts: [{ id: "p1", slug: "first", data: { title: "First post" } }, { id: "p2", slug: "second", data: {} }] } });
		await api(t, "links/create", { target: "posts:p1", code: "one" });
		await api(t, "links/create", { target: "posts:p2", code: "two" });
		expect(t.storage.links!.all().map((l) => (l.data as { targetLabel: string }).targetLabel)).toEqual(["First post", "second"]);
		expect(await api(t, "links/create", { target: "posts:p9" })).toEqual({ ok: false, error: "ENTRY_NOT_FOUND" });
		t.ctx.content.get = async () => {
			throw new Error("no such table: ec_pages");
		};
		expect(await api(t, "links/create", { target: "pages:x" })).toEqual({ ok: false, error: "ENTRY_NOT_FOUND" });
	});

	it("makes codes from the configured alphabet and length, and never a reserved one", async () => {
		const t = await setup({ codeLength: 12, codeAlphabet: "ABCDEFGHJK-0", reservedCodes: "admin, Login" });
		const { link } = await api(t, "links/create", { target: "https://example.org/a" });
		expect(link.code).toMatch(/^[abcdefghjk0]{12}$/);
		expect(await api(t, "links/create", { target: "https://example.org/a", code: "login" })).toEqual({ ok: false, error: "CODE_RESERVED" });
		const u = await setup({ codeLength: 4, codeAlphabet: "abcdefghij", reservedCodes: "aaaa" });
		vi.spyOn(crypto, "getRandomValues").mockImplementation((a) => (a as Uint8Array).fill(0) as never);
		expect(await api(u, "links/create", { target: "https://example.org/a" })).toEqual({ ok: false, error: "CODE_EXHAUSTED" });
	});

	it("tries again when a random code is taken, and gives up after four", async () => {
		const t = await setup({ codeLength: 4, codeAlphabet: "abcdefghij" });
		vi.spyOn(crypto, "getRandomValues").mockImplementation((a) => (a as Uint8Array).fill(1) as never);
		expect((await api(t, "links/create", { target: "https://example.org/a" })).link.code).toBe("bbbb");
		expect(await api(t, "links/create", { target: "https://example.org/b" })).toEqual({ ok: false, error: "CODE_EXHAUSTED" });
	});

	it("lists newest first with filters and a cursor", async () => {
		const t = await setup();
		for (let i = 0; i < 5; i++) await api(t, "links/create", { target: `https://example.org/${i}`, code: `l-${i}`, campaign: i % 2 ? "odd" : "even", scope: i === 4 ? "south" : "" });
		await api(t, "links/update", { code: "l-0", changes: { status: "disabled" } });
		const first = await api(t, "links/list", { limit: 2 });
		expect(first.links.map((l: { code: string }) => l.code)).toEqual(["l-4", "l-3"]);
		const next = await api(t, "links/list", { limit: 2, cursor: first.cursor });
		expect(next.links.map((l: { code: string }) => l.code)).toEqual(["l-2", "l-1"]);
		expect((await api(t, "links/list", { campaign: "odd" })).links).toHaveLength(2);
		expect((await api(t, "links/list", { status: "disabled" })).links.map((l: { code: string }) => l.code)).toEqual(["l-0"]);
		expect((await api(t, "links/list", { scope: "" })).links).toHaveLength(4);
		expect((await api(t, "links/list", {})).cursor).toBeNull();
		expect(await api(t, "links/list", { limit: 500 })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
	});

	it("gets, updates and deletes, with NOT_FOUND for unknown codes", async () => {
		const t = await setup({}, { content: { posts: [{ id: "p1", slug: "p", data: { title: "P" } }] } });
		await api(t, "links/create", { target: "https://example.org/a", code: "edit", utmSource: "s", utmMedium: "m", expiresOn: "2099-01-01" });
		expect(await api(t, "links/get", { code: "nope" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await api(t, "links/get", { code: "edit", days: 0 })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		const up = await api(t, "links/update", { code: "EDIT", changes: { target: "posts:p1", title: "", campaign: "c", utmMedium: "", utmCampaign: "x", expiresOn: "", custom: {} } });
		expect(up.link).toMatchObject({ target: "posts:p1", title: null, campaign: "c", utm: { source: "s", campaign: "x" }, expiresAt: null });
		expect((await api(t, "links/update", { code: "edit", changes: { utmSource: "", utmCampaign: "" } })).link.utm).toBeNull();
		expect((await api(t, "links/update", { code: "edit", changes: { expiresOn: "2099-02-02" } })).link.expiresAt).toBe("2099-02-02T23:59:59Z");
		expect(await api(t, "links/update", { code: "edit", changes: { target: "posts:zz" } })).toEqual({ ok: false, error: "ENTRY_NOT_FOUND" });
		expect(await api(t, "links/update", { code: "nope", changes: {} })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await api(t, "links/update", { code: "edit" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		const audit = t.storage.audit!.all().map((a) => a.data as { action: string; before: unknown; after: unknown }).filter((a) => a.action === "shortlink.update");
		expect(audit[0]).toMatchObject({ before: { target: "https://example.org/a", title: null }, after: { target: "posts:p1", title: null } });
		expect(await api(t, "links/delete", { code: "edit" })).toEqual({ ok: true });
		expect(await api(t, "links/delete", { code: "edit" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await api(t, "links/delete", {})).toMatchObject({ ok: false, error: "INVALID_INPUT" });
	});

	it("refuses invalid custom values on update, and NOT_FOUND when the link goes mid-update", async () => {
		const t = await setup({ linkFields: JSON.stringify([{ key: "n", label: "N", type: "number" }]) });
		await api(t, "links/create", { target: "https://example.org/a", code: "cust" });
		expect(await api(t, "links/update", { code: "cust", changes: { custom: { n: "x" } } })).toEqual({ ok: false, error: "INVALID_INPUT" });
		expect((await api(t, "links/update", { code: "cust", changes: { custom: { n: 2 } } })).link.custom).toEqual({ n: 2 });
		t.ctx.storage.links.updateIf = async () => ({ applied: false });
		expect(await api(t, "links/update", { code: "cust", changes: { title: "x" } })).toEqual({ ok: false, error: "NOT_FOUND" });
	});

	it("emits webhooks for create, update and delete with the public view", async () => {
		const t = await setup();
		await t.storage.webhooks!.put("wh_1", { url: "https://hooks.example.net/in", events: ["shortlink.*"], active: true, createdAt: "2026-01-01" });
		await api(t, "links/create", { target: "https://example.org/a", code: "hook" });
		await api(t, "links/update", { code: "hook", changes: { title: "T" } });
		await api(t, "links/delete", { code: "hook" });
		const events = t.storage.deliveries!.all().map((d) => JSON.parse((d.data as { body: string }).body));
		expect(events.map((e) => e.event)).toEqual(["shortlink.created", "shortlink.updated", "shortlink.deleted"]);
		expect(events[1].data).toMatchObject({ code: "hook", path: "/s/hook", title: "T" });
		expect(events[0].data).not.toHaveProperty("createdBy");
	});

	it("declares MCP tools on the routes they call", () => {
		const tools = plugin.mcp!.tools as Record<string, { route: string; destructive: boolean }>;
		expect(Object.fromEntries(Object.entries(tools).map(([k, v]) => [k, [v.route, v.destructive]]))).toEqual({
			shortlinks_list: ["links/list", false],
			shortlink_get: ["links/get", false],
			shortlink_create: ["links/create", true],
			shortlink_update: ["links/update", true],
			shortlink_delete: ["links/delete", true],
		});
		for (const v of Object.values(tools)) expect(() => routeHandler(plugin, v.route)).not.toThrow();
	});
});

describe("qr and export", () => {
	it("draws a PNG for a signed link only, at the configured size", async () => {
		const t = await setup({ qrScale: 2, qrMargin: 0, qrLevel: "l" });
		const token = await signLink(t.ctx, "qr", "https://example.com/s/spring", 60);
		const res = await callRoute(t, plugin, "qr", { t: token }, { method: "GET" });
		expect(res.status).toBe(200);
		expect(header(res, "content-type")).toBe("image/png");
		const png = res.body.value as Uint8Array;
		expect([...png.slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
		const width = (p: Uint8Array) => new DataView(p.buffer, p.byteOffset).getUint32(16);
		expect(width(png) % 2).toBe(0);
		expect(width(png) / 2).toBeLessThanOrEqual(29);

		const big = await setup({ qrLevel: "H" });
		const tok = await signLink(big.ctx, "qr", "https://example.com/s/spring?x=1", 60);
		const res2 = await callRoute(big, plugin, "qr", { t: tok }, { method: "GET" });
		expect(width(res2.body.value)).toBeGreaterThan((25 + 8) * 8);

		expect((await callRoute(t, plugin, "qr", { t: "qr.x.9999999999.abc" })).status).toBe(403);
		expect((await callRoute(t, plugin, "qr", {})).status).toBe(403);
		const exportToken = await signLink(t.ctx, "export", "links", 60);
		expect((await callRoute(t, plugin, "qr", { t: exportToken })).status).toBe(403);
	});

	it("exports every link as CSV with UTM and custom columns, from a signed link only", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-05-04T10:00:00Z"));
		const t = await setup({ linkFields: JSON.stringify([{ key: "cost", label: "Cost", type: "text" }]) });
		await api(t, "links/create", { target: "https://example.org/a", code: "one", utmSource: "s", title: "=HYPERLINK(1)", custom: { cost: "x" } });
		await api(t, "links/create", { target: "https://example.org/b", code: "two", scope: "south" });
		const token = await signLink(t.ctx, "export", "links", 60);
		const res = await callRoute(t, plugin, "export", { t: token }, { method: "GET" });
		expect(header(res, "content-disposition")).toBe('attachment; filename="shortlinks-2026-05-04.csv"');
		const lines = (res.body.value as string).trim().split("\r\n");
		expect(lines[0]).toBe("code,scope,path,target,title,campaign,status,expiresAt,clicks,createdAt,utm_source,utm_medium,utm_campaign,custom_cost");
		expect(lines[1]).toContain("one,,/s/one,https://example.org/a,'=HYPERLINK(1)");
		expect(lines[2]).toContain("two,south,/s/two");
		expect((await callRoute(t, plugin, "export", { t: "export.bGlua3M.1.x" })).status).toBe(403);
		const qrToken = await signLink(t.ctx, "qr", "links", 60);
		expect((await callRoute(t, plugin, "export", { t: qrToken })).status).toBe(403);
	});

	it("exports 2,000 links per download in a sandbox, and more when the call budget is raised", async () => {
		const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `sl___c${i}`, data: { key: `|c${i}`, scope: "", code: `c${i}`, target: "https://example.org/", title: null, campaign: null, utm: null, status: "active", expiresAt: null, clicks: 0, createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(), updatedAt: "", createdBy: null, custom: {} } }));
		const t = await setup();
		await t.storage.links!.putMany(rows(2100));
		const token = await signLink(t.ctx, "export", "links", 60);
		const small = await callRoute(t, plugin, "export", { t: token });
		expect((small.body.value as string).trim().split("\r\n")).toHaveLength(2001);
		expect(overruns(t)).toEqual([]);
		t.settings.set("callBudget", 100);
		const big = await callRoute(t, plugin, "export", { t: token });
		expect((big.body.value as string).trim().split("\r\n")).toHaveLength(2101);
	});
});
