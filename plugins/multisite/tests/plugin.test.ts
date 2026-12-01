import { afterEach, describe, expect, it } from "vitest";

import { createPluginRuntimeTestHost, type PluginRuntimeTestHost } from "@emdash-cms/plugin-test";

import { alternates, alternatesFor, defineSites, entryInLocale, localeChain, localeFromPath, localisedPath, multisite, resolveSite, robotsTxt, siteWhere, sitemapXml, withSiteOverrides } from "../src/astro";

let host: PluginRuntimeTestHost | undefined;
afterEach(async () => {
	if (host) {
		const over = (await host.inspect.kv.list()).filter((e) => e.id.startsWith("kit:over:"));
		await host.dispose();
		host = undefined;
		expect(over.map((o) => o.id)).toEqual([]);
	}
});

const EDITOR = { id: "user_ed", email: "ed@example.com", name: "Ed", role: 40, createdAt: "2026-01-01" };

async function setup(entries = 0) {
	host = await createPluginRuntimeTestHost({ site: { name: "Example", url: "https://example.com" } });
	await host.fixtures.collection({ slug: "listing", label: "Listings", labelSingular: "Listing", supports: ["drafts", "revisions"], fields: [{ slug: "title", label: "Title", type: "string" }, { slug: "summary", label: "Summary", type: "text" }, { slug: "site_overrides", label: "Overrides", type: "json" }] } as never);
	await host.fixtures.taxonomyDefinition({ name: "site", label: "Sites", collections: ["listing"] });
	await host.fixtures.plugin.setting("collections", "listing");
	await host.fixtures.plugin.setting("overrideFields", JSON.stringify({ listing: ["summary"] }));
	await host.actions.plugin.activate();
	const ids: string[] = [];
	for (let i = 0; i < entries; i++) ids.push((await host.fixtures.content("listing", { slug: `place-${i}`, data: { title: `Place ${i}`, summary: "Shared words" } } as never)).id);
	return { h: host, ids };
}

const addSite = (h: PluginRuntimeTestHost, name: string, key: string, domains: string) => h.admin.submit("/sites", "add", { name, key, domains });

describe("sites", () => {
	it("adds sites as taxonomy terms, publishes their config for the site kit, and refuses a shared domain", async () => {
		const { h } = await setup();
		expect(JSON.stringify(await h.admin.loadPage("/sites"))).toContain("No sites yet");
		await addSite(h, "North Shore", "north", "north.example, www.north.example");
		expect(JSON.stringify(await addSite(h, "Copycat", "copycat", "north.example"))).toContain("Another site already uses one of those domains");
		expect(JSON.stringify(await addSite(h, "Bad", "Bad Key", ""))).toContain("Check the fields");
		const config = (await h.transport.invokeRoute("config", {}, { method: "GET" })) as { sites: Array<{ key: string; domains: string[] }> };
		expect(config.sites).toEqual([expect.objectContaining({ key: "north", domains: ["north.example", "www.north.example"] })]);
	});
});

describe("publishing rule", () => {
	it("refuses to publish or schedule an entry on no site, and allows it once the panel ticks one", async () => {
		const { h, ids } = await setup(1);
		await addSite(h, "South Bay", "south", "south.example");
		expect(JSON.stringify(await h.actions.content.publish("listing", ids[0]!))).toContain("PUBLISH_REJECTED");
		expect(JSON.stringify(await h.actions.content.schedule("listing", ids[0]!, { scheduledAt: new Date(Date.now() + 86_400_000).toISOString() } as never))).toContain("SCHEDULE_REJECTED");

		const panel = JSON.stringify(await h.admin.loadEditorPanel("sites", "listing", ids[0]!, { user: EDITOR }));
		expect(panel).toContain("South Bay");
		await h.admin.submitEditorPanel("sites", "listing", ids[0]!, "panel_sites", { sites: ["south"] }, { user: EDITOR });
		expect(JSON.stringify(await h.actions.content.publish("listing", ids[0]!))).not.toContain("PUBLISH_REJECTED");
	});
});

