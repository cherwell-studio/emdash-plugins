import { describe, expect, it } from "vitest";

import { EDITOR, action, admin, awin, click, clickRef, drain, noOverrun, page, postback, setup, submit, text } from "./helpers";

describe("admin screens", () => {
	it("render every page and the widget, within the call budget", async () => {
		const t = await setup();
		await awin(t);
		const cid = clickRef((await click(t, { to: "https://sykescottages.co.uk/" })).url);
		await postback(t, `network=awin&token=pb-secret-0123456789&id=T1&click=${cid}&commission=10&status=approved`);
		await postback(t, "network=awin&token=pb-secret-0123456789&id=T2&commission=3&currency=EUR");
		for (const path of ["/report", "/programmes", "/links", "/conversions", "/networks", "/pages", "/opportunities", "/webhooks", "/audit", "/unknown", "widget:clicks"]) {
			t.calls.reset();
			const view = await page(t, path, EDITOR);
			expect(text(view)).not.toContain("Something went wrong");
			expect(t.calls.count).toBeLessThanOrEqual(28);
		}
		const report = text(await page(t, "/report"));
		expect(report).toContain("Sykes Cottages");
		expect(report).toContain("£10.00");
		expect(report).toContain("€3.00");
		expect(text(await page(t, "widget:clicks"))).toContain("Commission, 30 days");
		noOverrun(t);
	});

	it("shows an empty report, and a period of the editor's choosing", async () => {
		const t = await setup();
		expect(text(await page(t, "/report"))).toContain("No clicks yet");
		expect(text(await submit(t, "period", { days: "365" }))).toContain('"initial_value":"365"');
		expect(text(await submit(t, "period", { days: "-4" }))).toContain('"initial_value":"30"');
		expect(text(await submit(t, "period", { days: "7", by: "channel" }))).toContain('"initial_value":"channel"');
		const custom = text(await submit(t, "period", { days: "custom", from: "2026-01-01", to: "2026-01-31", by: "nope" }));
		expect(custom).toContain('"initial_value":"custom"');
		expect(custom).toContain('"initial_value":"2026-01-01"');
		expect(custom).toContain("1 Dec 2025 to 31 Dec 2025");
		expect(text(await submit(t, "period", {}))).toContain('"initial_value":"30"');
		expect(text(await action(t, "noop"))).toContain("Affiliate performance");
		expect(text(await submit(t, "unknown", {}))).toContain("Affiliate performance");
	});

	it("adds, edits and validates programmes", async () => {
		const t = await setup();
		expect(text(await page(t, "/programmes"))).toContain("No programmes yet");
		await submit(t, "account:booking", { aid: "123", other: "ignored" });
		expect(await t.kv.get("account:booking")).toEqual({ aid: "123" });
		const saved = await submit(t, "save_programme", { name: "Booking", network: "booking", hosts: "", params: "", autoLink: true, status: "active" });
		expect(saved.toast).toMatchObject({ type: "success", message: "Saved Booking" });
		const id = t.storage.programmes!.all()[0]!.id;
		const edit = text(await submit(t, "edit_programme", { id }));
		expect(edit).toContain("Edit Booking");
		const direct = await submit(t, "save_programme", { name: "Shop", network: "direct", hosts: "shop.example, www.shop.example", params: "click_param=sub\ntemplate=\n;junk\n=x", autoLink: false, status: "active", starts: "2026-01-01", ends: "", terms: "10%" });
		expect(direct.toast).toMatchObject({ type: "success" });
		expect(t.storage.programmes!.all()[1]!.data).toMatchObject({ hosts: ["shop.example"], params: { click_param: "sub", template: "" }, autoLink: false, starts: "2026-01-01", ends: null, terms: "10%" });
		const updated = await submit(t, `save_programme:${id}`, { name: "Booking.com", network: "booking", status: "paused" });
		expect(updated.toast).toMatchObject({ type: "success" });
		expect(text(await page(t, "/programmes"))).toContain("Paused");
		const bad = await submit(t, "save_programme", { name: "", network: "booking" });
		expect(bad.toast).toMatchObject({ type: "error", message: "Check the fields." });
		const missing = await submit(t, "save_programme", { name: "Awin", network: "awin", hosts: "x.example", status: "active" });
		expect(missing.toast!.message).toContain("account.publisher_id");
		const unknown = await submit(t, "account:nope", { x: "1" });
		expect(unknown.toast).toMatchObject({ type: "error", message: "Choose a network." });
	});

	it("creates, pages and retires managed links, with health shown", async () => {
		const t = await setup();
		await awin(t);
		const made = await submit(t, "add_link", { destination: "https://www.sykescottages.co.uk/x", name: "Barn", slug: "Barn-Link" });
		expect(made.toast).toMatchObject({ type: "success", message: "Created /go/barn-link" });
		const taken = await submit(t, "add_link", { destination: "https://www.sykescottages.co.uk/y", slug: "barn-link" });
		expect(taken.toast).toMatchObject({ type: "error", message: "That path is taken." });
		await t.ctx.storage.links.put("lnk_bad", { slug: "bad", programmeId: "prg_gone", name: null, destination: "https://sykescottages.co.uk/b", retiredAt: null, createdAt: "2020-01-01T00:00:00Z", health: { status: 404, at: new Date().toISOString() } });
		await t.ctx.storage.links.put("lnk_ok", { slug: "ok", programmeId: "prg_gone", name: null, destination: "https://sykescottages.co.uk/o", retiredAt: null, createdAt: "2020-01-02T00:00:00Z", health: { status: 200, at: new Date().toISOString() } });
		await t.ctx.storage.links.put("lnk_down", { slug: "down", programmeId: "prg_gone", name: null, destination: "https://sykescottages.co.uk/d", retiredAt: null, createdAt: "2020-01-03T00:00:00Z", health: { status: null, at: new Date().toISOString() } });
		const view = text(await page(t, "/links"));
		expect(view).toContain("Broken (404)");
		expect(view).toContain("Broken (—)");
		expect(view).toContain("OK");
		expect(view).toContain("Not checked");
		const retired = await submit(t, "retire_link", { slug: "barn-link" });
		expect(retired.toast).toMatchObject({ type: "success" });
		expect(text(retired)).toContain("/go/barn-link (Retired)");
		expect((await submit(t, "retire_link", { slug: "barn-link" })).toast).toMatchObject({ type: "error", message: "Not found." });
		for (let i = 0; i < 50; i++) await t.ctx.storage.links.put(`lnk_n${i}`, { slug: `n${i}`, programmeId: "p", name: null, destination: "https://sykescottages.co.uk/", retiredAt: "2020-01-01", createdAt: `2021-01-01T00:00:${String(i).padStart(2, "0")}Z`, health: null });
		const first = await page(t, "/links");
		const cursor = (first.blocks as Array<{ next_cursor?: string }>).find((b) => b.next_cursor)!.next_cursor;
		expect(text(await action(t, "links_page", { cursor }))).toContain("/go/bad");
		expect(text(await action(t, "links_page", cursor))).toContain("/go/bad");
	});

	it("imports a CSV in the background and lists runs and conversions", async () => {
		const t = await setup();
		await awin(t);
		expect(text(await page(t, "/conversions"))).toContain("No conversions yet");
		const csv = "Transaction Id,Click Ref,Commission Status,Sale Amount,Commission Amount,Sale Currency,Transaction Date\nA1,,1,100.00,5.00,GBP,2026-11-02\nA2,,2,80.00,-4.00,GBP,2026-11-03\n,,1,1,1,GBP,2026-11-03\n";
		const queued = await submit(t, "import", { network: "awin", csv, file: "nov.csv" });
		expect(queued.toast).toMatchObject({ type: "success", message: expect.stringContaining("3 rows queued") });
		expect(text(queued)).toContain("Import running: 3 rows left.");
		expect((await submit(t, "import", { network: "awin", csv })).toast).toMatchObject({ type: "error", message: expect.stringContaining("already running") });
		await drain(t);
		const view = text(await page(t, "/conversions"));
		expect(view).toContain("nov.csv");
		expect(view).toContain("2 added, 0 updated, 0 unchanged, 2 unmatched · no transaction id");
		expect((await submit(t, "import", { network: "awin", csv: "\n" })).toast).toMatchObject({ type: "error", message: "The CSV has no rows." });
		expect((await submit(t, "import", { network: "nope", csv })).toast).toMatchObject({ type: "error", message: "Choose a network." });
		for (let i = 0; i < 50; i++) await t.ctx.storage.conversions.put(`c${i}`, { network: "mystery", externalId: `X${i}`, programmeId: null, clickId: null, page: null, status: "pending", amount: 0, commission: 1, currency: "GBP", occurredAt: `2020-01-01T00:00:${String(i).padStart(2, "0")}Z`, importId: null, updatedAt: "" });
		const first = await page(t, "/conversions");
		expect(text(first)).toContain("mystery");
		const cursor = (first.blocks as Array<{ next_cursor?: string }>).find((b) => b.next_cursor)!.next_cursor;
		expect(text(await action(t, "conv_page", cursor))).toContain("X0");
		noOverrun(t);
	});

	it("saves network accounts and shows sync state and the postback address", async () => {
		const t = await setup();
		const view = text(await page(t, "/networks"));
		expect(view).toContain("https://example.com/_emdash/api/plugins/affiliates/postback");
		expect(view).toContain("Not synced yet");
		await t.kv.set("sync:last:awin", { at: "2026-11-01T00:00:00Z", rows: 4, error: null });
		await t.kv.set("sync:last:impact", { at: "2026-11-01T00:00:00Z", rows: 0, error: "api.impact.com answered 401" });
		const after = text(await page(t, "/networks"));
		expect(after).toContain("4 transactions read");
		expect(after).toContain("answered 401");
		const saved = await submit(t, "account:viator", { pid: " P1 ", mcid: "M1" });
		expect(saved.toast).toMatchObject({ type: "success", message: "Saved Viator" });
		expect(await t.kv.get("account:viator")).toEqual({ pid: "P1", mcid: "M1" });
	});

	it("filters Pages linking by host", async () => {
		const t = await setup();
		await t.kv.set("refs:places:p1", [{ programme: "Booking", url: "https://www.booking.com/a" }]);
		await t.kv.set("refs:places:p2", [{ programme: "Viator", url: "https://www.viator.com/a" }]);
		const view = text(await submit(t, "pages_filter", { host: "https://www.booking.com/" }));
		expect(view).toContain("places:p1");
		expect(view).not.toContain("places:p2");
		expect(text(await submit(t, "pages_filter", { host: "" }))).toContain("places:p2");
	});

	it("lets administrators manage webhooks; editors may look", async () => {
		const t = await setup();
		const added = await submit(t, "kit:webhook_add", { url: "https://hooks.example/x", events: "affiliates.*" });
		expect(added.toast).toMatchObject({ type: "success" });
		expect(text(await page(t, "/webhooks", EDITOR))).toContain("hooks.example");
		const removed = await action(t, "kit:webhook_remove", t.storage.webhooks!.all()[0]!.id, EDITOR);
		expect(removed.toast).toMatchObject({ type: "error", message: "Only administrators can do that." });
		expect(t.storage.webhooks!.all()).toHaveLength(1);
		expect(text(await action(t, "kit:audit_page", undefined, EDITOR))).toContain("Audit");
	});

	it("turns an unexpected failure into a message, never a stack", async () => {
		const t = await setup();
		await awin(t);
		t.ctx.kv.set = async () => {
			throw new Error("kv down");
		};
		const view = await submit(t, "account:awin", { publisher_id: "1" });
		expect(view.toast).toMatchObject({ type: "error", message: "Something went wrong. Try again." });
		expect(t.logs.some((l) => l.level === "error")).toBe(true);
		t.ctx.storage.links.query = async () => {
			throw new Error("down");
		};
		const links = await submit(t, "add_link", { destination: "https://sykescottages.co.uk/" });
		expect(links.toast).toMatchObject({ type: "error" });
		expect(text(links)).toContain("Affiliate performance");
		const crash = await admin(t, null);
		expect(crash).toEqual({ ok: false, error: "INTERNAL" });
	});
});
