import { afterEach, describe, expect, it } from "vitest";

import { createPluginRuntimeTestHost, type PluginRuntimeTestHost } from "@emdash-cms/plugin-test";

import { goRoute } from "../src/astro";
import { matcher } from "../src/match";
import { buildLink, canMove, statusOf, toMinor } from "../src/networks";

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
const POSTBACK = "pb-secret-0123456789";
const ADMIN = { id: "user_admin", email: "admin@example.com", name: "Admin", role: 50, createdAt: "2026-01-01" };
const EDITOR = { id: "user_editor", email: "ed@example.com", name: "Ed", role: 40, createdAt: "2026-01-01" };

async function setup() {
	host = await createPluginRuntimeTestHost({ site: { name: "Example", url: "https://example.com" } });
	await host.fixtures.plugin.setting("serverKey", KEY);
	await host.fixtures.plugin.setting("postbackSecret", POSTBACK);
	await host.fixtures.plugin.setting("webhookSecret", "whsec_test");
	await host.actions.plugin.activate();
	return host;
}

const api = (h: PluginRuntimeTestHost, route: string, body: unknown = {}, user = ADMIN) => h.transport.invokeRoute(route, body, { method: "POST", user }) as Promise<Record<string, any>>;
const raw = async (h: PluginRuntimeTestHost, route: string, init: { method?: string; headers?: Record<string, string>; body?: unknown; query?: string }) => {
	const res = await h.actions.routes.request(route, { method: init.method ?? "POST", headers: init.headers, body: init.body, ...(init.query ? { url: `https://example.com/_emdash/api/plugins/affiliates/${route}?${init.query}` } : {}) });
	return ((await res.json()) as { data: Record<string, any> }).data;
};
const click = (h: PluginRuntimeTestHost, body: Record<string, unknown>, key = KEY) => raw(h, "click", { headers: { "x-server-key": key }, body: { visitor: { human: true, page: "/stay/feathers", country: "GB", device: "mobile" }, ...body } });

async function awin(h: PluginRuntimeTestHost) {
	await h.admin.submit("/networks", "account:awin", { publisher_id: "5678" }, { user: ADMIN } as never);
	return (await api(h, "programmes/save", { name: "Sykes Cottages", network: "awin", hosts: ["sykescottages.co.uk"], params: { advertiser_id: "3317" }, status: "active" })).id as string;
}

