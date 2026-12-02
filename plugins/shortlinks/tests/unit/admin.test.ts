import { EDITOR, callRoute } from "@cherwell/emdash-kit/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { act, admin, api, blocksOf, load, overruns, plugin, setup, submit, text, visit } from "./helpers";

afterEach(() => {
	vi.useRealTimers();
});

const fieldIds = (view: unknown, blockId: string) => blocksOf(view, "form").find((f) => f.block_id === blockId)?.fields.map((f: { action_id: string }) => f.action_id);

describe("admin: links page", () => {
	it("shows an empty state with the create form open", async () => {
		const t = await setup();
		const view = await load(t, "/links");
		expect(blocksOf(view, "empty")).toHaveLength(1);
		expect(blocksOf(view, "accordion")[0]).toMatchObject({ default_open: true });
		expect(blocksOf(view, "stats")[0]!.items.map((i: { value: string }) => i.value)).toEqual(["0", "0"]);
		expect(fieldIds(view, "create")).toContain("expiresOn");
	});

	it("lists links with their status, pages with a cursor, and filters", async () => {
		const t = await setup();
		for (let i = 0; i < 52; i++) await api(t, "links/create", { target: `https://example.org/${i}`, code: `p-${i}`, campaign: i < 2 ? "spring" : "", title: i === 0 ? "First" : undefined, scope: i === 1 ? "south" : "" });
		await api(t, "links/update", { code: "p-0", changes: { status: "disabled" } });
		await api(t, "links/create", { target: "https://example.org/old", code: "old", expiresOn: "2020-01-01" });
		const view = await load(t, "/links");
		const table = blocksOf(view, "table")[0]!;
		expect(table.rows).toHaveLength(50);
		expect(table.rows[0]).toMatchObject({ link: "/s/old", status: "Expired" });
		expect(table.next_cursor).toBeTruthy();
		expect(blocksOf(view, "stats")[0]!.items.map((i: { value: string }) => i.value)).toEqual(["53", "52"]);
		const more = await act(t, "links_page", { cursor: table.next_cursor });
		const rows = blocksOf(more, "table")[0]!.rows;
		expect(rows).toHaveLength(3);
		expect(rows.find((r: { link: string }) => r.link === "/s/p-0")).toMatchObject({ goesTo: "First", status: "Disabled", campaign: "spring" });
		expect(text(view) + text(more)).toContain("south /s/p-1");
		const filtered = await submit(t, "filter", { campaign: "spring", status: "disabled" });
		expect(blocksOf(filtered, "table")[0]!.rows.map((r: { link: string }) => r.link)).toEqual(["/s/p-0"]);
		const any = await submit(t, "filter", { campaign: "", status: "nonsense" });
		expect(blocksOf(any, "table")[0]!.rows).toHaveLength(50);
		expect(overruns(t)).toEqual([]);
	});

	it("creates a link from the form and opens it, or explains what's wrong", async () => {
		const t = await setup({ linkFields: JSON.stringify([{ key: "cost", label: "Cost centre", type: "text" }]) });
		const made = await submit(t, "create", { target: "https://example.org/a", code: "made", title: "Made", utmSource: "leaflet", cf_cost: "M1", expiresOn: "2099-12-31" });
		expect(made.toast).toEqual({ type: "success", message: "Created /s/made" });
		expect(t.storage.links!.all()[0]!.data).toMatchObject({ custom: { cost: "M1" }, utm: { source: "leaflet" } });
		expect((await submit(t, "create", { target: "nope" })).toast).toEqual({ type: "error", message: "Give a web address starting https:// or http://, or collection:id for an entry." });
		expect((await submit(t, "create", { target: "https://example.org/a", code: "made" })).toast).toMatchObject({ type: "error", message: "That code is already in use." });
		expect((await submit(t, "create", { target: "x" })).toast).toMatchObject({ type: "error", message: "Check the highlighted fields." });
		expect((await submit(t, "create", { target: "https://example.org/a", code: "admin" })).toast).toMatchObject({ type: "success" });
	});

	it("opens a link with its numbers, chart, QR code and edit form", async () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-06-10T12:00:00Z"));
		const t = await setup({ publicOrigin: "https://exm.pl", timeZone: "America/Los_Angeles" });
		await api(t, "links/create", { target: "https://example.org/a", code: "open", utmSource: "s", utmCampaign: "c", expiresOn: "2026-12-31" });
		await visit(t, "open");
		const view = await submit(t, "open", { id: "sl___open" });
		expect(blocksOf(view, "header")[0]!.text).toBe("/s/open");
		expect(text(blocksOf(view, "fields"))).toContain("source=s, campaign=c");
		expect(text(view)).toContain("Last 30 days: 1 click, 0 from QR codes, 0 visits not counted");
		expect(blocksOf(view, "columns")[0]).toBeTruthy();
		expect(text(view)).toContain("GB 1");
		expect(text(view)).toContain("news.example.org 1");
		const img = blocksOf(view, "image")[0]!;
		expect(img.alt).toBe("QR code for https://exm.pl/s/open");
		expect(img.url).toMatch(/^\/_emdash\/api\/plugins\/shortlinks\/qr\?t=qr\./);
		const chart = blocksOf(view, "timeseries_chart")[0] ?? blocksOf(view, "chart")[0];
		expect(text(chart)).toContain(String(Date.parse("2026-06-10T00:00:00Z")));
		// The expiry shows as the date it was entered, in the site's zone.
		expect(text(blocksOf(view, "form").find((f) => f.block_id === "edit"))).toContain('"initial_value":"2026-12-31"');
		const actions = blocksOf(view, "actions")[0]!.elements.map((e: { action_id: string }) => e.action_id);
		expect(actions).toEqual(["back", "disable", "delete"]);
	});

	it("shows scoped links under the site's address, and nothing yet for an untouched link", async () => {
		const t = await setup({ scopeOrigins: '{"south": "https://sth.example/"}' });
		await api(t, "links/create", { target: "https://example.org/a", code: "here", scope: "south" });
		const view = await submit(t, "open", { id: "sl_south_here" });
		expect(blocksOf(view, "header")[0]!.text).toBe("south /s/here");
		expect(blocksOf(view, "image")[0]!.alt).toBe("QR code for https://sth.example/s/here");
		expect(text(view)).toContain("None yet");
		expect(text(blocksOf(view, "fields"))).toContain("—");
	});

	it("labels entry targets in the list and detail", async () => {
		const t = await setup({}, { content: { posts: [{ id: "p1", slug: "p", data: { title: "Spring fair" } }] } });
		await api(t, "links/create", { target: "posts:p1", code: "fair" });
		expect(blocksOf(await load(t, "/links"), "table")[0]!.rows[0].goesTo).toBe("Spring fair");
		expect(text(await submit(t, "open", { id: "sl___fair" }))).toContain("Spring fair (posts:p1)");
	});

	it("saves edits, disables, enables and deletes", async () => {
		const t = await setup();
		await api(t, "links/create", { target: "https://example.org/a", code: "life" });
		const saved = await submit(t, "save:sl___life", { target: "https://example.org/b", title: "Life", campaign: "", utmSource: "", utmMedium: "", utmCampaign: "", expiresOn: "" });
		expect(saved.toast).toEqual({ type: "success", message: "Saved" });
		expect(t.storage.links!.all()[0]!.data).toMatchObject({ target: "https://example.org/b", title: "Life" });
		expect((await submit(t, "save:sl___life", { target: "" })).toast).toMatchObject({ type: "error", message: "Check the highlighted fields." });
		const off = await act(t, "disable", "sl___life");
		expect(blocksOf(off, "actions")[0]!.elements.map((e: { action_id: string }) => e.action_id)).toContain("enable");
		expect((t.storage.links!.all()[0]!.data as { status: string }).status).toBe("disabled");
		await act(t, "enable", "sl___life");
		expect((t.storage.links!.all()[0]!.data as { status: string }).status).toBe("active");
		const gone = await act(t, "delete", "sl___life");
		expect(gone.toast).toEqual({ type: "success", message: "Deleted" });
		expect(t.storage.links!.all()).toHaveLength(0);
		expect((await act(t, "delete", "sl___life")).toast).toEqual({ type: "error", message: "That link no longer exists." });
		expect((await act(t, "disable", 42)).toast).toMatchObject({ type: "error" });
		expect((await submit(t, "open", { id: "sl___nope" })).toast).toMatchObject({ message: "That link no longer exists." });
	});

	it("goes back to the list for back and unknown actions", async () => {
		const t = await setup();
		expect(blocksOf(await act(t, "back"), "empty")).toHaveLength(1);
		expect(blocksOf(await act(t, "mystery"), "empty")).toHaveLength(1);
		expect(blocksOf(await submit(t, "mystery"), "empty")).toHaveLength(1);
		expect(blocksOf(await admin(t, { type: "form_submit", action_id: "filter" }), "empty")).toHaveLength(1);
	});

	it("reports unexpected failures without detail and logs which action", async () => {
		const t = await setup();
		await api(t, "links/create", { target: "https://example.org/a", code: "boom" });
		const original = t.ctx.storage.stats.query;
		t.ctx.storage.stats.query = async () => {
			throw new Error("D1_ERROR: internals");
		};
		const view = await submit(t, "open", { id: "sl___boom" });
		expect(view.toast).toEqual({ type: "error", message: "Something went wrong. Try again." });
		expect(t.logs.find((l) => l.message === "Admin action failed")?.data).toEqual({ action: "open" });
		t.ctx.storage.stats.query = original;
		t.ctx.storage.links.count = async () => {
			throw new Error("down");
		};
		expect(await load(t, "/links")).toEqual({ ok: false, error: "INTERNAL" });
		expect(t.logs.some((l) => (l.data as { action?: string })?.action === "/links")).toBe(true);
	});
});

