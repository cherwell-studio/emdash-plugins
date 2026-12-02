import { describe, expect, it, vi } from "vitest";

import { plausibleProxy, plausibleTag } from "../../src/astro";

function context(path: string, o: { method?: string; body?: string; headers?: Record<string, string>; clientAddress?: string | (() => string) } = {}) {
	const request = new Request(`https://example.com/p/${path}`, { method: o.method ?? "GET", headers: { "user-agent": "Mozilla/5.0 Safari/605", ...o.headers }, body: o.body });
	const ctx: Record<string, unknown> = { params: { path }, request };
	if (typeof o.clientAddress === "function") Object.defineProperty(ctx, "clientAddress", { get: o.clientAddress });
	else ctx.clientAddress = o.clientAddress;
	return ctx as never;
}

const upstream = (res: () => Response | Promise<Response>) => vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => res());

describe("plausibleProxy: the script", () => {
	it("fetches Plausible's script and lets browsers keep it for six hours", async () => {
		const go = upstream(() => new Response("console.log(1)", { headers: { "content-type": "text/javascript" } }));
		const { GET } = plausibleProxy({ fetch: go as never });
		const res = await GET(context("js/script.outbound-links.js"));
		expect(res.status).toBe(200);
		expect(await res.text()).toBe("console.log(1)");
		expect(res.headers.get("cache-control")).toBe("public, max-age=21600");
		expect(res.headers.get("content-type")).toBe("application/javascript; charset=utf-8");
		expect(go.mock.calls[0]![0]).toBe("https://plausible.io/js/script.outbound-links.js");
	});

	it("answers HEAD without a body, and uses a self-hosted Plausible", async () => {
		const go = upstream(() => new Response("x"));
		const { HEAD } = plausibleProxy({ fetch: go as never, host: "https://stats.example.org/", scriptMaxAge: 60 });
		const res = await HEAD(context("js/pa-abc.js", { method: "HEAD" }));
		expect(res.headers.get("cache-control")).toBe("public, max-age=60");
		expect(await res.text()).toBe("");
		expect(go.mock.calls[0]![0]).toBe("https://stats.example.org/js/pa-abc.js");
	});

	it("refuses anything but a script file, and reports upstream failures", async () => {
		const go = upstream(() => new Response("x"));
		const { GET } = plausibleProxy({ fetch: go as never });
		for (const p of ["api/event", "js/../secret", "js/x.json", "", "share/example.com"]) expect((await GET(context(p))).status).toBe(404);
		expect((await GET({ params: {}, request: new Request("https://example.com/p") } as never)).status).toBe(404);
		expect(go).not.toHaveBeenCalled();
		expect((await plausibleProxy({ fetch: upstream(() => new Response("", { status: 404 })) as never }).GET(context("js/script.js"))).status).toBe(404);
		expect((await plausibleProxy({ fetch: upstream(() => new Response("", { status: 500 })) as never }).GET(context("js/script.js"))).status).toBe(502);
		expect((await plausibleProxy({ fetch: upstream(() => Promise.reject(new Error("down"))) as never }).GET(context("js/script.js"))).status).toBe(502);
	});
});

