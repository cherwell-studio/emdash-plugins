import { describe, expect, it } from "vitest";

import { api, campaign, click, confirmed, load, mails, minute, pub, sendAll, setup, submit, text } from "./helpers";

describe("email templates", () => {
	it("lists the confirmation and campaign emails on the Emails screen", async () => {
		const t = await setup();
		const view = text(await load(t, "/emails"));
		expect(view).toContain("Confirm your subscription");
		expect(view).toContain("Campaign");
		expect(text(await click(t, "kit:email_open", "confirm"))).toContain("{{link}}");
	});

	it("sends the confirmation in EmDash's layout with a Confirm button, and the site's own template over the old settings", async () => {
		const t = await setup({ confirmSubject: "Old subject from {sender}" });
		await pub(t, "subscribe", { email: "a@example.org", name: "Sam" });
		let mail = mails(t, "a@example.org")[0]!;
		expect(mail.subject).toBe("Old subject from Example Tourism");
		expect(mail.html).toMatch(/<a href="https:\/\/example\.com\/newsletter\/confirm\?s=[^"]+" style="background-color: #0066cc;[^"]*">Confirm<\/a>/);
		expect(mail.text).toContain("Hello Sam,");

		await submit(t, "kit:email_save:confirm", { subject: "One click to join {{sender}}", text: "Hi{{#name}} {{name}}{{/name}}: {{link}}", html: "<p>Join: <a href='{{link}}'>here</a></p>" });
		await pub(t, "subscribe", { email: "b@example.org" }, "198.51.100.77");
		mail = mails(t, "b@example.org")[0]!;
		expect(mail.subject).toBe("One click to join Example Tourism");
		expect(mail.text).toMatch(/^Hi: https:\/\/example\.com\/newsletter\/confirm\?s=/);
		expect(mail.html).toContain("<p>Join: <a href='https://example.com/newsletter/confirm?s=");
	});

	it("frames each campaign with the site's template, in batches and retries alike", async () => {
		const t = await setup();
		await confirmed(t, "x@example.org");
		await submit(t, "kit:email_save:campaign", { subject: "[News] {{title}}", text: "{{body}}\n\nStop: {{manage}}", html: "<article>{{{bodyHtml}}}</article><a href='{{manage}}'>{{unsubscribeText}}</a>" });
		const id = await campaign(t, { subject: "Frosty walks", body: "**Three** walks" });
		await api(t, "campaigns/send", { id });
		await sendAll(t, 2);
		const mail = mails(t, "x@example.org").at(-1)!;
		expect(mail.subject).toBe("[News] Frosty walks");
		expect(mail.html).toContain("<article><p style=\"margin:0 0 16px\"><strong>Three</strong> walks</p></article>");
		expect(mail.text).toMatch(/^Three walks\n\nStop: https:\/\/example\.com\//);
	});

	it("loads the campaign template for a retry run on its own", async () => {
		const t = await setup();
		await confirmed(t, "x@example.org");
		const send = t.ctx.email.send;
		let fail = true;
		t.ctx.email.send = async (m: any) => {
			if (fail && m.to === "x@example.org") throw new Error("down");
			return send(m);
		};
		const id = await campaign(t, { subject: "Retry" });
		await api(t, "campaigns/send", { id });
		await minute(t);
		fail = false;
		// Nothing is left to send in a batch, so this run only retries: it loads the template itself.
		await minute(t);
		await minute(t);
		expect(mails(t, "x@example.org").filter((m) => m.subject === "Retry")).toHaveLength(1);
	});
});
