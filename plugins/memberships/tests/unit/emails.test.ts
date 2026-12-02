import { ADMIN, callRoute } from "@cherwell/emdash-kit/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BUDGET, EDITOR, measured, orgWithOwner, page, plugin, runCron, setup, staff, text } from "./helpers";

afterEach(() => vi.useRealTimers());

const at = (iso: string) => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date(iso));
};

const asAdmin = (t: Awaited<ReturnType<typeof setup>>, i: Record<string, unknown>) => callRoute(t, plugin, "admin", i, { user: ADMIN });

describe("email templates", () => {
	it("lists the renewal reminder on the Emails screen, read-only for editors", async () => {
		const t = await setup();
		const view = text(await page(t, "/emails"));
		expect(view).toContain("Renewal reminder");
		expect(view).toContain("Only administrators can change emails.");
		const edit = text(await asAdmin(t, { type: "block_action", action_id: "kit:email_open", value: "renewal-reminder" }));
		expect(edit).toContain("{{daysLeft}}");
		expect(edit).toContain("kit:email_save:renewal-reminder");
		// An editor can't save one.
		const refused = await callRoute(t, plugin, "admin", { type: "form_submit", action_id: "kit:email_save:renewal-reminder", values: { subject: "x" } }, { user: EDITOR });
		expect(refused.toast).toMatchObject({ type: "error" });
	});

	it("sends the site's own reminder, with the scope and an overdue subject, loading the template once a run", async () => {
		at("2026-06-10T09:00:00Z");
		const t = await setup({ scopes: "cotswolds", graceDays: 60, senderName: "Team" });
		await asAdmin(t, {
			type: "form_submit",
			action_id: "kit:email_save:renewal-reminder",
			values: {
				subject: "{{#overdue}}Overdue by {{overdue}} days: {{/overdue}}{{member}} ({{plan}}{{#scope}}, {{scope}}{{/scope}})",
				text: "Dear {{name}}, {{member}} renews on {{renewsOn}}.{{^amount}} No amount recorded.{{/amount}} {{sender}}",
				html: "<p>Dear {{name}}</p>",
			},
		});
		for (const [name, email] of [
			["Alpha", "a@x.example"],
			["Bravo", "b@x.example"],
		]) await staff(t, "terms/record", { memberId: orgWithOwner(t, name, email), plan: "gold", scope: "cotswolds", startsOn: "2025-06-01", paid: true });
		t.sent.length = 0;
		const read: string[] = [];
		const get = t.ctx.kv.get.bind(t.ctx.kv);
		t.ctx.kv.get = (async (key: string) => (read.push(key), get(key))) as typeof t.ctx.kv.get;
		const { calls } = await measured(t, () => runCron(t, "hourly"));
		expect(calls).toBeLessThanOrEqual(BUDGET);
		expect(t.sent.map((m) => m.subject).sort()).toEqual(["Overdue by 9 days: Alpha (gold, cotswolds)", "Overdue by 9 days: Bravo (gold, cotswolds)"]);
		const alpha = t.sent.find((m) => m.to === "a@x.example")!;
		expect(alpha.text).toBe("Dear A, Alpha renews on 2026-06-01. No amount recorded. Team");
		expect(alpha.html).toContain("<p>Dear A</p>");
		// The template and the layout are two KV reads for the whole run, not two per reminder.
		expect(read.filter((k) => k.startsWith("email:")).sort()).toEqual(["email:layout", "email:tpl:renewal-reminder"]);
	});
});