describe("per-site wording", () => {
	it("saves overrides only for allowed fields, per site", async () => {
		const { h, ids } = await setup(1);
		await addSite(h, "North Shore", "north", "north.example");
		await h.admin.submitEditorPanel("sites", "listing", ids[0]!, "panel_sites", { sites: ["north"] }, { user: EDITOR });
		const res = JSON.stringify(await h.admin.submitEditorPanel("sites", "listing", ids[0]!, "panel_ov:north", { summary: "North Shore words", title: "Hijack" }, { user: EDITOR }));
		expect(res).toContain("Publish the entry to make the change live");
		// The panel shows the draft's override straight away; the title wasn't touched.
		expect(res).toContain('"initial_value":"North Shore words"');
		await h.actions.content.publish("listing", ids[0]!);
		const item = await h.inspect.content.get("listing", ids[0]!);
		expect(item?.data.site_overrides).toEqual({ north: { summary: "North Shore words" } });
		expect(item?.data.title).toBe("Place 0");
	});
});

describe("finding entries with no site", () => {
	it("checks a large collection a page at a time within the budget, then assigns in batches", async () => {
		const { h } = await setup(45);
		await addSite(h, "North Shore", "north", "north.example");
		await h.admin.submit("/sites", "scan", { collection: "listing" });
		for (let i = 0; i < 4; i++) await h.transport.invokeHook("cron", { name: "minute", scheduledAt: new Date().toISOString() });
		expect(JSON.stringify(await h.admin.loadPage("/sites"))).toContain("45 checked, 45 with no site, finished");
		for (let i = 0; i < 4; i++) await h.admin.submit("/sites", "assign", { site: "north" });
		const remaining = JSON.stringify(await h.admin.loadPage("/sites"));
		expect(remaining).toContain("with no site");
		const terms = await h.inspect.content.terms("listing", (await h.inspect.content.list("listing"))[0]!.id);
		expect(JSON.stringify(terms)).toContain("north");
	});
});

describe("site kit", () => {
	const sites = defineSites([
		{ key: "north", name: "North Shore", domains: ["north.example", "www.north.example"], locale: "en-GB" },
		{ key: "south", name: "South Bay", domains: ["south.example"], locale: "en-GB" },
	]);

	it("resolves hosts, and allows ?site= switching only in development", () => {
		expect(resolveSite(sites, new URL("https://www.north.example/x"), null).site?.key).toBe("north");
		expect(resolveSite(sites, new URL("https://example.org/"), null).site).toBeNull();
		// A spoofed Host: localhost in production gets nothing.
		expect(resolveSite(sites, new URL("http://localhost/?site=south"), null).site).toBeNull();
		expect(resolveSite(sites, new URL("http://localhost:4517/?site=south"), null, { dev: true })).toMatchObject({ site: { key: "south" }, remember: "south" });
	});

	it("sends secondary domains to the canonical one, and 404s unknown hosts", async () => {
		const mw = multisite({ sites });
		const ctx = (url: string) => ({ url: new URL(url), request: new Request(url), locals: {} as Record<string, unknown>, cookies: { get: () => undefined, set: () => {} } });
		const next = async () => new Response("page");
		const redirect = await mw(ctx("https://www.north.example/places?x=1"), next);
		expect(redirect.status).toBe(301);
		expect(redirect.headers.get("location")).toBe("https://north.example/places?x=1");
		expect((await mw(ctx("https://evil.example/"), next)).status).toBe(404);
		const c = ctx("https://south.example/");
		const ok = await mw(c, next);
		expect(ok.headers.get("vary")).toBe("Host");
		expect((c.locals.site as { key: string }).key).toBe("south");
		expect((await mw(ctx("https://north.example/_emdash/admin"), next)).status).toBe(200);
	});

	it("applies only allowed overrides, and builds per-site filters, sitemaps, robots and alternates", () => {
		const data = { id: "1", slug: "x", summary: "shared", site_overrides: { north: { summary: "local", slug: "hijack" } } };
		expect(withSiteOverrides(sites.byKey.get("north")!, data, ["summary"])).toMatchObject({ summary: "local", slug: "x" });
		expect(siteWhere(sites.all[0]!, { category: "stay" })).toEqual({ category: "stay", site: "north" });
		expect(sitemapXml([{ loc: "https://north.example/a?b=1&c=2", lastmod: "2026-11-30T10:00:00Z" }])).toContain("<loc>https://north.example/a?b=1&amp;c=2</loc><lastmod>2026-11-30</lastmod>");
		expect(robotsTxt(sites.all[1]!)).toContain("Sitemap: https://south.example/sitemap.xml");
		expect(alternates(sites, ["north", "south"], "/places/x")).toEqual([
			{ hreflang: "en-GB", href: "https://north.example/places/x" },
			{ hreflang: "en-GB", href: "https://south.example/places/x" },
		]);
	});
});

