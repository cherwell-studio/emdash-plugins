import { describe, expect, it } from "vitest";

import { SETTINGS, cleanDomain, tagConfig } from "../../src/config";
import { pageSettings } from "../../src/settings";
import { fragments, fragmentsHtml } from "../../src/tag";
import { fragmentsFor, overruns, plugin, setup } from "./helpers";

const config = (over: Partial<typeof SETTINGS> = {}) => tagConfig({ ...SETTINGS, domain: "example.com", ...over });

describe("the page hook", () => {
	it("adds the legacy script through the proxy, with extensions, domain, endpoint and page properties", async () => {
		const t = setup();
		const out = await fragmentsFor(t, "/walks/", { content: { collection: "walks", id: "1", slug: "a" } });
		expect(out).toEqual([
			{
				kind: "external-script",
				placement: "head",
				src: "/p/js/script.file-downloads.outbound-links.pageview-props.js",
				defer: true,
				key: "plausible",
				attributes: { "data-domain": "example.com", "data-api": "/p/api/event", "event-page_type": "article", "event-collection": "walks" },
			},
		]);
		expect(await overruns(t)).toEqual([]);
	});

	it("adds the per-site script and its init call", async () => {
		const t = setup({ scriptPath: "/js/pa-AbC_123.js", pageProps: false });
		const out = await fragmentsFor(t, "/");
		expect(out[0]).toMatchObject({ kind: "external-script", src: "/p/js/pa-AbC_123.js", async: true });
		expect(out[1].kind).toBe("inline-script");
		expect(out[1].code).toContain('plausible.init({"endpoint":"/p/api/event"})');
	});

	it("adds nothing when tracking is off, the domain is missing, or the path is skipped", async () => {
		expect(await fragmentsFor(setup({ tracking: "off" }), "/")).toBeNull();
		expect(await fragmentsFor(setup({ domain: "" }), "/")).toBeNull();
		expect(await fragmentsFor(setup({ skipPaths: "/members, /_emdash" }), "/members/area")).toBeNull();
		expect(await fragmentsFor(setup({ skipPaths: "/members" }), "/members")).toBeNull();
		expect(await fragmentsFor(setup({ skipPaths: "/members" }), "/membership")).not.toBeNull();
	});

	it("uses the defaults (no tag) when settings can't be read", async () => {
		const t = setup();
		const down = async () => {
			throw new Error("db down");
		};
		t.ctx.settings.list = down;
		t.ctx.settings.get = down;
		expect(await fragmentsFor(t, "/")).toBeNull();
	});

	it("logs and adds nothing when building the tag throws", async () => {
		const t = setup();
		const res = await (plugin.hooks!["page:fragments"] as any)(null, t.ctx);
		expect(res).toBeNull();
		expect(t.logs.some((l) => l.level === "error")).toBe(true);
	});

	it("keeps settings for a short while between pages", async () => {
		const t = setup();
		await pageSettings(t.ctx, 1000);
		t.settings.set("domain", "other.example");
		expect((await pageSettings(t.ctx, 2000)).domain).toBe("example.com");
		expect((await pageSettings(t.ctx, 40_000)).domain).toBe("other.example");
	});
});

describe("the tag", () => {
	it("loads from plausible.io without a proxy, and keeps a script file that names its own extensions", () => {
		const [f] = fragments(config({ proxyPath: "", scriptPath: "/js/script.hash.js" }), { path: "/" });
		expect(f).toMatchObject({ src: "https://plausible.io/js/script.hash.js" });
		expect((f as { attributes: Record<string, string> }).attributes["data-api"]).toBeUndefined();
	});

	it("uses the plain script when no extension is wanted", () => {
		const [f] = fragments(config({ outbound: false, fileDownloads: false, pageProps: false }), { path: "/" });
		expect(f).toMatchObject({ src: "/p/js/script.js" });
	});

	it("refuses odd paths and domains rather than writing them into the page", () => {
		const c = config({ scriptPath: "https://evil.example/x.js", proxyPath: "//evil.example", domain: "Bad Domain" });
		expect(c.scriptPath).toBe("/js/script.js");
		expect(c.proxyPath).toBe("");
		expect(fragments(c, { path: "/" })).toEqual([]);
		expect(config({ proxyPath: "/stats/" }).proxyPath).toBe("/stats");
		expect(cleanDomain("https://WWW.Example.com/path")).toBe("www.example.com");
		expect(cleanDomain(undefined)).toBe("");
		expect(cleanDomain("localhost")).toBe("");
	});

	it("keeps </script> out of the inline init", () => {
		const [, init] = fragments(config({ scriptPath: "/js/pa-x.js", proxyPath: "" }), { path: "/", pageType: "</script><script>alert(1)", content: { collection: "walks" } });
		expect((init as { code: string }).code).not.toContain("</script>");
		expect((init as { code: string }).code).toContain('"customProperties":{"page_type":"\\u003c/script>');
		expect((init as { code: string }).code).not.toContain("endpoint");
	});

	it("draws the tag as HTML with a nonce and escaped attributes", () => {
		const legacy = fragmentsHtml(fragments(config({ pageProps: false }), { path: "/" }), 'n"1');
		expect(legacy).toBe('<script defer nonce="n&quot;1" src="/p/js/script.file-downloads.outbound-links.js" data-domain="example.com" data-api="/p/api/event"></script>');
		const perSite = fragmentsHtml(fragments(config({ scriptPath: "/js/pa-x.js", pageProps: false }), { path: "/" }));
		expect(perSite).toMatch(/^<script async src="\/p\/js\/pa-x\.js"><\/script><script>window\.plausible=/);
		expect(fragmentsHtml([{ kind: "external-script", placement: "head", src: "/a.js", key: "a" }])).toBe('<script src="/a.js"></script>');
	});

	it("tracks the home page when the path is empty", () => {
		expect(fragments(config(), { path: "" })).toHaveLength(1);
	});
});

describe("skipped paths", () => {
	it("skips a path written with a trailing slash, and everything under it", () => {
		const c = config({ skipPaths: "/members/" });
		expect(fragments(c, { path: "/members/area" })).toEqual([]);
		expect(fragments(c, { path: "/membership" })).toHaveLength(1);
	});
});
