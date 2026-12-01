import { describe, expect, it, vi } from "vitest";

import { shortlinkRoute } from "../../src/astro";

type Answer = { status?: string; url?: string; entry?: boolean; redirect?: number } | undefined;

function context(path: string, o: { answer?: Answer | (() => Promise<never>); headers?: Record<string, string>; method?: string; country?: string; clientAddress?: string; noEmdash?: boolean; locals?: Record<string, unknown> } = {}) {
	const url = new URL(`https://example.com${path}`);
	const request = new Request(url, { method: o.method ?? "GET", headers: { "user-agent": "Mozilla/5.0 Safari/605", ...o.headers } }) as Request & { cf?: unknown };
	if (o.country) Object.defineProperty(request, "cf", { value: { country: o.country } });
	const call = vi.fn(async (_id: string, _m: string, _p: string, _req: Request) => {
		if (typeof o.answer === "function") return o.answer();
		return { data: o.answer };
	});
	return {
		ctx: { params: { code: decodeURIComponent(url.pathname.split("/").pop() ?? "") }, request, url, clientAddress: o.clientAddress, locals: { ...(o.noEmdash ? {} : { emdash: { handlePublicPluginApiRoute: call } }), ...o.locals } },
		call,
	};
}

const sent = async (call: ReturnType<typeof vi.fn>) => {
	const [id, method, path, req] = call.mock.calls[0]! as [string, string, string, Request];
	return { id, method, path, url: req.url, key: req.headers.get("x-server-key"), body: (await req.json()) as Record<string, any> };
};

