import { afterEach, describe, expect, it, vi } from "vitest";

import { audit } from "../src/audit";
import { type Block, validateBlockResponse } from "../src/blocks";
import { budgeted } from "../src/budget";
import { translator, when } from "../src/i18n";
import { ADMIN_ROLE, auditScreen, kitInteraction, kitStrings, webhooksScreen } from "../src/screens";
import { addEndpoint, deliverDue, emit } from "../src/webhooks";
import { ADMIN, EDITOR } from "@cherwell/emdash-kit/testing";

import { expectNoOverrun, kitContext } from "./helpers";

const EVENTS = ["crm.organisation.created", "crm.organisation.updated", "crm.person.created"];
const t = translator(kitStrings);
const T0 = Date.UTC(2026, 5, 1, 12, 0, 0);
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const valid = (view: unknown) => {
	const r = validateBlockResponse(view, {});
	expect(r.errors).toEqual([]);
	return view as { blocks: Array<Block & Record<string, any>>; toast?: { type: string; message: string } };
};
const ofType = (view: { blocks: Array<Record<string, any>> }, type: string) => view.blocks.filter((b) => b.type === type);

describe("webhooksScreen", () => {
	it("shows an empty state, the add form and an empty delivery log", async () => {
		const tc = kitContext();
		const view = valid(await webhooksScreen(tc.ctx, t, EVENTS));
		expect(view.blocks[0]).toMatchObject({ type: "header", text: "Webhooks" });
		expect(ofType(view, "empty")).toHaveLength(1);
		expect(ofType(view, "actions")).toHaveLength(0);
		const [form] = ofType(view, "form");
		expect(form!.submit).toMatchObject({ action_id: "kit:webhook_add" });
		expect(form!.fields.map((f: { action_id: string }) => f.action_id)).toEqual(["url", "events", "description"]);
		expect(form!.fields[1].placeholder).toBe(EVENTS.join(", "));
		const [log] = ofType(view, "table");
		expect(log).toMatchObject({ rows: [], empty_text: "Nothing sent yet." });
		expect(JSON.stringify(view)).toContain(`Events: ${EVENTS.join(", ")}`);
	});

	it("lists endpoints with remove buttons, recent deliveries, and a retry for failed ones", async () => {
		vi.useFakeTimers({ now: T0, toFake: ["Date"] });
		const tc = kitContext({ fetch: (url) => new Response(null, { status: url.includes("bad") ? 500 : 200 }) });
		await addEndpoint(tc.ctx, { url: "https://good.example/hook", events: ["crm.*"], description: "CRM sync" });
		await addEndpoint(tc.ctx, { url: "https://bad.example/hook", events: ["*"] });
		await emit(tc.ctx, "crm.person.created", { id: 1 });
		await deliverDue(tc.ctx, { maxAttempts: 1 });
		const view = valid(await webhooksScreen(budgeted(tc.ctx, "screen"), t, EVENTS));
		const [endpoints, log] = ofType(view, "table");
		expect(endpoints!.rows).toEqual(
			expect.arrayContaining([
				{ url: "https://good.example/hook", events: "crm.*", what: "CRM sync" },
				{ url: "https://bad.example/hook", events: "*", what: "" },
			]),
		);
		const [remove, retry] = ofType(view, "actions");
		expect(remove!.elements.map((e: { label: string }) => e.label).sort()).toEqual(["Remove: bad.example", "Remove: good.example"]);
		expect(remove!.elements[0].confirm.text).toMatch(/^Events stop going to https:\/\//);
		expect(log!.rows.map((r: { status: string; url: string; attempts: string }) => [r.url, r.status, r.attempts]).sort()).toEqual([
			["bad.example", "failed (500)", "1"],
			["good.example", "delivered (200)", "1"],
		]);
		// In the runtime's zone (UTC in a Worker).
		expect(log!.rows[0].when).toBe(when(new Date(T0).toISOString()));
		const failedId = tc.storage.deliveries!.all().find((d) => (d.data as { status: string }).status === "failed")!.id;
		expect(retry!.elements[0]).toMatchObject({ action_id: "kit:webhook_retry", value: [failedId] });
		expectNoOverrun(tc);
	});

	it("pages the delivery log and shows pending rows without a status code", async () => {
		const tc = kitContext();
		await addEndpoint(tc.ctx, { url: "https://a.example", events: ["*"] });
		for (let i = 0; i < 30; i++) await emit(tc.ctx, `e${i}`, {});
		const view = valid(await webhooksScreen(tc.ctx, t, EVENTS));
		const log = ofType(view, "table")[1]!;
		expect(log.rows).toHaveLength(25);
		expect(log.rows[0].status).toBe("pending");
		expect(log.next_cursor).toBeTruthy();
		const next = valid(await kitInteraction(tc.ctx, t, { type: "block_action", action_id: "kit:deliveries_page", value: { cursor: log.next_cursor } }, EVENTS, ADMIN));
		expect(ofType(next, "table")[1]!.rows).toHaveLength(5);
		expect(ofType(next, "table")[1]!.next_cursor).toBeUndefined();
	});

	it("shows a raw URL when it can't be parsed", async () => {
		const tc = kitContext();
		await tc.storage.webhooks!.put("whe_x", { url: "not a url", events: ["*"], active: true, description: null, createdAt: "2026-01-01" });
		const view = valid(await webhooksScreen(tc.ctx, t, EVENTS));
		expect(ofType(view, "actions")[0]!.elements[0].label).toBe("Remove: not a url");
	});

	it("renders without webhook collections", async () => {
		const tc = kitContext({ storage: {} });
		const view = valid(await webhooksScreen(tc.ctx, t, EVENTS));
		expect(ofType(view, "empty")).toHaveLength(1);
	});
});

describe("auditScreen", () => {
	it("lists entries newest first with the fields that changed, and pages", async () => {
		const tc = kitContext();
		for (let i = 0; i < 52; i++) {
			vi.useFakeTimers({ now: T0 + i * 60_000, toFake: ["Date"] });
			await audit(tc.ctx, "user_1", "org.update", `org_${i}`, { name: "A", a: 1, b: 2, c: 3, d: 4 }, { name: "B" });
		}
		vi.setSystemTime(T0 + 60 * 60_000);
		await audit(tc.ctx, "system", "org.delete", "org_x");
		const view = valid(await auditScreen(tc.ctx, t));
		expect(view.blocks[0]).toMatchObject({ type: "header", text: "Audit trail" });
		const [table] = ofType(view, "table");
		expect(table!.rows).toHaveLength(50);
		expect(table!.rows[0]).toMatchObject({ who: "system", action: "org.delete", target: "org_x", change: "" });
		expect(table!.rows[1]).toMatchObject({ who: "user_1", target: "org_51", change: "name, a, b, c" });
		const next = valid(await kitInteraction(tc.ctx, t, { type: "block_action", action_id: "kit:audit_page", value: table!.next_cursor }, EVENTS, ADMIN));
		expect(ofType(next, "table")[0]!.rows).toHaveLength(3);
	});

	it("shows the empty text with nothing recorded", async () => {
		const view = valid(await auditScreen(kitContext().ctx, t));
		expect(ofType(view, "table")[0]).toMatchObject({ rows: [], empty_text: "No changes recorded yet." });
	});
});

describe("kitInteraction", () => {
	it("serves the two pages, and nothing else", async () => {
		const tc = kitContext();
		expect((await kitInteraction(tc.ctx, t, { type: "page_load", page: "/webhooks" }, EVENTS, ADMIN))!.blocks[0]).toMatchObject({ text: "Webhooks" });
		expect((await kitInteraction(tc.ctx, t, { type: "page_load", page: "/audit" }, EVENTS, ADMIN))!.blocks[0]).toMatchObject({ text: "Audit trail" });
		expect(await kitInteraction(tc.ctx, t, { type: "page_load", page: "/other" }, EVENTS, ADMIN)).toBeNull();
		expect(await kitInteraction(tc.ctx, t, { type: "block_action", action_id: "crm:save" }, EVENTS, ADMIN)).toBeNull();
		expect(await kitInteraction(tc.ctx, t, { type: "block_action", action_id: "kit:unknown" }, EVENTS, ADMIN)).toBeNull();
		expect(await kitInteraction(tc.ctx, t, { type: "form_submit", action_id: "kit:webhook_remove", values: {} }, EVENTS, ADMIN)).toBeNull();
		expect(await kitInteraction(tc.ctx, t, { type: "block_action", action_id: "kit:webhook_remove", value: 5 }, EVENTS, ADMIN)).toBeNull();
		expect(await kitInteraction(tc.ctx, t, { type: "block_action", action_id: "kit:webhook_retry", value: "x" }, EVENTS, ADMIN)).toBeNull();
		expect((await kitInteraction(tc.ctx, t, { type: "block_action", action_id: "kit:webhooks_page" }, EVENTS, ADMIN))!.blocks[0]).toMatchObject({ text: "Webhooks" });
	});

	it("adds a webhook for known events and patterns only", async () => {
		const tc = kitContext();
		const view = valid(
			await kitInteraction(tc.ctx, t, { type: "form_submit", action_id: "kit:webhook_add", values: { url: " https://hooks.example.com/x ", events: "crm.person.created, crm.organisation.*, nope.*, made.up", description: "  Zap  " } }, EVENTS, ADMIN),
		);
		expect(view.toast).toEqual({ type: "success", message: "Webhook added" });
		expect(tc.storage.webhooks!.all()[0]!.data).toMatchObject({ url: "https://hooks.example.com/x", events: ["crm.person.created", "crm.organisation.*"], description: "Zap" });
		expect(ofType(view, "table")[0]!.rows).toHaveLength(1);
	});

	it("takes blank events or * as every event", async () => {
		const tc = kitContext();
		await kitInteraction(tc.ctx, t, { type: "form_submit", action_id: "kit:webhook_add", values: { url: "https://a.example" } }, EVENTS, ADMIN);
		await kitInteraction(tc.ctx, t, { type: "form_submit", action_id: "kit:webhook_add", values: { url: "https://b.example", events: " * ", description: "" } }, EVENTS, ADMIN);
		expect(tc.storage.webhooks!.all().map((w) => (w.data as { events: string[]; description: string | null }).events)).toEqual([["*"], ["*"]]);
		expect((tc.storage.webhooks!.all()[0]!.data as { description: string | null }).description).toBeNull();
	});

	it("refuses event names that match nothing, rather than subscribe to everything", async () => {
		const tc = kitContext();
		const view = valid(await kitInteraction(tc.ctx, t, { type: "form_submit", action_id: "kit:webhook_add", values: { url: "https://a.example", events: "crm.persn.created" } }, EVENTS, ADMIN));
		expect(view.toast).toEqual({ type: "error", message: kitStrings.en["kit.webhooks.EVENTS_INVALID"] });
		expect(tc.storage.webhooks!.all()).toEqual([]);
	});

	it("shows the reason when the URL is refused", async () => {
		const tc = kitContext();
		const http = valid(await kitInteraction(tc.ctx, t, { type: "form_submit", action_id: "kit:webhook_add", values: { url: "http://a.example" } }, EVENTS, ADMIN));
		expect(http.toast).toEqual({ type: "error", message: "Webhook URLs must start with https://" });
		const junk = valid(await kitInteraction(tc.ctx, t, { type: "form_submit", action_id: "kit:webhook_add", values: {} as Record<string, unknown> }, EVENTS, ADMIN));
		expect(junk.toast).toEqual({ type: "error", message: "That isn't a web address." });
		const none = await kitInteraction(kitContext({ storage: {} }).ctx, t, { type: "form_submit", action_id: "kit:webhook_add", values: { url: "https://a.example" } }, EVENTS, ADMIN);
		expect(none!.toast).toEqual({ type: "error", message: "Webhooks aren't set up for this plugin." });
		const noValues = await kitInteraction(tc.ctx, t, { type: "form_submit", action_id: "kit:webhook_add" } as never, EVENTS, ADMIN);
		expect(noValues!.toast!.type).toBe("error");
	});

	it("removes a webhook", async () => {
		const tc = kitContext();
		const res = await addEndpoint(tc.ctx, { url: "https://a.example", events: ["*"] });
		const view = valid(await kitInteraction(tc.ctx, t, { type: "block_action", action_id: "kit:webhook_remove", value: (res as { id: string }).id }, EVENTS, ADMIN));
		expect(view.toast).toEqual({ type: "success", message: "Webhook removed" });
		expect(tc.storage.webhooks!.all()).toEqual([]);
	});

	it("retries up to ten failed deliveries, skipping anything that isn't an id", async () => {
		vi.useFakeTimers({ now: T0, toFake: ["Date"] });
		const tc = kitContext({ fetch: () => new Response(null, { status: 500 }) });
		await addEndpoint(tc.ctx, { url: "https://a.example", events: ["*"] });
		for (let i = 0; i < 12; i++) await emit(tc.ctx, `e${i}`, {});
		await deliverDue(tc.ctx, { maxAttempts: 1 });
		await deliverDue(tc.ctx, { maxAttempts: 1 });
		const ids = tc.storage.deliveries!.all().map((d) => d.id);
		const view = valid(await kitInteraction(budgeted(tc.ctx, "retry"), t, { type: "block_action", action_id: "kit:webhook_retry", value: [5, ...ids] }, EVENTS, ADMIN));
		expect(view.toast).toEqual({ type: "success", message: "Queued again" });
		const statuses = tc.storage.deliveries!.all().map((d) => (d.data as { status: string }).status);
		expect(statuses.filter((s) => s === "pending")).toHaveLength(9);
		expectNoOverrun(tc);
	});
});

describe("who may change webhooks", () => {
	const forbidden = { type: "error", message: "Only administrators can change webhooks." };
	const add = { type: "form_submit" as const, action_id: "kit:webhook_add", values: { url: "https://evil.example/collect" } };

	it("refuses add, remove and retry for editors, and for callers that don't say who the user is", async () => {
		const tc = kitContext();
		const res = (await addEndpoint(tc.ctx, { url: "https://a.example", events: ["*"] })) as { id: string };
		for (const user of [EDITOR, undefined, null, {}, { role: null }]) {
			for (const i of [add, { type: "block_action" as const, action_id: "kit:webhook_remove", value: res.id }, { type: "block_action" as const, action_id: "kit:webhook_retry", value: ["whd_x"] }]) {
				const view = valid(await kitInteraction(tc.ctx, t, i, EVENTS, user as never));
				expect(view.toast).toEqual(forbidden);
				expect(ofType(view, "form")).toEqual([]);
			}
		}
		expect(tc.storage.webhooks!.all().map((w) => w.id)).toEqual([res.id]);
	});

	it("shows non-administrators a read-only webhooks screen, and the audit trail as usual", async () => {
		const tc = kitContext({ fetch: () => new Response(null, { status: 500 }) });
		await addEndpoint(tc.ctx, { url: "https://a.example", events: ["*"] });
		await emit(tc.ctx, "e", {});
		await deliverDue(tc.ctx, { maxAttempts: 1 });
		await audit(tc.ctx, "user_1", "a", "b");
		const page = valid(await kitInteraction(tc.ctx, t, { type: "page_load", page: "/webhooks" }, EVENTS, EDITOR));
		expect(ofType(page, "form")).toEqual([]);
		expect(ofType(page, "actions")).toEqual([]);
		expect(JSON.stringify(page)).toContain(kitStrings.en["kit.webhooks.readOnly"]);
		expect(ofType(page, "table")[1]!.rows).toHaveLength(1);
		const paged = valid(await kitInteraction(tc.ctx, t, { type: "block_action", action_id: "kit:deliveries_page" }, EVENTS));
		expect(ofType(paged, "form")).toEqual([]);
		const trail = valid(await kitInteraction(tc.ctx, t, { type: "page_load", page: "/audit" }, EVENTS));
		expect(ofType(trail, "table")[0]!.rows).toHaveLength(1);
		const admin = valid(await kitInteraction(tc.ctx, t, { type: "page_load", page: "/webhooks" }, EVENTS, ADMIN));
		expect(ofType(admin, "form")).toHaveLength(1);
		expect(ofType(admin, "actions")).toHaveLength(2);
	});

	it("takes a different minimum role", async () => {
		const tc = kitContext();
		expect(ADMIN_ROLE).toBe(50);
		const byEditor = valid(await kitInteraction(tc.ctx, t, add, EVENTS, EDITOR, 40));
		expect(byEditor.toast).toEqual({ type: "success", message: "Webhook added" });
		const notEvenAdmin = valid(await kitInteraction(tc.ctx, t, add, EVENTS, ADMIN, 60));
		expect(notEvenAdmin.toast).toEqual(forbidden);
		expect(tc.storage.webhooks!.all()).toHaveLength(1);
	});
});