describe("networks", () => {
	it("builds each network's tracked link with the click id where the network expects it", () => {
		const d = new URL("https://www.booking.com/hotel/gb/feathers.html");
		const click = "abcdefghijklmnop";
		expect(buildLink("awin", { destination: d, click, account: { publisher_id: "5678" }, programme: { advertiser_id: "3317" } }).toString()).toBe(`https://www.awin1.com/cread.php?awinmid=3317&awinaffid=5678&clickref=${click}&ued=${encodeURIComponent(d.toString())}`);
		expect(buildLink("booking", { destination: d, click, account: { aid: "123" }, programme: {} }).searchParams.get("label")).toBe(click);
		expect(buildLink("partnerize", { destination: d, click, account: {}, programme: { camref: "1101l3" } }).toString()).toContain("/pubref:abcdefghijklmnop/destination:");
		expect(buildLink("cj", { destination: d, click, account: { website_id: "100" }, programme: { ad_id: "200" } }).toString()).toMatch(/^https:\/\/www\.anrdoezrs\.net\/click-100-200\?sid=abcdefghijklmnop&url=/);
		expect(() => buildLink("awin", { destination: d, click, account: {}, programme: { advertiser_id: "1" } })).toThrow("account.publisher_id");
		expect(() => buildLink("impact", { destination: d, click, account: { media_partner_id: "1" }, programme: { tracking_domain: "not a host", ad_id: "1", campaign_id: "2" } })).toThrow("tracking_domain");
	});

	it("maps statuses and money, and only lets statuses move forward", () => {
		expect(statusOf("awin", "1")).toBe("approved");
		expect(statusOf("booking", "Cancelled by guest")).toBe("declined");
		expect(statusOf("cj", "locked")).toBe("approved");
		expect(statusOf("impact", "whatever")).toBe("pending");
		expect(toMinor("£1,234.50")).toBe(123450);
		expect(toMinor("-3.20")).toBe(-320);
		expect(toMinor("n/a")).toBeNull();
		expect(canMove("pending", "approved")).toBe(true);
		expect(canMove("approved", "pending")).toBe(false);
		expect(canMove("approved", "declined")).toBe(true);
		expect(canMove("paid", "declined")).toBe(false);
	});

	it("marks links in order: managed path, managed destination, then the programme's hosts", () => {
		const m = matcher(
			{
				prefix: "/go/",
				disclosure: "",
				programmes: [
					{ id: "p1", name: "Booking", network: "booking", hosts: ["booking.com"], autoLink: true, active: true },
					{ id: "p2", name: "Paused", network: "awin", hosts: ["paused.example"], autoLink: true, active: false },
					{ id: "p3", name: "Managed only", network: "tracked", hosts: ["expedia.co.uk"], autoLink: false, active: true },
				],
				links: [{ slug: "feathers-x1", programmeId: "p3", destination: "https://www.expedia.co.uk/Feathers.h1/" }],
			},
			["example.com"],
		);
		expect(m.decorate("https://example.com/go/feathers-x1")).toMatchObject({ href: "/go/feathers-x1", isAffiliate: true });
		expect(m.decorate("https://expedia.co.uk/Feathers.h1")).toMatchObject({ href: "/go/feathers-x1", rel: "sponsored noopener" });
		expect(m.decorate("https://expedia.co.uk/Other.h2").isAffiliate).toBe(false);
		expect(m.decorate("https://secure.booking.com/hotel/x.html", "nofollow")).toMatchObject({ href: `/go/u?to=${encodeURIComponent("https://secure.booking.com/hotel/x.html")}`, rel: "nofollow sponsored noopener" });
		expect(m.decorate("https://paused.example/a").isAffiliate).toBe(false);
		expect(m.hasAffiliateLinks({ body: [{ markDefs: [{ href: "https://booking.com/x" }] }] })).toBe(true);
		expect(m.hasAffiliateLinks({ body: "plain text" })).toBe(false);
	});
});

describe("programmes and links", () => {
	it("refuses a programme whose account isn't set up, then saves it once it is", async () => {
		const h = await setup();
		expect(await api(h, "programmes/save", { name: "Sykes", network: "awin", hosts: ["sykescottages.co.uk"], params: { advertiser_id: "3317" }, status: "active" })).toEqual({ ok: false, error: "SETTING_MISSING:account.publisher_id" });
		expect(await api(h, "programmes/save", { name: "Sykes", network: "awin", hosts: ["sykescottages.co.uk"], params: { advertiser_id: "3317" }, status: "active" }, EDITOR)).toMatchObject({ ok: false });
		const id = await awin(h);
		expect(id).toMatch(/^prg_/);
		const audit = (await h.inspect.storage.list<{ action: string }>("audit")).map((a) => a.data.action);
		expect(audit).toContain("affiliates.programme.create");
	});

	it("keeps managed links on the programme's hosts, with unique paths", async () => {
		const h = await setup();
		await awin(h);
		const made = await api(h, "links/create", { destination: "https://www.sykescottages.co.uk/cottage/x", name: "Cottage X", slug: "cottage-x" });
		expect(made).toMatchObject({ ok: true, path: "/go/cottage-x" });
		expect(await api(h, "links/create", { destination: "https://www.sykescottages.co.uk/cottage/y", slug: "cottage-x" })).toEqual({ ok: false, error: "SLUG_TAKEN" });
		expect(await api(h, "links/create", { destination: "https://evil.example/", slug: "evil" })).toEqual({ ok: false, error: "NO_PROGRAMME" });
		expect(await api(h, "links/create", { destination: "https://evil.example/", programmeId: made.programmeId })).toEqual({ ok: false, error: "DESTINATION_NOT_MERCHANT" });
	});
});

