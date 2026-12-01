import { afterEach, describe, expect, it } from "vitest";

import { createPluginRuntimeTestHost, type PluginRuntimeTestHost } from "@emdash-cms/plugin-test";

let host: PluginRuntimeTestHost | undefined;

afterEach(async () => {
	if (host) {
		// The call budget: no route, hook or cron run may need more host calls than a sandbox allows.
		const over = (await host.inspect.kv.list()).filter((e) => e.id.startsWith("kit:over:"));
		await host.dispose();
		host = undefined;
		expect(over.map((o) => o.id)).toEqual([]);
	}
});

const KEY = "test-server-key-0123456789abcdef";
const ADMIN = { id: "user_admin", email: "admin@example.com", name: "Admin", role: 50, createdAt: "2026-01-01" };

async function setup() {
	host = await createPluginRuntimeTestHost({ site: { name: "Example", url: "https://example.com" } });
	await host.fixtures.plugin.setting("serverKey", KEY);
	await host.fixtures.plugin.setting("webhookSecret", "whsec_test");
	await host.actions.plugin.activate();
	return host;
}

const api = (h: PluginRuntimeTestHost, route: string, body: unknown = {}) => h.transport.invokeRoute(route, body, { method: "POST", user: ADMIN }) as Promise<Record<string, any>>;

const human = { userAgent: "Mozilla/5.0 (Macintosh) Safari/605", ip: "203.0.113.9", referer: "https://news.example.org/story", country: "GB", human: true };
async function visit(h: PluginRuntimeTestHost, code: string, extra: Record<string, unknown> = {}, key = KEY) {
	const res = await h.actions.routes.request("resolve", { method: "POST", headers: { "x-server-key": key }, body: { code, visitor: human, ...extra } });
	return ((await res.json()) as { data: Record<string, any> }).data;
}

describe("creating links", () => {
	it("makes a readable random code, refuses a taken one, and records who did it", async () => {
		const h = await setup();
		const a = await api(h, "links/create", { target: "https://example.org/whats-on", title: "What's on" });
		expect(a.link.code).toMatch(/^[a-hj-km-np-z2-9]{7}$/);
		expect(a.link.path).toBe(`/s/${a.link.code}`);
		await api(h, "links/create", { target: "https://example.org/a", code: "spring" });
		expect(await api(h, "links/create", { target: "https://example.org/b", code: "spring" })).toEqual({ ok: false, error: "CODE_TAKEN" });
		const [entry] = (await h.inspect.storage.list<{ actor: string; action: string }>("audit")).filter((e) => e.data.action === "shortlink.create");
		expect(entry?.data.actor).toBe("user_admin");
	});

	it("refuses bad targets with field-level codes", async () => {
		const h = await setup();
		await h.fixtures.collection({ slug: "posts", label: "Posts" });
		expect(await api(h, "links/create", { target: "javascript:alert(1)" })).toEqual({ ok: false, error: "TARGET_INVALID" });
		expect(await api(h, "links/create", { target: "posts:nope" })).toEqual({ ok: false, error: "ENTRY_NOT_FOUND" });
		expect(await api(h, "links/create", { target: "https://ok.example", code: "Bad Code!" })).toEqual({ ok: false, error: "CODE_INVALID" });
		expect((await api(h, "links/create", { target: "https://ok.example", expiresOn: "tomorrow" })).error).toBe("INVALID_INPUT");
	});
});