describe("shortlinkRoute", () => {
	it("asks the plugin with the server key and the visitor's details, and redirects with safe headers", async () => {
		const { GET } = shortlinkRoute({ key: "k" });
		const { ctx, call } = context("/s/Spring?ref=qr&qr=1", { answer: { status: "active", url: "https://partner.example/x?ref=qr" }, headers: { referer: "https://news.example/", "cf-connecting-ip": "203.0.113.1" }, country: "GB" });
		const res = await GET(ctx as never);
		expect(res.status).toBe(302);
		expect(Object.fromEntries(res.headers)).toEqual({ location: "https://partner.example/x?ref=qr", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow", "x-shortlink": "active" });
		const req = await sent(call);
		expect(req).toMatchObject({ id: "shortlinks", method: "POST", path: "resolve", url: "https://example.com/_emdash/api/plugins/shortlinks/resolve", key: "k" });
		expect(req.body).toEqual({ code: "spring", scope: "", query: "ref=qr&qr=1", method: "GET", visitor: { userAgent: "Mozilla/5.0 Safari/605", ip: "203.0.113.1", referer: "https://news.example/", country: "GB", human: true } });
	});

	it("passes the site's scope, client address and cf-ipcountry, and a custom plugin id", async () => {
		const { HEAD } = shortlinkRoute({ key: "k", pluginId: "links", scope: (c) => (c.locals.site as { key: string }).key });
		const { ctx, call } = context("/s/visit", { answer: { status: "missing", url: "/" }, method: "HEAD", clientAddress: "198.51.100.2", headers: { "cf-ipcountry": "FR" }, locals: { site: { key: "south" } } });
		const res = await HEAD(ctx as never);
		expect(res.headers.get("x-shortlink")).toBe("missing");
		const req = await sent(call);
		expect(req.id).toBe("links");
		expect(req.body).toMatchObject({ scope: "south", method: "HEAD", visitor: { ip: "198.51.100.2", country: "FR" } });
	});

	it("marks bots, link previews and prefetches as not human", async () => {
		const { GET } = shortlinkRoute({ key: "k" });
		for (const headers of [{ "user-agent": "Slackbot-LinkExpanding 1.0" }, { "sec-purpose": "prefetch" }, { purpose: "prerender" }, { "user-agent": "" }] as Array<Record<string, string>>) {
			const { ctx, call } = context("/s/spring", { answer: { status: "active", url: "/x" }, headers });
			await GET(ctx as never);
			expect((await sent(call)).body.visitor.human).toBe(false);
		}
	});

	it("uses the redirect status the plugin gives for live links only", async () => {
		const { GET } = shortlinkRoute({ key: "k" });
		expect((await GET(context("/s/spring", { answer: { status: "active", url: "/x", redirect: 301 } }).ctx as never)).status).toBe(301);
		expect((await GET(context("/s/spring", { answer: { status: "active", url: "/x", redirect: 308 } }).ctx as never)).status).toBe(308);
		expect((await GET(context("/s/spring", { answer: { status: "active", url: "/x", redirect: 200 } }).ctx as never)).status).toBe(302);
		expect((await GET(context("/s/spring", { answer: { status: "inactive", url: "/", redirect: 301 } }).ctx as never)).status).toBe(302);
	});

	it("serves an entry's address on this host", async () => {
		const { GET } = shortlinkRoute({ key: "k" });
		const res = await GET(context("/s/news", { answer: { status: "active", url: "https://core.example.com/news/a?utm_source=x#top", entry: true } }).ctx as never);
		expect(res.headers.get("location")).toBe("/news/a?utm_source=x#top");
		const rel = await GET(context("/s/news", { answer: { status: "active", url: "/gone", entry: true } }).ctx as never);
		expect(rel.headers.get("location")).toBe("/gone");
	});

	it("only redirects to http(s) or same-site paths", async () => {
		const { GET } = shortlinkRoute({ key: "k", fallback: "/home" });
		for (const url of ["javascript:alert(1)", "data:text/html,x", "//evil.example", "/\\evil.example", "not a url", "", undefined]) {
			const res = await GET(context("/s/spring", { answer: { status: "active", url } }).ctx as never);
			expect(res.headers.get("location")).toBe("/home");
		}
		const ok = await GET(context("/s/spring", { answer: { status: "active", url: "http://example.org/a" } }).ctx as never);
		expect(ok.headers.get("location")).toBe("http://example.org/a");
	});

	it("goes to the fallback without asking for bad codes, without a key, or outside EmDash", async () => {
		for (const [opts, path, extra] of [
			[{ key: "k" }, "/s/no", {}],
			[{ key: "k" }, "/s/has_underscore", {}],
			[{ key: undefined }, "/s/spring", {}],
			[{ key: "k" }, "/s/spring", { noEmdash: true }],
		] as const) {
			const { ctx, call } = context(path, { answer: { status: "active", url: "/x" }, ...extra });
			const res = await shortlinkRoute(opts).GET(ctx as never);
			expect(res.headers.get("location")).toBe("/");
			expect(res.headers.get("x-shortlink")).toBe("missing");
			expect(call).not.toHaveBeenCalled();
		}
		const { ctx } = context("/s/x", {});
		(ctx.params as Record<string, unknown>).code = undefined;
		expect((await shortlinkRoute({ key: "k" }).GET(ctx as never)).headers.get("location")).toBe("/");
	});

	it("falls back when the plugin fails or answers nothing", async () => {
		const { GET } = shortlinkRoute({ key: "k", fallback: "/sorry" });
		const failing = await GET(context("/s/spring", { answer: () => Promise.reject(new Error("down")) }).ctx as never);
		expect(failing.headers.get("location")).toBe("/sorry");
		const empty = await GET(context("/s/spring", { answer: undefined }).ctx as never);
		expect(empty.headers.get("location")).toBe("/sorry");
		expect(empty.headers.get("x-shortlink")).toBe("missing");
	});

	it("trims very long details rather than sending what the plugin would refuse", async () => {
		const { GET } = shortlinkRoute({ key: "k" });
		const q = `a=1&${"b".repeat(1990)}=2&c=3`;
		const { ctx, call } = context(`/s/spring?${q}`, { answer: { status: "active", url: "/x" }, headers: { "user-agent": `Mozilla ${"x".repeat(700)}`, referer: `https://r.example/?${"q".repeat(2500)}` } });
		await GET(ctx as never);
		const { body } = await sent(call);
		expect(body.query.length).toBeLessThanOrEqual(2000);
		expect(body.query.startsWith("a=1&")).toBe(true);
		expect(body.visitor.userAgent).toHaveLength(500);
		expect(body.visitor.referer).toHaveLength(2000);
		const { ctx: c2, call: call2 } = context(`/s/spring?${"z".repeat(2500)}`, { answer: { status: "active", url: "/x" } });
		await GET(c2 as never);
		expect((await sent(call2)).body.query).toHaveLength(2000);
	});
});
