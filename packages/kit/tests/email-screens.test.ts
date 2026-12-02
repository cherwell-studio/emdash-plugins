import { describe, expect, it } from "vitest";

import { type Block, validateBlockResponse } from "../src/blocks";
import { DEFAULT_LAYOUT, type EmailCatalogue, loadLayout, loadOverride, saveOverride } from "../src/email";
import { emailEditScreen, emailInteraction, emailLayoutScreen, emailStrings, emailsScreen } from "../src/email-screens";
import { translator } from "../src/i18n";
import { ADMIN, EDITOR } from "@cherwell/emdash-kit/testing";

import { kitContext } from "./helpers";

const t = translator(emailStrings);
const CATALOGUE: EmailCatalogue = [
	{
		key: "receipt",
		label: "Enquiry receipt",
		description: "To a visitor after they write to a business.",
		vars: { name: { description: "Their name", example: "Sam" }, items: { description: "What they asked about", example: "<li>Rooms</li>", html: true } },
		subject: "Thanks, {{name}}",
		text: "We passed on your message, {{name}}.",
	},
];

type V = { blocks: Array<Block & Record<string, any>>; toast?: { type: string; message: string } };
const valid = (view: unknown) => {
	expect(validateBlockResponse(view, {}).errors).toEqual([]);
	return view as V;
};
const ofType = (view: V, type: string) => view.blocks.filter((b) => b.type === type);
const click = (action_id: string, value?: unknown) => ({ type: "block_action" as const, action_id, value });
const submit = (action_id: string, values: Record<string, unknown>) => ({ type: "form_submit" as const, action_id, values });

describe("emailsScreen", () => {
	it("lists each email with its state, an edit button each and the layout's", async () => {
		const tc = kitContext();
		let view = valid(await emailsScreen(tc.ctx, t, CATALOGUE, ADMIN));
		expect(ofType(view, "table")[0]!.rows).toEqual([{ email: "Enquiry receipt", when: "To a visitor after they write to a business.", state: "Default" }]);
		expect(JSON.stringify(view)).toContain('"action_id":"kit:email_open"');
		expect(JSON.stringify(view)).not.toContain("Only administrators");
		await saveOverride(tc.ctx, "receipt", { subject: "Hi" }, "u");
		view = valid(await emailsScreen(tc.ctx, t, CATALOGUE, EDITOR));
		expect(ofType(view, "table")[0]!.rows[0].state).toMatch(/^Customised /);
		expect(JSON.stringify(view)).toContain("Only administrators can change emails.");
	});
});

describe("emailEditScreen and emailLayoutScreen", () => {
	it("gives administrators the form, prefilled with the default, and a preview with example values", async () => {
		const tc = kitContext({ site: { name: "Hooky", url: "https://hooky.example" } });
		const view = valid(await emailEditScreen(tc.ctx, t, CATALOGUE[0]!, ADMIN));
		const [form] = ofType(view, "form");
		expect(form!.fields.map((f: { action_id: string; initial_value: string }) => [f.action_id, f.initial_value.slice(0, 12)])).toEqual([
			["subject", "Thanks, {{na"],
			["text", "We passed on"],
			["html", '<h1 style="f'],
		]);
		expect(form!.submit.action_id).toBe("kit:email_save:receipt");
		expect(ofType(view, "fields")[0]!.fields.map((f: { label: string }) => f.label)).toEqual(["{{name}}", "{{{items}}}"]);
		const [text, html] = ofType(view, "code");
		expect(text!.code).toBe("Thanks, Sam\n\nWe passed on your message, Sam.");
		expect(html!.code).toContain("<h1");
	});

	it("is read-only below the editing role", async () => {
		const tc = kitContext();
		const view = valid(await emailEditScreen(tc.ctx, t, CATALOGUE[0]!, EDITOR));
		expect(ofType(view, "form")).toHaveLength(0);
		const layout = valid(await emailLayoutScreen(tc.ctx, t, EDITOR));
		expect(ofType(layout, "form")).toHaveLength(0);
		expect(ofType(layout, "code")[0]!.code).toBe(DEFAULT_LAYOUT);
		expect(ofType(valid(await emailLayoutScreen(tc.ctx, t, ADMIN)), "form")).toHaveLength(1);
	});
});

