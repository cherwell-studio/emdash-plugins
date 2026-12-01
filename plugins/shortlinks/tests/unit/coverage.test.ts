import { describe, expect, it, vi } from "vitest";

import { shortlinkRoute } from "../../src/astro";
import { progress, work } from "../../src/importer";
import { settings } from "../../src/links";
import { api, overruns, setup, visit } from "./helpers";

describe("links: edge cases", () => {
	it("refuses a chosen code that isn't 3 to 32 letters, numbers and hyphens", async () => {
		const t = await setup();
		expect(await api(t, "links/create", { target: "https://ok.example", code: "Bad Code!" })).toEqual({ ok: false, error: "CODE_INVALID" });
		expect(t.storage.links!.all()).toEqual([]);
	});

	it("labels an entry with neither a title nor a slug as nothing", async () => {
		const t = await setup({}, { content: { posts: [{ id: "p9", data: {} }] } as never });
		expect(await api(t, "links/create", { target: "posts:p9", code: "bare" })).toMatchObject({ ok: true });
		expect((t.storage.links!.all()[0]!.data as { targetLabel: unknown }).targetLabel).toBeNull();
	});

	it("changes one tracking parameter and keeps the others", async () => {
		const t = await setup();
		await api(t, "links/create", { target: "https://example.org/a", code: "tagged", utmSource: "mail" });
		expect(await api(t, "links/update", { code: "tagged", changes: { utmMedium: "email" } })).toMatchObject({ ok: true });
		expect((await visit(t, "tagged")).url).toBe("https://example.org/a?utm_source=mail&utm_medium=email");
		await api(t, "links/create", { target: "https://example.org/b", code: "plain" });
		expect(await api(t, "links/update", { code: "plain", changes: { utmCampaign: "spring" } })).toMatchObject({ ok: true });
		expect((await visit(t, "plain")).url).toBe("https://example.org/b?utm_campaign=spring");
		expect(await overruns(t)).toEqual([]);
	});

	it("deletes more than a page of monthly statistics with the link", async () => {
		const t = await setup();
		await api(t, "links/create", { target: "https://example.org/a", code: "old" });
		const docs = Array.from({ length: 121 }, (_, i) => {
			const month = `${2016 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`;
			return { id: `sl___old:${month}`, data: { linkId: "sl___old", month, days: {}, qr: 0, bots: 0, countries: {}, referrers: {} } };
		});
		await t.storage.stats!.putMany(docs);
		expect(await api(t, "links/delete", { code: "old" })).toEqual({ ok: true });
		expect(t.storage.stats!.all()).toHaveLength(0);
		expect(await overruns(t)).toEqual([]);
	});

	it("cuts a long query with no parameter boundary at 2,000 characters", async () => {
		const t = await setup({ passParams: "ref" });
		await api(t, "links/create", { target: "https://example.org/a", code: "long" });
		expect(await visit(t, "long", { query: `ref=${"r".repeat(3000)}` })).toMatchObject({ ok: true, status: "active" });
	});
});

describe("importer: edge cases", () => {
	it("labels a failing row with neither code nor target as a row", async () => {
		const t = await setup();
		await t.kv.set("import:queue", { rows: [{ title: "No target" }], done: 0, skipped: 0, total: 1, actor: null, errors: [] });
		await work(t.ctx, await settings(t.ctx));
		expect(await progress(t.ctx)).toMatchObject({ skipped: 1, errors: ["row: INVALID_INPUT"] });
	});
});

describe("site route: edge cases", () => {
	it("sends no user agent when the visitor has none", async () => {
		const call = vi.fn(async (_id: string, _m: string, _p: string, _req: Request) => ({ data: { status: "active", url: "/x" } }));
		const url = new URL("https://example.com/s/spring");
		const request = new Request(url);
		expect(request.headers.get("user-agent")).toBeNull();
		const res = await shortlinkRoute({ key: "k" }).GET({ params: { code: "spring" }, request, url, locals: { emdash: { handlePublicPluginApiRoute: call } } } as never);
		expect(res.status).toBe(302);
		const body = (await call.mock.calls[0]![3].json()) as { visitor: { userAgent: unknown } };
		expect(body.visitor.userAgent).toBeNull();
	});
});