describe("plausibleProxy: events", () => {
	it("passes the event on with the visitor's IP address and user agent", async () => {
		const go = upstream(() => new Response("ok", { status: 202 }));
		const { POST } = plausibleProxy({ fetch: go as never });
		const body = JSON.stringify({ n: "pageview", u: "https://example.com/", d: "example.com" });
		const res = await POST(context("api/event", { method: "POST", body, headers: { "content-type": "text/plain" }, clientAddress: "203.0.113.9" }));
		expect(res.status).toBe(202);
		expect(res.headers.get("cache-control")).toBe("no-store");
		const [url, init] = go.mock.calls[0]!;
		expect(url).toBe("https://plausible.io/api/event");
		expect(init?.body).toBe(body);
		expect(init?.headers).toEqual({ "content-type": "text/plain", "user-agent": "Mozilla/5.0 Safari/605", "x-forwarded-for": "203.0.113.9" });
	});

	it("passes on the browser headers Plausible's bot filter reads, never cookies, and reports a dropped event", async () => {
		const go = upstream(() => new Response("ok", { status: 202, headers: { "x-plausible-dropped": "1" } }));
		const { POST } = plausibleProxy({ fetch: go as never });
		const res = await POST(
			context("api/event", {
				method: "POST",
				body: "{}",
				clientAddress: "203.0.113.9",
				headers: { referer: "https://example.com/walks/", origin: "https://example.com", "accept-language": "en-GB", "sec-ch-ua-mobile": "?0", "sec-fetch-site": "same-origin", cookie: "session=secret", authorization: "Bearer x", "x-custom": "no" },
			}),
		);
		expect(res.headers.get("x-plausible-dropped")).toBe("1");
		const sent = go.mock.calls[0]![1]!.headers as Record<string, string>;
		expect(sent).toMatchObject({ referer: "https://example.com/walks/", origin: "https://example.com", "accept-language": "en-GB", "sec-ch-ua-mobile": "?0", "sec-fetch-site": "same-origin", "x-forwarded-for": "203.0.113.9" });
		expect(Object.keys(sent)).not.toContain("cookie");
		expect(Object.keys(sent)).not.toContain("authorization");
		expect(Object.keys(sent)).not.toContain("x-custom");
	});

	it("falls back to Cloudflare's header when the adapter has no client address", async () => {
		const go = upstream(() => new Response("ok"));
		const { POST } = plausibleProxy({ fetch: go as never });
		await POST(
			context("api/event", {
				method: "POST",
				body: "{}",
				headers: { "cf-connecting-ip": "198.51.100.2", "user-agent": "" },
				clientAddress: () => {
					throw new Error("no adapter support");
				},
			}),
		);
		expect(go.mock.calls[0]![1]?.headers).toEqual({ "content-type": "text/plain;charset=UTF-8", "x-forwarded-for": "198.51.100.2" });
		await POST(context("api/event", { method: "POST", body: "{}", headers: { "x-real-ip": "192.0.2.4" } }));
		expect((go.mock.calls[1]![1]!.headers as Record<string, string>)["x-forwarded-for"]).toBe("192.0.2.4");
		await POST(context("api/event", { method: "POST", body: "{}" }));
		expect((go.mock.calls[2]![1]!.headers as Record<string, string>)["x-forwarded-for"]).toBeUndefined();
	});

	it("refuses other paths, empty or oversized bodies, and reports upstream failures", async () => {
		const go = upstream(() => new Response("ok"));
		const { POST } = plausibleProxy({ fetch: go as never });
		expect((await POST(context("api/other", { method: "POST", body: "{}" }))).status).toBe(404);
		expect((await POST({ params: {}, request: new Request("https://example.com/p", { method: "POST", body: "{}" }) } as never)).status).toBe(404);
		expect((await POST(context("api/event", { method: "POST", body: "" }))).status).toBe(400);
		expect((await POST(context("api/event", { method: "POST", body: "x".repeat(9000) }))).status).toBe(400);
		expect(go).not.toHaveBeenCalled();
		const down = plausibleProxy({ fetch: upstream(() => Promise.reject(new Error("down"))) as never });
		expect((await down.POST(context("api/event", { method: "POST", body: "{}" }))).status).toBe(502);
	});
});

describe("plausibleTag", () => {
	it("draws the plugin's tag from the same options", () => {
		expect(plausibleTag({ domain: "example.com", pageProps: false, outbound: false, fileDownloads: false, nonce: "abc" }, { path: "/" })).toBe('<script defer nonce="abc" src="/p/js/script.js" data-domain="example.com" data-api="/p/api/event"></script>');
		expect(plausibleTag({ domain: "example.com", skipPaths: "/members" }, { path: "/members/x" })).toBe("");
		expect(plausibleTag({ domain: "example.com", scriptPath: undefined }, { path: "/", pageType: "walk" })).toContain('event-page_type="walk"');
	});
});

describe("plausibleProxy: defaults", () => {
	it("uses the global fetch when none is given", async () => {
		const go = upstream(() => new Response("x"));
		vi.stubGlobal("fetch", go);
		try {
			const res = await plausibleProxy().GET(context("js/script.js"));
			expect(res.status).toBe(200);
			expect(go).toHaveBeenCalledOnce();
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("sends an event without a content type as JSON", async () => {
		const go = upstream(() => new Response("ok", { status: 202 }));
		const request = new Request("https://example.com/p/api/event", { method: "POST", body: new TextEncoder().encode('{"n":"pageview"}') });
		expect(request.headers.get("content-type")).toBeNull();
		const res = await plausibleProxy({ fetch: go as never }).POST({ params: { path: "api/event" }, request } as never);
		expect(res.status).toBe(202);
		expect((go.mock.calls[0]![1]!.headers as Record<string, string>)["content-type"]).toBe("application/json");
	});
});