describe("resolving", () => {
	it("needs the server key, so browsers can't inflate counts or probe codes", async () => {
		const h = await setup();
		await api(h, "links/create", { target: "https://example.org/a", code: "spring" });
		expect(await visit(h, "spring", {}, "wrong")).toEqual({ ok: false, error: "FORBIDDEN" });
	});

	it("applies the link's UTM tags last and passes through only allow-listed visitor parameters", async () => {
		const h = await setup();
		await api(h, "links/create", { target: "https://partner.example/book?id=7", code: "leaflet", utmSource: "leaflet", utmMedium: "print" });
		const r = await visit(h, "leaflet", { query: "utm_source=spam&redirect=https://evil.example&ref=qr&gclid=abc" });
		const u = new URL(r.url);
		expect(u.searchParams.get("utm_source")).toBe("leaflet");
		expect(u.searchParams.get("utm_medium")).toBe("print");
		expect(u.searchParams.get("ref")).toBe("qr");
		expect(u.searchParams.get("gclid")).toBe("abc");
		expect(u.searchParams.has("redirect")).toBe(false);
		expect(u.searchParams.get("id")).toBe("7");
	});

	it("prefers a site's own code, then a shared one, then the fallback", async () => {
		const h = await setup();
		await api(h, "links/create", { target: "https://shared.example", code: "visit" });
		await api(h, "links/create", { target: "https://south-bay.example", code: "visit", scope: "south" });
		expect((await visit(h, "visit", { scope: "south" })).url).toBe("https://south-bay.example/");
		expect((await visit(h, "visit", { scope: "north" })).url).toBe("https://shared.example/");
		expect(await visit(h, "nothing")).toMatchObject({ status: "missing", url: "/" });
	});

	it("counts people once a minute per address, never bots or HEAD, and keeps clicks across disable", async () => {
		const h = await setup();
		await api(h, "links/create", { target: "https://example.org/a", code: "spring" });
		await visit(h, "spring");
		await visit(h, "spring"); // same IP inside a minute
		await visit(h, "spring", { visitor: { ...human, ip: "198.51.100.4", human: true }, query: "qr=1" });
		await visit(h, "spring", { visitor: { ...human, userAgent: "Slackbot", human: false } });
		await visit(h, "spring", { method: "HEAD" });
		const got = await api(h, "links/get", { code: "spring" });
		expect(got.link.clicks).toBe(2);
		expect(got.report).toMatchObject({ total: 2, qr: 1, bots: 1 });
		expect(got.report.countries).toEqual([["GB", 2]]);
		expect(got.report.referrers).toEqual([["news.example.org", 2]]);

		await api(h, "links/update", { code: "spring", changes: { status: "disabled" } });
		expect(await visit(h, "spring")).toMatchObject({ status: "inactive", url: "/" });
		expect((await api(h, "links/get", { code: "spring" })).link).toMatchObject({ status: "disabled", clicks: 2 });
	});

	it("keeps one repeat-click row per address in the rate_limits collection and sweeps it from cron", async () => {
		const h = await setup();
		await api(h, "links/create", { target: "https://example.org/a", code: "busy" });
		for (let i = 0; i < 3; i++) await visit(h, "busy");
		expect(await h.inspect.storage.list("rate_limits")).toHaveLength(1);
		expect((await h.inspect.kv.list()).filter((e) => e.id.startsWith("kit:rl:"))).toEqual([]);
		await h.transport.invokeHook("cron", { name: "minute", scheduledAt: new Date().toISOString() });
		expect((await api(h, "links/get", { code: "busy" })).link.clicks).toBe(1);
	});

	it("tells the site which redirect status to use", async () => {
		const h = await setup();
		await h.fixtures.plugin.setting("redirectStatus", "301");
		await api(h, "links/create", { target: "https://example.org/a", code: "perm" });
		expect(await visit(h, "perm")).toMatchObject({ status: "active", redirect: 301 });
	});

	it("sends expired links to the fallback", async () => {
		const h = await setup();
		await api(h, "links/create", { target: "https://example.org/old", code: "old", expiresOn: "2020-01-01" });
		expect(await visit(h, "old")).toMatchObject({ status: "inactive" });
	});
});