describe("admin: other pages", () => {
	it("shows the dashboard widget's active count", async () => {
		const t = await setup();
		await api(t, "links/create", { target: "https://example.org/a", code: "w-1" });
		await api(t, "links/create", { target: "https://example.org/a", code: "w-2" });
		await api(t, "links/update", { code: "w-2", changes: { status: "disabled" } });
		const view = await load(t, "widget:clicks");
		expect(blocksOf(view, "stats")[0]!.items).toEqual([{ label: "Active links", value: "1" }]);
	});

	it("shows the import page with a signed export link", async () => {
		const t = await setup();
		const view = await load(t, "/import");
		expect(fieldIds(view, "import")).toEqual(["csv"]);
		expect(text(view)).toMatch(/https:\/\/example\.com\/_emdash\/api\/plugins\/shortlinks\/export\?t=export\./);
		expect(blocksOf(view, "stats")).toHaveLength(0);
	});

	it("imports, shows progress and errors, and processes more on request", async () => {
		const t = await setup();
		const rows = Array.from({ length: 12 }, (_, i) => `https://example.org/${i},bulk-${i}`).join("\n");
		const first = await submit(t, "import", { csv: `target,code\n${rows}\nnot-a-url,bad-row\n` });
		expect(first.toast).toEqual({ type: "success", message: "13 rows queued. They'll be processed over the next few minutes." });
		expect(blocksOf(first, "actions").some((a) => text(a).includes("import_work"))).toBe(true);
		for (let i = 0; i < 6; i++) await act(t, "import_work");
		const done = await load(t, "/import");
		expect(text(done)).toContain("12 of 13 rows done, 1 skipped");
		expect(text(done)).toContain("bad-row: TARGET_INVALID");
		expect(blocksOf(done, "stats")[0]!.items[0].value).toBe("100%");
		expect(blocksOf(done, "actions").some((a) => text(a).includes("import_work"))).toBe(false);
		expect(overruns(t)).toEqual([]);
	});

	it("hands webhook and audit screens to the kit", async () => {
		const t = await setup();
		expect(text(await load(t, "/webhooks"))).toContain("No webhooks yet");
		const added = await submit(t, "kit:webhook_add", { url: "https://hooks.example.net/in", events: "shortlink.*, nonsense" });
		expect(added.toast).toMatchObject({ type: "success" });
		expect((t.storage.webhooks!.all()[0]!.data as { events: string[] }).events).toEqual(["shortlink.*"]);
		await api(t, "links/create", { target: "https://example.org/a", code: "aud" });
		expect(text(await load(t, "/audit"))).toContain("shortlink.create");
	});

	it("lets editors see webhooks but only administrators change them", async () => {
		const t = await setup();
		const asEditor = (i: Record<string, unknown>) => callRoute(t, plugin, "admin", i, { user: EDITOR });
		expect(text(await asEditor({ type: "page_load", page: "/webhooks" }))).not.toContain("kit:webhook_add");
		const refused = await asEditor({ type: "form_submit", action_id: "kit:webhook_add", values: { url: "https://hooks.example.net/in", events: "*" } });
		expect(refused.toast).toMatchObject({ type: "error" });
		expect(t.storage.webhooks!.all()).toHaveLength(0);
	});
});
