import { describe, expect, it } from "vitest";

import {
	CONTENT_END,
	CONTENT_START,
	DEFAULT_LAYOUT,
	type EmailCatalogue,
	type EmailDef,
	defaultHtml,
	escapeHtml,
	examples,
	fill,
	lintTemplate,
	loadLayout,
	loadOverride,
	prepareEmail,
	renderEmail,
	saveLayout,
	saveOverride,
	sendEmail,
} from "../src/email";
import { kitContext } from "./helpers";

const SIGN_IN: EmailDef = {
	key: "sign-in",
	label: "Sign-in link",
	description: "Sent when a member asks to sign in.",
	vars: {
		name: { description: "Their name", example: "Sam" },
		link: { description: "The sign-in link", example: "https://example.com/in?t=1" },
		listings: { description: "Their listings as a list", example: "<ul><li>The Swan</li></ul>", html: true },
	},
	subject: "Sign in to {{siteName}}",
	text: "Hello {{name}},\n\nUse this link to sign in:\n\n{{link}}",
	button: { label: "Sign in", url: "link" },
	footnote: "The link works once, for 15 minutes.",
};
const CATALOGUE: EmailCatalogue = [SIGN_IN];

describe("fill", () => {
	it("escapes variables in HTML, keeps them as they are in text, and flattens subjects", () => {
		const vars = { name: "<Sam & Jo>", note: "a\nb" };
		expect(fill("Hi {{ name }}", vars, "html")).toBe("Hi &lt;Sam &amp; Jo&gt;");
		expect(fill("Hi {{name}}", vars, "text")).toBe("Hi <Sam & Jo>");
		expect(fill("Re: {{note}}  ", vars, "subject")).toBe("Re: a b");
		expect(fill("{{missing}}|{{n}}", { n: null }, "text")).toBe("|");
		expect(fill("{{n}}", { n: 3 }, "text")).toBe("3");
	});

	it("writes {{{raw}}} only for variables allowed raw, and only in HTML", () => {
		const vars = { list: "<ul></ul>", name: "<b>" };
		expect(fill("{{{list}}}{{{name}}}", vars, "html", new Set(["list"]))).toBe("<ul></ul>&lt;b&gt;");
		expect(fill("{{{list}}}", vars, "text", new Set(["list"]))).toBe("<ul></ul>");
	});

	it("shows {{#section}} when the variable has a value and {{^section}} when it doesn't, nested too", () => {
		const t = "{{#phone}}Call {{phone}}.{{#ext}} Ext {{ext}}.{{/ext}}{{/phone}}{{^phone}}No phone.{{/phone}}";
		expect(fill(t, { phone: "0160", ext: "2" }, "text")).toBe("Call 0160. Ext 2.");
		expect(fill(t, { phone: "0160" }, "text")).toBe("Call 0160.");
		expect(fill(t, { phone: "  " }, "text")).toBe("No phone.");
	});
});