describe("emailInteraction", () => {
	const run = (tc: ReturnType<typeof kitContext>, i: unknown, user: unknown = ADMIN) => emailInteraction(tc.ctx, t, i as never, CATALOGUE, user as never);

	it("opens the list, an email and the layout, and ignores what isn't its own", async () => {
		const tc = kitContext();
		expect(valid(await run(tc, { type: "page_load", page: "/emails" })).blocks[0]).toMatchObject({ text: "Emails" });
		expect(await run(tc, { type: "page_load", page: "/other" })).toBeNull();
		expect(await run(tc, click("crm:open"))).toBeNull();
		expect(valid(await run(tc, click("kit:email_open", "receipt"))).blocks[0]).toMatchObject({ text: "Enquiry receipt" });
		expect((await run(tc, click("kit:email_open", "nope")))!.toast).toEqual({ type: "error", message: "That email isn't one this plugin sends." });
		expect(valid(await run(tc, click("kit:email_layout_open"))).blocks[0]).toMatchObject({ text: "Layout" });
		expect(valid(await run(tc, click("kit:email_list"))).blocks[0]).toMatchObject({ text: "Emails" });
		expect(await run(tc, click("kit:email_unheard_of", "receipt"))).toBeNull();
	});

	it("saves only what differs from the default, refuses bad templates, and resets", async () => {
		const tc = kitContext();
		const html = (await emailEditScreen(tc.ctx, t, CATALOGUE[0]!, ADMIN)).blocks.find((b) => b.type === "form") as any;
		const defaults = Object.fromEntries(html.fields.map((f: { action_id: string; initial_value: string }) => [f.action_id, f.initial_value]));
		let res = await run(tc, submit("kit:email_save:receipt", { ...defaults, subject: "Got it, {{name}}" }));
		expect(res!.toast).toEqual({ type: "success", message: "Saved" });
		expect(await loadOverride(tc.ctx, "receipt")).toMatchObject({ subject: "Got it, {{name}}", by: ADMIN.id });
		expect((await loadOverride(tc.ctx, "receipt"))!.html).toBeUndefined();

		res = await run(tc, submit("kit:email_save:receipt", { ...defaults, html: "<p>{{nmae}} {{{name}}}</p>" }));
		expect(res!.toast).toEqual({ type: "error", message: "Not saved: Unknown variable {{nmae}}; {{{name}}} isn't HTML: use {{name}}" });
		expect((await run(tc, submit("kit:email_save:gone", defaults)))!.toast!.type).toBe("error");

		res = await run(tc, click("kit:email_reset", "receipt"));
		expect(res!.toast).toEqual({ type: "success", message: "Back to the default" });
		expect(await loadOverride(tc.ctx, "receipt")).toBeNull();
		expect((await run(tc, click("kit:email_reset", "gone")))!.toast!.type).toBe("error");
	});

	it("saves and resets the layout, refusing one without {{{content}}}", async () => {
		const tc = kitContext();
		expect((await run(tc, submit("kit:email_layout_save", { layout: "<main></main>" })))!.toast!.type).toBe("error");
		expect((await run(tc, submit("kit:email_layout_save", { layout: "<main>{{{content}}}</main>" })))!.toast!.type).toBe("success");
		expect(await loadLayout(tc.ctx)).toBe("<main>{{{content}}}</main>");
		await run(tc, submit("kit:email_layout_save", { layout: DEFAULT_LAYOUT }));
		expect(await loadLayout(tc.ctx)).toBeNull();
		await run(tc, submit("kit:email_layout_save", {}));
		expect(await loadLayout(tc.ctx)).toBeNull();
		await run(tc, submit("kit:email_layout_save", { layout: "<main>{{{content}}}</main>" }));
		expect((await run(tc, click("kit:email_layout_reset")))!.toast!.type).toBe("success");
		expect(await loadLayout(tc.ctx)).toBeNull();
	});

	it("sends a test to the administrator, and says why when it can't", async () => {
		const tc = kitContext();
		await saveOverride(tc.ctx, "receipt", { subject: "Hi {{name}}" }, null);
		expect((await run(tc, click("kit:email_test", "receipt")))!.toast).toEqual({ type: "success", message: `Sent a test to ${ADMIN.email}` });
		expect(tc.sent[0]).toMatchObject({ to: ADMIN.email, subject: "[Test] Hi Sam" });
		expect((await run(tc, click("kit:email_test", "receipt"), { ...ADMIN, email: null }))!.toast!.message).toBe("Your account has no email address to send a test to.");
		const silent = kitContext({ email: false });
		expect((await run(silent, click("kit:email_test", "receipt")))!.toast!.message).toBe("No email transport is installed, so nothing can be sent.");
	});

	it("copes with interactions missing their value, fields or user id", async () => {
		const tc = kitContext();
		expect((await run(tc, { type: "form_submit", action_id: "kit:email_open" }))!.toast!.type).toBe("error");
		expect((await run(tc, { type: "form_submit", action_id: "kit:email_test" }))!.toast!.type).toBe("error");
		// A form without values clears every part, which is the default: nothing is stored.
		expect((await run(tc, { type: "form_submit", action_id: "kit:email_save:receipt" }))!.toast!.type).toBe("success");
		expect(await loadOverride(tc.ctx, "receipt")).toBeNull();
		await run(tc, submit("kit:email_save:receipt", { subject: "Hi" }), { ...ADMIN, id: undefined });
		expect(await loadOverride(tc.ctx, "receipt")).toMatchObject({ subject: "Hi", by: null });
		await run(tc, click("kit:email_reset", "receipt"), { ...ADMIN, id: undefined });
		expect(await loadOverride(tc.ctx, "receipt")).toBeNull();
	});

	it("refuses changes below the editing role", async () => {
		const tc = kitContext();
		for (const i of [submit("kit:email_save:receipt", { subject: "x" }), click("kit:email_reset", "receipt"), click("kit:email_test", "receipt"), submit("kit:email_layout_save", { layout: "{{{content}}}" })]) {
			expect((await run(tc, i, EDITOR))!.toast).toEqual({ type: "error", message: "Only administrators can change emails." });
		}
		expect((await run(tc, click("kit:email_test", "receipt"), null))!.toast!.type).toBe("error");
		expect(tc.sent).toEqual([]);
	});
});
