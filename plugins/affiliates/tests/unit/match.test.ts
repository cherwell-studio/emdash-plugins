import { describe, expect, it } from "vitest";

import { type PublicConfig, hostOf, hrefsIn, matcher, normalise, programmeForHost } from "../../src/match";

const config: PublicConfig = {
	prefix: "/go",
	disclosure: "We earn",
	programmes: [
		{ id: "p1", name: "Booking", network: "booking", hosts: ["booking.com"], autoLink: true, active: true },
		{ id: "p2", name: "Secure", network: "direct", hosts: ["secure.booking.com"], autoLink: true, active: true },
		{ id: "p3", name: "Managed only", network: "tracked", hosts: ["expedia.co.uk"], autoLink: false, active: true },
		{ id: "p4", name: "Paused", network: "awin", hosts: ["paused.example"], autoLink: true, active: false },
	],
	links: [
		{ slug: "feathers", programmeId: "p3", destination: "https://www.expedia.co.uk/Feathers.h1/" },
		{ slug: "old", programmeId: "p4", destination: "https://paused.example/a" },
		{ slug: "broken", programmeId: "p1", destination: "not a url" },
	],
};

describe("matching", () => {
	it("reads hosts and normalises links", () => {
		expect(hostOf("https://WWW.Booking.com/x")).toBe("booking.com");
		expect(hostOf("nope")).toBeNull();
		expect(normalise("https://www.Example.com/a/?q=1#f")).toBe("example.com/a?q=1");
		expect(normalise("mailto:a@example.com")).toBeNull();
		expect(normalise("::")).toBeNull();
	});

	it("chooses the most specific active host", () => {
		expect(programmeForHost(config.programmes, "secure.booking.com")?.id).toBe("p2");
		expect(programmeForHost(config.programmes, "www2.booking.com")?.id).toBe("p1");
		expect(programmeForHost(config.programmes, "expedia.co.uk", true)).toBeNull();
		expect(programmeForHost(config.programmes, "paused.example")).toBeNull();
	});

	it("decorates managed paths, managed destinations and programme hosts", () => {
		const m = matcher(config, ["www.example.com"]);
		expect(m.decorate("")).toMatchObject({ isAffiliate: false });
		expect(m.decorate("/go/feathers/")).toMatchObject({ href: "/go/feathers/", isAffiliate: true, programme: "Managed only" });
		expect(m.decorate("/go/old")).toMatchObject({ href: "/go/old", isAffiliate: false });
		expect(m.decorate("/go/unknown", "nofollow")).toEqual({ href: "/go/unknown", rel: "nofollow", isAffiliate: false, programme: null });
		expect(m.decorate("https://example.com/go/feathers").href).toBe("/go/feathers");
		expect(m.decorate("https://example.com/about").isAffiliate).toBe(false);
		expect(m.decorate("/about").isAffiliate).toBe(false);
		expect(m.decorate("https://expedia.co.uk/Feathers.h1")).toMatchObject({ href: "/go/feathers", rel: "sponsored noopener" });
		expect(m.decorate("https://paused.example/a").isAffiliate).toBe(false);
		expect(m.decorate("https://booking.com/h", "sponsored nofollow").rel).toBe("sponsored nofollow noopener");
		expect(m.decorate("https://elsewhere.example/").isAffiliate).toBe(false);
		const own = matcher({ ...config, programmes: [{ ...config.programmes[0]!, hosts: ["example.com"] }] }, ["example.com"]);
		expect(own.decorate("https://example.com/page").isAffiliate).toBe(false);
	});

	it("finds affiliate links anywhere in an entry, to a depth", () => {
		const m = matcher(config);
		expect(m.hasAffiliateLinks(["x", { a: "https://booking.com/x" }])).toBe(true);
		expect(m.hasAffiliateLinks({ n: 1, s: "booking.com" })).toBe(false);
		let deep: unknown = "https://booking.com/x";
		for (let i = 0; i < 20; i++) deep = { deep };
		expect(m.hasAffiliateLinks(deep)).toBe(false);
	});

	it("collects http links from an entry, bounded", () => {
		expect([...hrefsIn({ a: ["https://a.example/", "ftp://x", { b: "HTTP://b.example/" }], n: 3 })]).toEqual(["https://a.example/", "HTTP://b.example/"]);
		expect(hrefsIn(Array.from({ length: 400 }, (_, i) => `https://h.example/${i}`)).size).toBe(301);
		let deep: unknown = "https://deep.example/";
		for (let i = 0; i < 20; i++) deep = [deep];
		expect(hrefsIn(deep).size).toBe(0);
		expect(hrefsIn(`https://long.example/${"x".repeat(3000)}`).size).toBe(0);
	});
});
