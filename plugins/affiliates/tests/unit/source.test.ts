import { describe, expect, it } from "vitest";

import { CHANNELS, channelOfHost, cleanHost, cleanUtm, cleanUtmValue, parseSourceHosts, sourceOf } from "../../src/source";

describe("traffic sources", () => {
	it("cleans hosts and UTM values", () => {
		expect(cleanHost(" WWW.Google.co.uk ")).toBe("google.co.uk");
		expect(cleanHost("localhost")).toBeNull();
		expect(cleanHost("bad host.example")).toBeNull();
		expect(cleanHost(`${"a".repeat(250)}.com`)).toBeNull();
		expect(cleanHost(42)).toBeNull();
		expect(cleanUtmValue("  spring\u0000 offers  ")).toBe("spring offers");
		expect(cleanUtmValue("x".repeat(150))).toHaveLength(100);
		expect(cleanUtmValue("   ")).toBeNull();
		expect(cleanUtmValue(7)).toBeNull();
		expect(cleanUtm(null)).toBeNull();
		expect(cleanUtm({ source: " ", medium: null })).toBeNull();
		expect(cleanUtm({ medium: "email" })).toEqual({ source: null, medium: "email", campaign: null });
	});

	it("knows search engines, social networks and webmail, most specific first", () => {
		expect(channelOfHost("google.com")).toBe("search");
		expect(channelOfHost("google.co.uk")).toBe("search");
		expect(channelOfHost("news.google.de")).toBe("search");
		expect(channelOfHost("mail.google.com")).toBe("email");
		expect(channelOfHost("l.facebook.com")).toBe("social");
		expect(channelOfHost("t.co")).toBe("social");
		expect(channelOfHost("uk.pinterest.co.uk")).toBe("social");
		expect(channelOfHost("outlook.live.com")).toBe("email");
		expect(channelOfHost("duckduckgo.com")).toBe("search");
		expect(channelOfHost("googleblog.example")).toBe("referral");
		expect(channelOfHost("visitengland.com")).toBe("referral");
		expect(channelOfHost("example.com", ["example.com"])).toBe("internal");
	});

	it("takes the site's own rules over the built-in lists", () => {
		const rules = parseSourceHosts("perplexity.ai = search\nchatgpt.com=search, google.*=referral\nnewsletter.example=email\nbad line\nx.example=nonsense\n=social\nbad host=social");
		expect(rules).toEqual({ "perplexity.ai": "search", "chatgpt.com": "search", "google.*": "referral", "newsletter.example": "email" });
		expect(channelOfHost("perplexity.ai", [], rules)).toBe("search");
		expect(channelOfHost("google.fr", [], rules)).toBe("referral");
		expect(channelOfHost("mail.google.com", [], rules)).toBe("referral");
		expect(parseSourceHosts(undefined as never)).toEqual({});
		expect(CHANNELS).toContain("campaign");
	});

	it("puts campaign tags first, then own pages, then the referring host, else direct", () => {
		expect(sourceOf(null)).toEqual({ channel: "direct", referrer: null, utm: null });
		expect(sourceOf({ referrer: "www.bing.com" })).toEqual({ channel: "search", referrer: "bing.com", utm: null });
		expect(sourceOf({ referrer: "example.com" }, ["www.example.com"])).toEqual({ channel: "internal", referrer: null, utm: null });
		expect(sourceOf({ internal: true, referrer: "bing.com" })).toMatchObject({ channel: "internal", referrer: null });
		expect(sourceOf({ referrer: "bing.com", utm: { source: "newsletter", campaign: "spring" } })).toEqual({ channel: "campaign", referrer: "bing.com", utm: { source: "newsletter", medium: null, campaign: "spring" } });
		expect(sourceOf({ referrer: "not a host" })).toMatchObject({ channel: "direct", referrer: null });
	});
});