describe("languages", () => {
	const sites = defineSites([
		{ key: "wales", name: "Visit Gwent", domains: ["gwent.example"], locales: ["en-GB", "cy"], fallbacks: { cy: ["en-GB"] } },
		{ key: "europe", name: "Europe", domains: ["eu.example"], locales: ["en-GB", "fr", "de"], fallbacks: { de: ["fr"] }, prefixDefault: true },
	]);
	const wales = sites.byKey.get("wales")!;
	const europe = sites.byKey.get("europe")!;

	it("reads the language from the path and builds localised paths per site", () => {
		expect(localeFromPath(wales, "/cy/places/x")).toEqual({ locale: "cy", rest: "/places/x", prefixed: true });
		expect(localeFromPath(wales, "/places/x")).toEqual({ locale: "en-GB", rest: "/places/x", prefixed: false });
		expect(localisedPath(wales, "en-GB", "/places/x")).toBe("/places/x");
		expect(localisedPath(wales, "cy", "/places/x")).toBe("/cy/places/x");
		expect(localisedPath(europe, "en-GB", "/")).toBe("/en-GB");
	});

	it("falls back through the site's own chain and says so", async () => {
		expect(localeChain(europe, "de")).toEqual(["de", "fr", "en-GB"]);
		const store: Record<string, string> = { fr: "Bonjour", "en-GB": "Hello" };
		const r = await entryInLocale(async (l) => ({ entry: store[l] ?? null }), europe, "de");
		expect(r).toEqual({ entry: "Bonjour", locale: "fr", fellBack: true });
		expect(await entryInLocale(async (l) => ({ entry: l === "cy" ? "Helo" : null }), wales, "cy")).toEqual({ entry: "Helo", locale: "cy", fellBack: false });
	});

	it("builds hreflang across sites and languages, one URL per language", () => {
		const translations = [
			{ locale: "en-GB", slug: "castle" },
			{ locale: "cy", slug: "castell" },
			{ locale: "fr", slug: "chateau" },
		];
		expect(alternatesFor(sites, ["wales", "europe"], translations, (slug) => `/places/${slug}`)).toEqual([
			{ hreflang: "en-GB", href: "https://gwent.example/places/castle" },
			{ hreflang: "cy", href: "https://gwent.example/cy/places/castell" },
			{ hreflang: "fr", href: "https://eu.example/fr/places/chateau" },
		]);
	});

	it("finds missing and out-of-date translations for a site in the background", async () => {
		host = await createPluginRuntimeTestHost({ site: { name: "Example", url: "https://example.com" }, i18n: { defaultLocale: "en-GB", locales: ["en-GB", "cy"], fallback: { cy: "en-GB" } } as never });
		const h = host;
		await h.fixtures.collection({ slug: "listing", label: "Listings", labelSingular: "Listing", fields: [{ slug: "title", label: "Title", type: "string" }] } as never);
		await h.fixtures.taxonomyDefinition({ name: "site", label: "Sites", collections: ["listing"] });
		await h.fixtures.plugin.setting("collections", "listing");
		await h.actions.plugin.activate();
		await h.admin.submit("/sites", "add", { name: "Visit Gwent", key: "wales", domains: "gwent.example", locales: "en-GB, cy", fallbacks: "cy: en-GB" });
		expect(JSON.stringify(await h.admin.submit("/sites", "add", { name: "Bad", key: "bad", domains: "bad.example", locales: "en-GB", fallbacks: "cy: en-GB" }))).toContain("Fallbacks can only use languages listed");

		const castle = await h.fixtures.content("listing", { slug: "castle", locale: "en-GB", data: { title: "Castle" } } as never);
		await h.fixtures.content("listing", { slug: "mill", locale: "en-GB", data: { title: "Mill" } } as never);
		await h.actions.content.create("listing", { data: { title: "Castell" }, slug: "castell", locale: "cy", translationOf: castle.id } as never);

		const view = JSON.stringify(await h.admin.submit("/translations", "tr_start", { site: "wales", collection: "listing" }));
		expect(view).toContain("2 checked, 1 need work, finished");
		expect(view).toContain("Mill");
		const status = (await h.transport.invokeRoute("translations/status", {}, { method: "GET", user: EDITOR })) as { status: { rows: Array<{ title: string; missing: string[] }> } };
		expect(status.status.rows).toEqual([expect.objectContaining({ title: "Mill", missing: ["cy"] })]);
	});
});
