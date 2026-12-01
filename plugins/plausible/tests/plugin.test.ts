import { afterEach, describe, expect, it } from "vitest";

import { createPluginRuntimeTestHost, type PluginRuntimeTestHost } from "@emdash-cms/plugin-test";

let host: PluginRuntimeTestHost | undefined;

afterEach(async () => {
	if (host) {
		// The call budget: no route or hook may need more host calls than a sandbox allows.
		const over = (await host.inspect.kv.list()).filter((e) => e.id.startsWith("kit:over:"));
		await host.dispose();
		host = undefined;
		expect(over.map((o) => o.id)).toEqual([]);
	}
});

const ADMIN = { id: "user_admin", email: "admin@example.com", name: "Admin", role: 50, createdAt: "2026-01-01" };
const QUERY = "https://plausible.io/api/v2/query";

async function setup(settings: Record<string, unknown> = { domain: "example.com", apiKey: "plausible-key" }) {
	host = await createPluginRuntimeTestHost({ site: { name: "Example", url: "https://example.com" } });
	for (const [k, v] of Object.entries(settings)) await host.fixtures.plugin.setting(k, v);
	await host.actions.plugin.activate();
	return host;
}

const answer = (results: unknown[]) => new Response(JSON.stringify({ results }), { headers: { "content-type": "application/json" } });

/** The four queries a report makes, in the order it makes them. */
async function respondReport(h: PluginRuntimeTestHost) {
	await h.http.respond(QUERY, answer([{ metrics: [1200, 1500, 4100, 52.4, 95], dimensions: [] }]));
	await h.http.respond(QUERY, answer([{ metrics: [40], dimensions: ["2026-11-29"] }]));
	await h.http.respond(QUERY, answer([{ metrics: [500, 900], dimensions: ["/walks/"] }]));
	await h.http.respond(QUERY, answer([{ metrics: [300], dimensions: ["Google"] }]));
}

describe("reports through the sandbox", () => {
	it("reads the Stats API on plausible.io with the secret key, and keeps the report", async () => {
		const h = await setup();
		await respondReport(h);
		const res = (await h.transport.invokeRoute("report", { range: "7d" }, { method: "POST", user: ADMIN })) as Record<string, any>;
		expect(res.ok).toBe(true);
		expect(res.report.totals.visitors).toBe(1200);
		expect(res.report.pages).toEqual([{ page: "/walks/", visitors: 500, pageviews: 900 }]);
		const sent = await h.http.requests();
		expect(sent).toHaveLength(4);
		expect(sent[0]!.headers.authorization).toBe("Bearer plausible-key");
		// The second read comes from KV: no more requests.
		await h.transport.invokeRoute("report", { range: "7d" }, { method: "POST", user: ADMIN });
		expect(await h.http.requests()).toHaveLength(4);
	});

	it("draws a valid Block Kit reports page and widget", async () => {
		const h = await setup();
		await respondReport(h);
		const page = await h.admin.loadPage("/reports", { user: ADMIN });
		expect(JSON.stringify(page)).toContain("Top pages");
		// The widget shows seven days, a different report from the page's thirty.
		await respondReport(h);
		const widget = await h.admin.loadWidget("visitors", { user: ADMIN });
		expect(JSON.stringify(widget)).toContain("1,200");
	});

	it("asks for setup before it has a key", async () => {
		const h = await setup({ domain: "example.com" });
		const page = await h.admin.loadPage("/reports", { user: ADMIN });
		expect(JSON.stringify(page)).toContain("Stats API key");
		expect(await h.http.requests()).toEqual([]);
	});
});