describe("renderEmail", () => {
	it("looks like EmDash's own emails by default: heading, paragraphs, button and footnote in its layout", () => {
		const mail = renderEmail(SIGN_IN, { name: "Sam", link: "https://example.com/in?t=1&x=2" }, { site: { name: "Hooky", url: "https://hooky.example" } });
		expect(mail.subject).toBe("Sign in to Hooky");
		expect(mail.text).toBe("Hello Sam,\n\nUse this link to sign in:\n\nhttps://example.com/in?t=1&x=2");
		expect(mail.html).toContain('<body style="font-family: -apple-system');
		expect(mail.html).toContain('<h1 style="font-size: 24px; margin-bottom: 20px;">Sign in to Hooky</h1>');
		expect(mail.html).toContain('<a href="https://example.com/in?t=1&amp;x=2" style="background-color: #0066cc;');
		expect(mail.html).toContain('<p style="color: #666; font-size: 14px;">The link works once, for 15 minutes.</p>');
		// The bare link paragraph is the button's: it isn't repeated as text.
		expect(mail.html).not.toContain("<p>https://");
		expect(mail.html.indexOf(CONTENT_START)).toBeLessThan(mail.html.indexOf("<h1"));
		expect(mail.html).toContain(CONTENT_END);
	});

	it("uses each part of an override and keeps the rest, in the site's layout", () => {
		const layout = "<main data-site='{{siteName}}'>{{{content}}}</main><footer>{{year}}</footer>";
		const mail = renderEmail(SIGN_IN, { name: "Sam", link: "L", listings: "<ul><li>A</li></ul>" }, {
			override: { html: "<p>Hi {{name}}</p>{{{listings}}}<a href='{{link}}'>Go</a>" },
			layout,
			site: { name: "Hooky", url: "u" },
			now: new Date("2027-03-01"),
		});
		expect(mail.subject).toBe("Sign in to Hooky");
		expect(mail.html).toBe(`<main data-site='Hooky'>${CONTENT_START}\n<p>Hi Sam</p><ul><li>A</li></ul><a href='L'>Go</a>\n${CONTENT_END}</main><footer>2027</footer>`);
		const textOnly = renderEmail(SIGN_IN, { name: "Sam" }, { override: { subject: "Your link, {{name}}", text: "Here: {{link}}" } });
		expect(textOnly).toMatchObject({ subject: "Your link, Sam", text: "Here: " });
		// The default HTML follows the changed text.
		expect(textOnly.html).toContain("<p>Here: </p>");
	});

	it("puts the button where the link has a line of its own, else after the text", () => {
		const signed: EmailDef = { ...SIGN_IN, text: "Hello {{name}},\n\n{{link}}\n\nThe Hooky team", footnote: undefined };
		const html = defaultHtml(signed);
		expect(html.indexOf("background-color: #0066cc")).toBeLessThan(html.indexOf("<p>The Hooky team</p>"));
		const inline = defaultHtml({ ...signed, text: "Sign in at {{link}} today.\n\nThe Hooky team" });
		expect(inline.indexOf("<p>The Hooky team</p>")).toBeLessThan(inline.indexOf("background-color: #0066cc"));
		expect(inline).toContain("<p>Sign in at {{link}} today.</p>");
	});

	it("builds the default body from text alone, without a button or footnote", () => {
		const plain: EmailDef = { key: "k", label: "K", description: "", vars: {}, subject: "S", text: "One\ntwo\n\nThree" };
		expect(defaultHtml(plain)).toBe('<h1 style="font-size: 24px; margin-bottom: 20px;">{{subject}}</h1>\n  <p>One<br>two</p>\n  <p>Three</p>');
		expect(renderEmail({ ...plain, html: "<p>{{subject}}</p>" }, {}).html).toContain("<p>S</p>");
		expect(renderEmail(plain, {}).html.startsWith(DEFAULT_LAYOUT.slice(0, 15))).toBe(true);
		expect(examples(SIGN_IN)).toEqual({ name: "Sam", link: "https://example.com/in?t=1", listings: "<ul><li>The Swan</li></ul>" });
	});
});

describe("lintTemplate", () => {
	it("names unknown variables, raw use of plain ones, unclosed sections and a layout without content", () => {
		expect(lintTemplate(SIGN_IN, "Hi {{name}} {{{listings}}} {{#name}}x{{/name}} {{siteName}}", "html")).toEqual([]);
		expect(lintTemplate(SIGN_IN, "{{nme}} {{{name}}} {{#link}}open", "html")).toEqual(["Unknown variable {{nme}}", "{{{name}}} isn't HTML: use {{name}}", "{{#link}} isn't closed with {{/link}}"]);
		expect(lintTemplate(SIGN_IN, "{{subject}}", "text")).toEqual(["Unknown variable {{subject}}"]);
		expect(lintTemplate(SIGN_IN, "<main></main>", "layout")).toEqual(["The layout needs {{{content}}} where each email's body goes"]);
		expect(lintTemplate(SIGN_IN, "<main>{{{content}}} {{subject}}</main>", "layout")).toEqual([]);
	});
});

