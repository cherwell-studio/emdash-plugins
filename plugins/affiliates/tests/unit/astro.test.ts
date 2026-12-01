import { beforeEach, describe, expect, it, vi } from "vitest";

type Astro = typeof import("../../src/astro");
let mod: Astro;
beforeEach(async () => {
	vi.resetModules();
	mod = await import("../../src/astro");
});

const config = {
	prefix: "/go/",
	disclosure: "We earn a commission.",
	programmes: [{ id: "p1", name: "Booking", network: "booking", hosts: ["booking.com"], autoLink: true, active: true }],
	links: [],
};

function ctx(url: string, handle?: (id: string, method: string, path: string, req: Request) => Promise<unknown>, init: RequestInit = {}, params: Record<string, string> = {}) {
	return { request: new Request(url, init), url: new URL(url), params, locals: handle ? { emdash: { handlePublicPluginApiRoute: handle } } : {} };
}

describe("affiliates()", () => {
	it("reads the config once and decorates links and Portable Text", async () => {
		const calls: string[] = [];
		const handle = async (id: string, method: string, path: string, req: Request) => {
			calls.push(`${id} ${method} ${path} ${req.url}`);
			return { data: { ok: true, config } };
		};
		const aff = await mod.affiliates(ctx("https://example.com/stay/feathers?x=1", handle));
		await mod.affiliates(ctx("https://example.com/other", handle));
		expect(calls).toEqual(["affiliates GET /config https://example.com/_emdash/api/plugins/affiliates/config"]);
		expect(aff.page).toBe("/stay/feathers");
		expect(aff.disclosure).toBe("We earn a commission.");
		expect(aff.prefix).toBe("/go/");
		expect(aff.decorate(null).isAffiliate).toBe(false);
		expect(aff.decorate("https://booking.com/h", "nofollow")).toMatchObject({ isAffiliate: true, rel: "nofollow sponsored noopener" });
		expect(aff.hasAffiliateLinks({ x: "https://booking.com/h" })).toBe(true);
		const body = [
			{ _type: "block", markDefs: [{ _key: "a", href: "https://booking.com/h" }, { _key: "b", href: "https://other.example/" }, { _key: "c" }] },
			{ _type: "image" },
			null,
		];
		const out = aff.decoratePortableText(body);
		expect(out[0]!.markDefs![0]).toMatchObject({ href: `/go/u?to=${encodeURIComponent("https://booking.com/h")}`, sponsored: true, programme: "Booking" });
		expect(out[0]!.markDefs![1]).toEqual({ _key: "b", href: "https://other.example/" });
		expect(out.slice(1)).toEqual([{ _type: "image" }, null]);
		expect(body[0]!.markDefs![0]!.href).toBe("https://booking.com/h");
		expect(aff.decoratePortableText("text")).toBe("text");
	});

	it("falls back to no programmes without EmDash, on a failed answer, and keeps the last good config on an error", async () => {
		expect((await mod.affiliates(ctx("https://example.com/"))).decorate("https://booking.com/x").isAffiliate).toBe(false);
		const bad = await mod.affiliates(ctx("https://example.com/", async () => ({ data: { ok: false } })), { pluginId: "aff", hosts: ["example.com"] });
		expect(bad.disclosure).toBe("");
		vi.useFakeTimers();
		try {
			vi.setSystemTime(Date.now() + 10_000);
			await mod.affiliates(ctx("https://example.com/", async () => ({ data: { ok: true, config } })));
			vi.setSystemTime(Date.now() + 120_000);
			const failing = await mod.affiliates(ctx("https://example.com/", async () => {
				throw new Error("down");
			}));
			expect(failing.decorate("https://booking.com/x").isAffiliate).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it("uses an empty config when the first read fails", async () => {
		const aff = await mod.affiliates(ctx("https://example.com/", async () => {
			throw new Error("down");
		}));
		expect(aff.prefix).toBe("/go/");
	});
});

describe("goRoute()", () => {
	const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Mobile Safari";
	const answer = (url: unknown) => vi.fn(async (_id: string, _m: string, _p: string, _req: Request) => ({ data: { ok: true, url } }));

	it("redirects with the click recorded, sending the page, device and country", async () => {
		const handle = answer("https://www.awin1.com/cread.php?x=1");
		const { GET } = mod.goRoute({ key: "k" });
		const req = ctx("https://www.example.com/go/u?to=https%3A%2F%2Fbooking.com%2Fh", handle, { headers: { "user-agent": UA, referer: "https://example.com/stay/feathers?x" } }, { path: "u" });
		Object.assign(req.request, { cf: { country: "GB" } });
		const res = await GET(req);
		expect(res.status).toBe(302);
		expect(res.headers.get("location")).toBe("https://www.awin1.com/cread.php?x=1");
		const sent = handle.mock.calls[0]!;
		expect(sent.slice(0, 3)).toEqual(["affiliates", "POST", "/click"]);
		expect(sent[3].headers.get("x-server-key")).toBe("k");
		expect(await sent[3].json()).toEqual({ to: "https://booking.com/h", visitor: { human: true, page: "/stay/feathers", country: "GB", device: "mobile" } });
	});

	it("tells people from bots, prefetches and HEAD, and classes devices", async () => {
		const handle = answer("https://merchant.example/");
		const { GET, HEAD } = mod.goRoute({ key: "k", pluginId: "aff" });
		const visitor = async (fn: typeof GET, headers: Record<string, string>, method = "GET") => {
			handle.mockClear();
			await fn(ctx("https://example.com/go/my-link/", handle, { method, headers }, { path: "My-Link/" }));
			return (await handle.mock.calls[0]![3].json()) as { slug: string; visitor: Record<string, unknown> };
		};
		expect(await visitor(GET, { "user-agent": "Mozilla/5.0 (iPad) Safari" })).toMatchObject({ slug: "my-link", visitor: { human: true, device: "tablet", page: null, country: null } });
		expect((await visitor(GET, { "user-agent": "Mozilla/5.0 (Macintosh) Safari" })).visitor.device).toBe("desktop");
		expect((await visitor(GET, { "user-agent": "Googlebot/2.1" })).visitor.human).toBe(false);
		expect((await visitor(GET, { "user-agent": UA, "sec-purpose": "prefetch;prerender" })).visitor.human).toBe(false);
		expect((await visitor(GET, {})).visitor).toMatchObject({ human: false, device: null });
		expect((await visitor(HEAD, { "user-agent": UA }, "HEAD")).visitor.human).toBe(false);
		expect((await visitor(GET, { "user-agent": UA, referer: "https://elsewhere.example/x" })).visitor.page).toBeNull();
	});

	it("answers 404 rather than redirect anywhere it can't vouch for", async () => {
		const { GET } = mod.goRoute({ key: "k" });
		const go = (handle: Parameters<typeof ctx>[1], path: string, key?: string) => (key === undefined ? GET : mod.goRoute({ key }).GET)(ctx(`https://example.com/go/${path}`, handle, {}, { path }));
		expect((await go(answer("https://x.example/"), "x", "")).status).toBe(404);
		expect((await GET(ctx("https://example.com/go/x", undefined, {}, { path: "x" }))).status).toBe(404);
		expect((await GET(ctx("https://example.com/go/", answer("https://x.example/")))).status).toBe(404);
		expect((await go(answer("https://x.example/"), "bad_slug!")).status).toBe(404);
		expect((await go(answer("javascript:alert(1)"), "ok-slug")).status).toBe(404);
		expect((await go(async () => ({ data: { ok: false, error: "NOT_FOUND" } }), "ok-slug")).status).toBe(404);
		const thrown = await go(async () => {
			throw new Error("down");
		}, "ok-slug");
		expect(thrown.status).toBe(404);
		expect(thrown.headers.get("x-robots-tag")).toBe("noindex");
	});
});
