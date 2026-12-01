import { afterEach, describe, expect, it, vi } from "vitest";

import { shortlinkRoute } from "../../src/astro";
import { api, cron, human, overruns, setup, submit, text, visit } from "./helpers";

// Each test here failed before the fix it names.

afterEach(() => {
	vi.useRealTimers();
});

const astroCtx = (path: string, answer: unknown) => {
	const url = new URL(`https://example.com${path}`);
	return {
		params: { code: url.pathname.split("/").pop() },
		request: new Request(url, { headers: { "user-agent": human.userAgent } }),
		url,
		locals: { emdash: { handlePublicPluginApiRoute: async () => ({ data: answer }) } },
	};
};

describe("fixed bugs", () => {
	it("a long user agent, referrer or query string still gets the visitor to the link", async () => {
		const t = await setup();
		await api(t, "links/create", { target: "https://example.org/a", code: "spring" });
		expect(await visit(t, "spring", { visitor: { ...human, userAgent: "x".repeat(900) } })).toMatchObject({ ok: true, status: "active" });
		expect(await visit(t, "spring", { visitor: { ...human, referer: `https://ref.example/?${"q".repeat(3000)}` } })).toMatchObject({ ok: true, status: "active" });
		const long = await visit(t, "spring", { query: `ref=leaflet&pad=${"p".repeat(3000)}` });
		expect(long).toMatchObject({ ok: true, status: "active" });
		expect(new URL(long.url).searchParams.get("ref")).toBe("leaflet");
	});

	it("the site route never answers with a protocol-relative Location (open redirect)", async () => {
		const { GET } = shortlinkRoute({ key: "k" });
		const entry = await GET(astroCtx("/s/spring", { status: "active", url: "https://example.com//evil.example/x", entry: true }) as never);
		expect(entry.headers.get("location")).not.toMatch(/^\/\//);
		const backslash = await GET(astroCtx("/s/spring", { status: "active", url: "/\\evil.example" }) as never);
		expect(backslash.headers.get("location")).toBe("/");
	});

	it("finds a site's link whatever the case of the scope given to links/get, update and delete", async () => {
		const t = await setup();
		await api(t, "links/create", { target: "https://example.org/a", code: "visit", scope: "south" });
		expect(await api(t, "links/get", { code: "visit", scope: "South" })).toMatchObject({ ok: true, link: { scope: "south" } });
		expect(await api(t, "links/update", { code: "visit", scope: " SOUTH ", changes: { title: "Hi" } })).toMatchObject({ ok: true });
		expect(await api(t, "links/list", { scope: "South" })).toMatchObject({ links: [{ code: "visit" }] });
		expect(await api(t, "links/delete", { code: "visit", scope: "South" })).toEqual({ ok: true });
	});

	it("statistics retention at the end of a month keeps the months it should", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-03-31T12:00:00Z"));
		const t = await setup({ statsMonths: 1 });
		await t.storage.stats!.put("sl___a:2026-02", { linkId: "sl___a", month: "2026-02", days: {}, qr: 0, bots: 0, countries: {}, referrers: {} });
		await t.storage.stats!.put("sl___a:2026-01", { linkId: "sl___a", month: "2026-01", days: {}, qr: 0, bots: 0, countries: {}, referrers: {} });
		await cron(t, "daily");
		expect(t.storage.stats!.all().map((r) => r.id)).toEqual(["sl___a:2026-02"]);
	});

	it("retention and deleting a link keep up with more than 50 monthly documents", async () => {
		const t = await setup({ statsMonths: 1 });
		await api(t, "links/create", { target: "https://example.org/a", code: "many" });
		const docs = Array.from({ length: 70 }, (_, i) => {
			const month = `20${String(10 + Math.floor(i / 12)).padStart(2, "0")}-${String((i % 12) + 1).padStart(2, "0")}`;
			return { id: `sl___many:${month}`, data: { linkId: "sl___many", month, days: {}, qr: 0, bots: 0, countries: {}, referrers: {} } };
		});
		await t.storage.stats!.putMany(docs);
		await api(t, "links/delete", { code: "many" });
		expect(t.storage.stats!.all()).toHaveLength(0);

		const others = Array.from({ length: 180 }, (_, i) => ({ id: `sl___x${i}:2020-01`, data: { linkId: `sl___x${i}`, month: "2020-01", days: {}, qr: 0, bots: 0, countries: {}, referrers: {} } }));
		await t.storage.stats!.putMany(others);
		await cron(t, "daily");
		expect(t.storage.stats!.all()).toHaveLength(0);
		expect(overruns(t)).toEqual([]);
	});

	it("caps the import queue, not just each paste", async () => {
		const t = await setup();
		const csv = `target,code\n${Array.from({ length: 5000 }, (_, i) => `https://example.org/${i},c-${i}`).join("\n")}`;
		await submit(t, "import", { csv });
		await submit(t, "import", { csv });
		const q = (await t.kv.get<{ total: number; rows: unknown[] }>("import:queue"))!;
		expect(q.rows.length).toBeLessThanOrEqual(5000);
	});

	it("a malformed per-site address setting doesn't break the link's page", async () => {
		const t = await setup({ scopeOrigins: '{"south": 42}' });
		await api(t, "links/create", { target: "https://example.org/a", code: "visit", scope: "south" });
		const view = await submit(t, "open", { id: "sl_south_visit" });
		expect(view.toast).toBeUndefined();
		expect(text(view)).toContain("QR code for https://example.com/s/visit");
	});
});