describe("stored overrides and sending", () => {
	it("saves, reads and clears an override and the layout", async () => {
		const t = kitContext();
		await saveOverride(t.ctx, "sign-in", { subject: "  ", html: "<p>{{name}}</p>" }, "user_1");
		expect(await loadOverride(t.ctx, "sign-in")).toMatchObject({ html: "<p>{{name}}</p>", by: "user_1" });
		expect((await loadOverride(t.ctx, "sign-in"))?.subject).toBeUndefined();
		await saveOverride(t.ctx, "sign-in", {}, null);
		expect(await loadOverride(t.ctx, "sign-in")).toBeNull();
		await saveLayout(t.ctx, "<b>{{{content}}}</b>");
		expect(await loadLayout(t.ctx)).toBe("<b>{{{content}}}</b>");
		await saveLayout(t.ctx, " ");
		expect(await loadLayout(t.ctx)).toBeNull();
	});

	it("sends with the site's override and layout, and reports when it can't send", async () => {
		const t = kitContext({ site: { name: "Hooky", url: "https://hooky.example" } });
		await saveOverride(t.ctx, "sign-in", { subject: "Hi {{name}}" }, null);
		await saveLayout(t.ctx, "<div>{{{content}}}</div>");
		expect(await sendEmail(t.ctx, CATALOGUE, "sign-in", "sam@example.com", { name: "Sam", link: "L" }, { replyTo: "team@hooky.example", cc: ["jo@example.com"] })).toBe(true);
		expect(t.sent[0]).toMatchObject({ to: "sam@example.com", subject: "Hi Sam", replyTo: "team@hooky.example", cc: ["jo@example.com"] });
		expect(t.sent[0]!.html!.startsWith("<div>")).toBe(true);
		expect(await sendEmail(t.ctx, CATALOGUE, "sign-in", "sam@example.com", { name: "Sam" })).toBe(true);
		expect(t.sent[1]).not.toHaveProperty("replyTo");
		expect(await sendEmail(t.ctx, CATALOGUE, "nope", "sam@example.com", {})).toBe(false);
		expect(await sendEmail(t.ctx, CATALOGUE, "sign-in", "", {})).toBe(false);
		const silent = kitContext({ email: false });
		expect(await sendEmail(silent.ctx, CATALOGUE, "sign-in", "sam@example.com", {})).toBe(false);
	});

	it("prepares a template once for a batch, with a legacy override under the screen's", async () => {
		const t = kitContext({ site: { name: "Hooky", url: "u" } });
		expect(await prepareEmail(t.ctx, CATALOGUE, "nope")).toBeNull();
		let render = await prepareEmail(t.ctx, CATALOGUE, "sign-in", { subject: "Old: {{name}}", text: "Old text" });
		expect(render!({ name: "Sam" })).toMatchObject({ subject: "Old: Sam", text: "Old text" });
		await saveOverride(t.ctx, "sign-in", { subject: "New: {{name}}" }, null);
		render = await prepareEmail(t.ctx, CATALOGUE, "sign-in", { subject: "Old: {{name}}", text: "Old text" });
		expect([render!({ name: "A" }).subject, render!({ name: "B" }).subject]).toEqual(["New: A", "New: B"]);
		expect(render!({ name: "A" }).text).toBe("Old text");
		await sendEmail(t.ctx, CATALOGUE, "sign-in", "sam@example.com", { name: "Sam" }, { legacy: { text: "Legacy {{name}}" } });
		expect(t.sent[0]).toMatchObject({ subject: "New: Sam", text: "Legacy Sam" });
	});

	it("escapes the characters HTML needs", () => {
		expect(escapeHtml(`<a href="x">'&'</a>`)).toBe("&lt;a href=&quot;x&quot;&gt;&#39;&amp;&#39;&lt;/a&gt;");
	});
});