describe("the redirect", () => {
	it("needs the server key, gives a fresh click id each time, and records people only", async () => {
		const h = await setup();
		await awin(h);
		expect(await click(h, { to: "https://www.sykescottages.co.uk/cottage/x" }, "wrong")).toEqual({ ok: false, error: "FORBIDDEN" });
		const a = await click(h, { to: "https://www.sykescottages.co.uk/cottage/x" });
		const b = await click(h, { to: "https://www.sykescottages.co.uk/cottage/x" });
		const ca = new URL(a.url).searchParams.get("clickref");
		expect(a).toMatchObject({ ok: true, tracked: true });
		expect(ca).toMatch(/^[a-z2-7]{16}$/);
		expect(ca).not.toBe(new URL(b.url).searchParams.get("clickref"));
		expect(new URL(a.url).searchParams.get("ued")).toBe("https://www.sykescottages.co.uk/cottage/x");
		await click(h, { to: "https://www.sykescottages.co.uk/cottage/x", visitor: { human: false } });
		const clicks = await h.inspect.storage.list<Record<string, any>>("clicks");
		expect(clicks).toHaveLength(2);
		expect(clicks[0]!.data).toMatchObject({ page: "/stay/feathers", country: "GB", device: "mobile" });
	});

	it("is never an open redirect, and a paused programme's links still reach the merchant untracked", async () => {
		const h = await setup();
		const id = await awin(h);
		await api(h, "links/create", { destination: "https://www.sykescottages.co.uk/cottage/x", slug: "cottage-x" });
		expect(await click(h, { to: "https://evil.example/phish" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await click(h, { to: "javascript:alert(1)" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await click(h, { slug: "nope" })).toEqual({ ok: false, error: "NOT_FOUND" });
		await api(h, "programmes/save", { id, name: "Sykes Cottages", network: "awin", status: "paused" });
		expect(await click(h, { slug: "cottage-x" })).toMatchObject({ ok: true, tracked: false, url: "https://www.sykescottages.co.uk/cottage/x" });
		// Auto links of a paused programme are no longer ours to redirect.
		expect(await click(h, { to: "https://www.sykescottages.co.uk/cottage/x" })).toEqual({ ok: false, error: "NOT_FOUND" });
	});
});

describe("conversions", () => {
	it("takes postbacks by GET with the token, matches the click, and keeps statuses moving forward", async () => {
		const h = await setup();
		await awin(h);
		const a = await click(h, { to: "https://www.sykescottages.co.uk/cottage/x" });
		const cid = new URL(a.url).searchParams.get("clickref")!;
		const pb = (query: string, token = POSTBACK) => raw(h, "postback", { method: "GET", query: `network=awin&token=${token}&${query}` });
		expect(await pb("id=T1&commission=10", "wrong")).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await pb(`id=T1&click=${cid}&status=pending&amount=250.00&commission=12.50&currency=gbp`)).toMatchObject({ ok: true, outcome: "added", matched: true });
		expect(await pb(`id=T1&click=${cid}&status=pending&amount=250.00&commission=12.50&currency=gbp`)).toMatchObject({ outcome: "unchanged" });
		expect(await pb(`id=T1&status=approved&commission=12.50`)).toMatchObject({ outcome: "updated" });
		await pb(`id=T1&status=pending&commission=12.50`);
		// A form-encoded POST, with the network's own field names and the token in a header.
		const form = await h.actions.routes.request("postback", { method: "POST", url: "https://example.com/_emdash/api/plugins/affiliates/postback?network=awin", headers: { "x-postback-token": POSTBACK, "content-type": "application/x-www-form-urlencoded" }, rawBody: "Transaction+Id=T2&Commission+Amount=3.00&Commission+Status=1" });
		expect(((await form.json()) as { data: Record<string, unknown> }).data).toMatchObject({ ok: true, outcome: "added", matched: false });
		const conv = (await h.inspect.storage.list<Record<string, any>>("conversions")).find((c) => c.data.externalId === "T1");
		expect(conv!.data).toMatchObject({ status: "approved", commission: 1250, amount: 25000, currency: "GBP", page: "/stay/feathers" });
		const rep = await api(h, "report", { days: 30 });
		expect(rep.clicks).toBe(1);
		expect(rep.programmes.find((p: any) => p.name === "Sykes Cottages").earnings.GBP).toMatchObject({ count: 1, commission: 1250, approved: 1250 });
		expect(rep.pages[0]).toMatchObject({ page: "/stay/feathers", clicks: 1 });
	});

	it("imports a network's CSV in the background, idempotently, reporting rows it can't read", async () => {
		const h = await setup();
		await awin(h);
		const drain = async () => {
			for (let i = 0; i < 5 && (await h.inspect.kv.get("import:queue")); i++) await h.transport.invokeHook("cron", { name: "minute", scheduledAt: new Date().toISOString() });
		};
		const csv = "Transaction Id,Click Ref,Commission Status,Sale Amount,Commission Amount,Sale Currency,Transaction Date\nA1,,1,100.00,5.00,GBP,2026-11-02\nA2,,2,80.00,-4.00,GBP,2026-11-03\n,,1,1,1,GBP,2026-11-03\n";
		await h.admin.submit("/conversions", "import", { network: "awin", csv, file: "awin-nov.csv" }, { user: ADMIN } as never);
		await drain();
		const runs = (await h.inspect.storage.list<Record<string, any>>("imports")).filter((r) => r.data.file === "awin-nov.csv");
		expect(runs[0]!.data).toMatchObject({ added: 2, unmatched: 2, problems: ["no transaction id"] });
		await h.admin.submit("/conversions", "import", { network: "awin", csv }, { user: ADMIN } as never);
		await drain();
		const all = await h.inspect.storage.list<Record<string, any>>("imports");
		const second = all.find((r) => r.data.file === null);
		expect(all.map((r) => r.data.file).sort()).toEqual(["awin-nov.csv", null]);
		expect(second!.data).toMatchObject({ added: 0, unchanged: 2 });
		expect(await h.inspect.storage.list("conversions")).toHaveLength(2);
	});
});

/** The test host answers exact URLs: register this minute's and the next minute's sync window. */
async function awinAnswers(h: PluginRuntimeTestHost, res: () => Response) {
	for (const offset of [0, 60_000]) {
		const to = new Date(Math.floor((Date.now() + offset) / 60_000) * 60_000);
		const from = new Date(to.getTime() - 30 * 86_400_000);
		const q = new URLSearchParams({ startDate: from.toISOString().slice(0, 19), endDate: to.toISOString().slice(0, 19), timezone: "UTC", dateType: "transaction" });
		await h.http.respond(`https://api.awin.com/publishers/5678/transactions/?${q}`, res());
	}
}

describe("reporting APIs", () => {
	it("syncs Awin transactions daily through the import queue, matched to clicks", async () => {
		const h = await setup();
		await h.fixtures.plugin.setting("awinApiToken", "awin-token");
		await awin(h);
		const a = await click(h, { to: "https://www.sykescottages.co.uk/cottage/x" });
		const cid = new URL(a.url).searchParams.get("clickref")!;
		const body = [
			{ id: 9001, clickRefs: { clickRef: cid }, commissionStatus: "approved", saleAmount: { amount: 400, currency: "GBP" }, commissionAmount: { amount: 20, currency: "GBP" }, transactionDate: "2026-11-20T10:00:00" },
			{ id: 9002, commissionStatus: "pending", saleAmount: { amount: 100, currency: "GBP" }, commissionAmount: { amount: 5, currency: "GBP" }, transactionDate: "2026-11-21T10:00:00" },
		];
		const today = new Date();
		await awinAnswers(h, () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
		await h.transport.invokeHook("cron", { name: "daily", scheduledAt: today.toISOString() });
		for (let i = 0; i < 4; i++) await h.transport.invokeHook("cron", { name: "minute", scheduledAt: today.toISOString() });
		const req = h.http.requests().find((r) => String(r.url).includes("api.awin.com"));
		expect(String(req?.url)).toContain("timezone=UTC");
		const convs = await h.inspect.storage.list<Record<string, any>>("conversions");
		expect(convs.map((c) => [c.data.externalId, c.data.status, c.data.commission, c.data.page]).sort()).toEqual([
			["9001", "approved", 2000, "/stay/feathers"],
			["9002", "pending", 500, null],
		]);
		expect(await h.inspect.kv.get("sync:last:awin")).toMatchObject({ rows: 2, error: null });
	});

	it("records a failed sync without leaking the token", async () => {
		const h = await setup();
		await h.fixtures.plugin.setting("awinApiToken", "secret-awin-token");
		await awin(h);
		await awinAnswers(h, () => new Response("Unauthorised", { status: 401 }));
		await h.transport.invokeHook("cron", { name: "daily", scheduledAt: new Date().toISOString() });
		await h.transport.invokeHook("cron", { name: "minute", scheduledAt: new Date().toISOString() });
		const last = await h.inspect.kv.get<Record<string, any>>("sync:last:awin");
		expect(last?.error).toContain("answered 401");
		expect(JSON.stringify(last)).not.toContain("secret-awin-token");
	});
});

describe("pages and admin", () => {
	it("notes which entries link to a programme's hosts", async () => {
		const h = await setup();
		await awin(h);
		await h.transport.invokeHook("content:afterSave", { collection: "places", id: "p1", isNew: true, content: { id: "p1", body: [{ markDefs: [{ href: "https://www.sykescottages.co.uk/cottages/chipping-norton" }] }] } });
		await h.transport.invokeHook("content:afterSave", { collection: "places", id: "p2", isNew: true, content: { id: "p2", website: "https://example.org" } });
		expect((await api(h, "pages", { host: "sykescottages.co.uk" })).pages).toEqual([{ entry: "places:p1", programme: "Sykes Cottages", url: "https://www.sykescottages.co.uk/cottages/chipping-norton" }]);
	});

	it("keeps network accounts to administrators on the admin screens too", async () => {
		const h = await setup();
		await awin(h);
		const view = (await h.admin.submit("/networks", "account:awin", { publisher_id: "9999" }, { user: EDITOR } as never)) as { toast?: { type: string } };
		expect(view.toast).toMatchObject({ type: "error" });
		expect(await h.inspect.kv.get("account:awin")).toEqual({ publisher_id: "5678" });
	});

	it("renders every admin page and the widget", async () => {
		const h = await setup();
		await awin(h);
		await click(h, { to: "https://www.sykescottages.co.uk/" });
		for (const page of ["/report", "/programmes", "/links", "/conversions", "/networks", "/pages", "/opportunities", "/webhooks", "/audit"]) {
			const view = await h.admin.loadPage(page, { user: ADMIN } as never);
			expect(JSON.stringify(view)).not.toContain("Something went wrong");
		}
		expect(JSON.stringify(await h.admin.loadWidget("clicks", { user: ADMIN } as never))).toContain("Clicks, 30 days");
	});
});

describe("placement and source, through /go/", () => {
	it("records where on the page and where from, attributes the sale to both, and reports and exports them", async () => {
		const h = await setup();
		await awin(h);
		// The site's /go/ route, calling the sandboxed plugin as EmDash would.
		const handle = async (_id: string, method: string, path: string, req: Request) => {
			const res = await h.actions.routes.request(path.slice(1), { method, headers: Object.fromEntries(req.headers), body: await req.json() });
			return (await res.json()) as unknown;
		};
		const { GET } = goRoute({ key: KEY });
		const to = encodeURIComponent("https://www.sykescottages.co.uk/cottage/x");
		const visit = async (query: string, referer: string) => {
			const url = `https://example.com/go/u?to=${to}&${query}`;
			return GET({ request: new Request(url, { headers: { "user-agent": "Mozilla/5.0 (iPhone) Mobile Safari", referer } }), url: new URL(url), params: { path: "u" }, locals: { emdash: { handlePublicPluginApiRoute: handle } } });
		};
		const res = await visit("pl=hero&ref=www.google.co.uk", "https://example.com/stay/feathers");
		expect(res.status).toBe(302);
		const location = res.headers.get("location")!;
		expect(location).toMatch(/^https:\/\/www\.awin1\.com\//);
		expect(location).not.toContain("hero");
		expect(location).not.toContain("google");
		expect((await visit("pl=inline", "https://example.com/stay/feathers?utm_source=newsletter&utm_campaign=spring")).status).toBe(302);
		const clicks = await h.inspect.storage.list<Record<string, any>>("clicks");
		const hero = clicks.find((c) => c.data.placement === "hero")!;
		expect(hero.data).toMatchObject({ page: "/stay/feathers", channel: "search", referrer: "google.co.uk", device: "mobile" });
		expect(clicks.find((c) => c.data.placement === "inline")!.data).toMatchObject({ channel: "campaign", utm: { source: "newsletter", campaign: "spring" } });
		const cid = new URL(location).searchParams.get("clickref")!;
		expect(cid).toBe(hero.id);
		await raw(h, "postback", { method: "GET", query: `network=awin&token=${POSTBACK}&id=T1&click=${cid}&commission=12.50&amount=250&status=approved` });
		const conv = (await h.inspect.storage.list<Record<string, any>>("conversions"))[0]!;
		expect(conv.data).toMatchObject({ placement: "hero", channel: "search", page: "/stay/feathers", rolled: 1 });
		const rep = await api(h, "report", { days: 7 }, EDITOR);
		expect(rep.totals).toMatchObject({ clicks: 2, conversions: 1, conversionRate: 0.5 });
		expect(rep.totals.earnings.GBP).toMatchObject({ commission: 1250, epc: 625, aov: 25000 });
		expect(rep.breakdowns.placement.find((r: any) => r.key === "hero").earnings.GBP).toMatchObject({ commission: 1250, epc: 1250 });
		expect(rep.breakdowns.channel.map((r: any) => r.key).sort()).toEqual(["campaign", "search"]);
		expect(await api(h, "export/link", { kind: "clicks" }, EDITOR)).toMatchObject({ ok: false });
		const link = await api(h, "export/link", { kind: "conversions", days: 7 });
		const csv = await h.actions.routes.request("export", { method: "GET", url: link.url });
		expect(csv.status).toBe(200);
		expect(await csv.text()).toContain(",hero,search,");
	});
});

describe("geo and split managed links, through /go/", () => {
	/** The site's /go/ route, calling the sandboxed plugin as EmDash would. */
	const go = (h: PluginRuntimeTestHost) => {
		const handle = async (_id: string, method: string, path: string, req: Request) => {
			const res = await h.actions.routes.request(path.slice(1), { method, headers: Object.fromEntries(req.headers), body: await req.json() });
			return (await res.json()) as unknown;
		};
		const { GET } = goRoute({ key: KEY });
		return (slug: string, headers: Record<string, string> = {}) => {
			const url = `https://example.com/go/${slug}`;
			return GET({ request: new Request(url, { headers: { "user-agent": "Mozilla/5.0 (Macintosh) Safari", referer: "https://example.com/stay/feathers", ...headers } }), url: new URL(url), params: { path: slug }, locals: { emdash: { handlePublicPluginApiRoute: handle } } });
		};
	};

	it("sends each country to its own destination, tracked by the programme that covers it", async () => {
		const h = await setup();
		await awin(h);
		await h.admin.submit("/networks", "account:booking", { aid: "123" }, { user: ADMIN } as never);
		const booking = (await api(h, "programmes/save", { name: "Booking.com", network: "booking", status: "active" })).id as string;
		await api(h, "links/create", { destination: "https://www.sykescottages.co.uk/cottage/x", slug: "cottage-x", tags: ["cottages"] });
		expect(await api(h, "links/update", { slug: "cottage-x", geo: { DE: "https://www.booking.com/de.html" } }, EDITOR)).toMatchObject({ ok: false });
		expect(await api(h, "links/update", { slug: "cottage-x", geo: { DE: "https://www.booking.com/de.html", FR: "https://gites.example/fr" } })).toMatchObject({ ok: true });
		const visit = go(h);
		const de = await visit("cottage-x", { "cf-ipcountry": "DE" });
		expect(de.status).toBe(302);
		const deUrl = new URL(de.headers.get("location")!);
		expect(deUrl.hostname).toBe("www.booking.com");
		expect(deUrl.searchParams.get("aid")).toBe("123");
		const gb = await visit("cottage-x", { "cf-ipcountry": "GB" });
		expect(gb.headers.get("location")).toMatch(/^https:\/\/www\.awin1\.com\//);
		const fr = await visit("cottage-x", { "cf-ipcountry": "FR" });
		expect(fr.headers.get("location")).toBe("https://gites.example/fr");
		const clicks = await h.inspect.storage.list<Record<string, any>>("clicks");
		expect(clicks.map((c) => [c.data.served, c.data.country, c.data.programmeId === booking]).sort()).toEqual([
			["default", "GB", false],
			["geo:DE", "DE", true],
		]);
		expect(clicks[0]!.data.tags).toEqual(["cottages"]);
		const rep = await api(h, "report", { days: 1 }, EDITOR);
		expect(rep.breakdowns.target.map((r: any) => r.label).sort()).toEqual(["/go/cottage-x · DE", "/go/cottage-x · default"]);
	});

	it("rotates a split test by click ID, records each arm and keeps the winner", async () => {
		const h = await setup();
		await awin(h);
		await api(h, "links/create", { destination: "https://www.sykescottages.co.uk/cottage/x", slug: "cottage-x" });
		expect(await api(h, "links/update", { slug: "cottage-x", variants: [{ url: "https://www.sykescottages.co.uk/a" }, { url: "https://www.sykescottages.co.uk/b" }] })).toMatchObject({ ok: true });
		const visit = go(h);
		for (let i = 0; i < 8; i++) {
			const res = await visit("cottage-x");
			expect(res.status).toBe(302);
			const loc = new URL(res.headers.get("location")!);
			const arm = new URL(loc.searchParams.get("ued")!).pathname.slice(1);
			const click = (await h.inspect.storage.list<Record<string, any>>("clicks")).find((c) => c.id === loc.searchParams.get("clickref"))!;
			expect(click.data.served).toBe(`split1:${arm}`);
		}
		const ended = await api(h, "links/split/end", { slug: "cottage-x", keep: "b" });
		expect(ended.link).toMatchObject({ destination: "https://www.sykescottages.co.uk/b", split: null });
		const after = new URL((await visit("cottage-x")).headers.get("location")!);
		expect(after.searchParams.get("ued")).toBe("https://www.sykescottages.co.uk/b");
	});
});

describe("the editor panel and opportunities", () => {
	it("shows the open entry's links, its programmes and what has no programme", async () => {
		const h = await setup();
		await awin(h);
		await h.fixtures.collection({ slug: "posts", label: "Posts", fields: [{ slug: "website", label: "Website", type: "url" }, { slug: "shop", label: "Shop", type: "url" }] } as never);
		const entry = await h.fixtures.content("posts", { slug: "feathers", status: "published", data: { website: "https://www.sykescottages.co.uk/c", shop: "https://www.cottages.com/x" } } as never);
		const view = await h.admin.loadEditorPanel("affiliates", "posts", entry.id, { user: ADMIN } as never);
		const v = JSON.stringify(view);
		expect(v).toContain("Sykes Cottages");
		expect(v).toContain("Tracked");
		expect(v).toContain("No programme earns from these sites yet: cottages.com");
		const editorView = JSON.stringify(await h.admin.loadEditorPanel("affiliates", "posts", entry.id, { user: EDITOR } as never));
		expect(editorView).toContain("cottages.com");
		// The scan finds the same entry for Opportunities.
		expect(await api(h, "opportunities/scan", {})).toMatchObject({ ok: true });
		for (let i = 0; i < 3; i++) await h.transport.invokeHook("cron", { name: "minute", scheduledAt: new Date().toISOString() });
		const opps = await api(h, "opportunities", {}, EDITOR);
		expect(opps.opportunities.map((o: any) => o.site)).toContain("cottages.com");
	});
});
