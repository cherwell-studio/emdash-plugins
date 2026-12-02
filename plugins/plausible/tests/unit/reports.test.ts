import { describe, expect, it } from "vitest";

import { count, duration, getReport } from "../../src/stats";
import { SETTINGS } from "../../src/config";
import { act, api, blocksOf, load, overruns, setup, statsApi, text } from "./helpers";

const KEY = { apiKey: "plausible-key" };

describe("the report route", () => {
	it("asks the Stats API with the key and domain, and shapes the answer", async () => {
		const t = setup(KEY, statsApi());
		const res = await api(t, "report", { range: "7d" });
		expect(res.ok).toBe(true);
		expect(res.report).toMatchObject({
			range: "7d",
			totals: { visitors: 1200, visits: 1500, pageviews: 4100, bounceRate: 52.4, visitDuration: 95 },
			series: [
				[Date.UTC(2026, 10, 28), 30],
				[Date.UTC(2026, 10, 29), 40],
			],
			pages: [{ page: "/walks/", visitors: 500, pageviews: 900 }],
			sources: [{ source: "Google", visitors: 300 }],
		});
		expect(t.requests).toHaveLength(4);
		const first = t.requests[0]!;
		expect(first.url).toBe("https://plausible.io/api/v2/query");
		expect((first.init!.headers as Record<string, string>).authorization).toBe("Bearer plausible-key");
		expect(JSON.parse(String(first.init?.body))).toMatchObject({ site_id: "example.com", date_range: "7d" });
		expect(await overruns(t)).toEqual([]);
	});

	it("keeps a report for the cache time, and asks again when told to", async () => {
		const t = setup(KEY, statsApi());
		await api(t, "report", {});
		await api(t, "report", {});
		expect(t.requests).toHaveLength(4);
		await api(t, "report", { fresh: true });
		expect(t.requests).toHaveLength(8);
		const s = { ...SETTINGS, domain: "example.com", apiKey: "k", cacheMinutes: 15 };
		const later = new Date(Date.now() + 16 * 60_000);
		await getReport(t.ctx, s, "30d", { now: later });
		expect(t.requests).toHaveLength(12);
	});

	it("groups twelve months by month", async () => {
		const t = setup(KEY, statsApi());
		await api(t, "report", { range: "12mo" });
		expect(t.requests.map((r) => JSON.parse(String(r.init?.body)).dimensions?.[0])).toContain("time:month");
	});

	it("turns Plausible's errors into stable codes", async () => {
		expect(await api(setup(KEY, statsApi({}, 401)), "report")).toEqual({ ok: false, error: "KEY_REFUSED" });
		expect(await api(setup(KEY, statsApi({}, 429)), "report")).toEqual({ ok: false, error: "RATE_LIMITED" });
		expect(await api(setup(KEY, statsApi({}, 500)), "report")).toEqual({ ok: false, error: "PLAUSIBLE_ERROR" });
		expect(await api(setup(KEY), "report")).toEqual({ ok: false, error: "NO_NETWORK" });
		expect(await api(setup({}, statsApi()), "report")).toEqual({ ok: false, error: "NO_KEY" });
		expect(await api(setup({ ...KEY, domain: "" }, statsApi()), "report")).toEqual({ ok: false, error: "NO_DOMAIN" });
		expect((await api(setup(KEY, statsApi()), "report", { range: "1y" })).error).toBe("INVALID_INPUT");
	});

	it("copes with odd answers and hides unexpected failures", async () => {
		const odd = setup(KEY, () => Response.json({ results: [{ metrics: ["x"], dimensions: [] }, null, { metrics: [5] }] }));
		const r = (await api(odd, "report")).report;
		expect(r.totals.visitors).toBe(0);
		expect(r.series).toEqual([]);
		expect(r.pages[0]).toEqual({ page: "", visitors: 0, pageviews: 0 });
		const none = setup(KEY, () => Response.json({}));
		expect((await api(none, "report")).report.pages).toEqual([]);
		const broken = setup(KEY, () => new Response("not json"));
		expect(await api(broken, "report")).toEqual({ ok: false, error: "INTERNAL" });
		expect(broken.logs.some((l) => l.level === "error")).toBe(true);
	});

	it("formats durations and counts", () => {
		expect(duration(42)).toBe("42s");
		expect(duration(95)).toBe("1m 35s");
		expect(duration(3725)).toBe("1h 2m");
		expect(count(12345.4)).toBe("12,345");
	});
});