describe("admin", () => {
	it("shows an empty state, then pages through links and opens one with a QR code", async () => {
		const h = await setup();
		expect(JSON.stringify(await h.admin.loadPage("/links"))).toContain("No short links yet");
		for (let i = 0; i < 3; i++) await api(h, "links/create", { target: `https://example.org/${i}`, code: `page-${i}` });
		const list = JSON.stringify(await h.admin.loadPage("/links"));
		expect(list).toContain("/s/page-2");
		const detail = await h.admin.submit("/links", "open", { id: "sl___page-1" });
		const qr = JSON.stringify(detail).match(/\/qr\?t=([^"]+)"/)?.[1];
		expect(qr).toBeTruthy();
		const png = await h.actions.routes.request("qr", { method: "GET", url: `https://example.com/_emdash/api/plugins/shortlinks/qr?t=${qr}` });
		expect(png.headers.get("content-type")).toBe("image/png");
		expect([...new Uint8Array(await png.arrayBuffer()).slice(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
		const forged = await h.actions.routes.request("qr", { method: "GET", url: "https://example.com/_emdash/api/plugins/shortlinks/qr?t=qr.x.9999999999.abc" });
		expect(forged.status).toBe(403);
	});

	it("asks before deleting, then removes the link and its statistics", async () => {
		const h = await setup();
		await api(h, "links/create", { target: "https://example.org/a", code: "gone" });
		await visit(h, "gone");
		const detail = JSON.stringify(await h.admin.submit("/links", "open", { id: "sl___gone" }));
		expect(detail).toContain("can't be undone");
		await h.admin.act("/links", "delete", { value: "sl___gone" });
		expect(await h.inspect.storage.list("links")).toHaveLength(0);
		expect(await h.inspect.storage.list("stats")).toHaveLength(0);
	});

	it("imports CSV in budgeted batches and exports it again from a signed link", async () => {
		const h = await setup();
		const rows = Array.from({ length: 12 }, (_, i) => `https://example.org/${i},bulk-${i},Bulk ${i}`).join("\n");
		await h.admin.submit("/import", "import", { csv: `target,code,title\n${rows}\nnot-a-url,bad-row,Bad\n` });
		// The first batch stops at the call budget rather than doing everything at once.
		const firstBatch = (await h.inspect.storage.list("links")).length;
		expect(firstBatch).toBeGreaterThan(0);
		expect(firstBatch).toBeLessThan(12);
		for (let i = 0; i < 6; i++) await h.admin.act("/import", "import_work");
		expect(await h.inspect.storage.list("links")).toHaveLength(12);
		const view = JSON.stringify(await h.admin.loadPage("/import"));
		expect(view).toContain("12 of 13 rows done, 1 skipped");
		const t = view.match(/\/export\?t=([^"]+)"/)?.[1];
		const csv = await (await h.actions.routes.request("export", { method: "GET", url: `https://example.com/_emdash/api/plugins/shortlinks/export?t=${t}` })).text();
		expect(csv.split("\r\n").filter(Boolean)).toHaveLength(13);
		expect(csv.split("\r\n")[0]).toContain("code,scope,path,target");
	});
});

describe("webhooks", () => {
	it("queues an event on create and delivers it signed from cron", async () => {
		const h = await setup();
		await h.admin.submit("/webhooks", "kit:webhook_add", { url: "https://hooks.example.net/in", events: "shortlink.*" });
		await h.http.respond("https://hooks.example.net/in", new Response("ok", { status: 200 }));
		await api(h, "links/create", { target: "https://example.org/a", code: "hooked" });
		await h.transport.invokeHook("cron", { name: "minute", scheduledAt: new Date().toISOString() });
		const [req] = h.http.requests().filter((r) => r.url === "https://hooks.example.net/in");
		expect(req?.headers["x-webhook-event"]).toBe("shortlink.created");
		expect(req?.headers["x-webhook-signature"]).toMatch(/^t=\d+,v1=[0-9a-f]{64}$/);
		expect(JSON.parse(new TextDecoder().decode(req!.body)).data).toMatchObject({ code: "hooked", path: "/s/hooked" });
		const [d] = await h.inspect.storage.list<{ status: string }>("deliveries");
		expect(d?.data.status).toBe("delivered");
	});

	it("refuses http webhook URLs", async () => {
		const h = await setup();
		expect(JSON.stringify(await h.admin.submit("/webhooks", "kit:webhook_add", { url: "http://insecure.example", events: "*" }))).toContain("must start with https://");
	});
});