describe("the admin", () => {
	it("asks for the domain, then the key, before showing reports", async () => {
		expect(text(await load(setup({ domain: "" }), "/reports"))).toContain("Enter the site's domain");
		const noKey = await load(setup(), "/reports");
		expect(text(noKey)).toContain("Stats API key");
		expect(blocksOf(noKey, "actions")[0]!.elements[0].url ?? blocksOf(noKey, "actions")[0]!.elements[0]).toBeTruthy();
		expect(text(await load(setup(), "widget:visitors"))).toContain("Set up Plausible");
	});

	it("shows totals, a chart and the top pages and sources", async () => {
		const t = setup({ ...KEY, dashboardUrl: "https://plausible.io/share/example.com?auth=x", tracking: "off" }, statsApi());
		const view = await load(t, "/reports");
		expect(blocksOf(view, "stats")[0]!.items.map((i: { value: string }) => i.value)).toEqual(["1,200", "1,500", "4,100", "52%", "1m 35s"]);
		expect(blocksOf(view, "chart")).toHaveLength(1);
		expect(blocksOf(view, "table").map((b) => b.rows.length)).toEqual([1, 1]);
		expect(text(view)).toContain("Open in Plausible");
		expect(text(view)).toContain("Tracking is off");
		expect(await overruns(t)).toEqual([]);
	});

	it("remembers the chosen range, refreshes on request, and draws twelve months as bars", async () => {
		const t = setup(KEY, statsApi());
		const year = await act(t, "range", "12mo");
		expect(blocksOf(year, "chart")[0]!.config.style).toBe("bar");
		await load(t, "/reports");
		expect(t.requests.map((r) => JSON.parse(String(r.init?.body)).date_range).filter((d) => d !== "12mo")).toEqual([]);
		const before = t.requests.length;
		await act(t, "refresh", "12mo");
		expect(t.requests.length).toBe(before + 4);
		await act(t, "range", "bogus");
		await act(t, "something-else");
		expect(t.requests.length).toBe(before + 4);
	});

	it("says so when there were no visits", async () => {
		const t = setup(KEY, statsApi({ totals: [{ metrics: [0, 0, 0, 0, 0], dimensions: [] }] }));
		const view = await load(t, "/reports");
		expect(blocksOf(view, "empty")).toHaveLength(1);
		expect(blocksOf(view, "chart")).toHaveLength(0);
	});

	it("shows the widget's last seven days", async () => {
		const t = setup(KEY, statsApi());
		const view = await load(t, "widget:visitors");
		expect(blocksOf(view, "stats")[0]!.items[0]).toMatchObject({ value: "1,200", description: "Last 7 days" });
	});

	it("turns failures into a banner", async () => {
		const refused = await load(setup(KEY, statsApi({}, 401)), "/reports");
		expect(blocksOf(refused, "banner")[0]!.title).toContain("refused the Stats API key");
		const t = setup(KEY, () => {
			throw new Error("boom");
		});
		const broken = await act(t, "refresh", "7d");
		expect(blocksOf(broken, "banner")[0]!.title).toBe("Something went wrong. Try again.");
		expect(t.logs.some((l) => l.level === "error")).toBe(true);
		const other = await (await import("./helpers")).admin(setup(KEY, () => { throw new Error("x"); }), { type: "form_submit", action_id: "x", values: {} });
		expect(blocksOf(other, "banner")).toHaveLength(1);
		const page = await load(setup(KEY, () => { throw new Error("x"); }), "/reports");
		expect(blocksOf(page, "banner")).toHaveLength(1);
	});
});
