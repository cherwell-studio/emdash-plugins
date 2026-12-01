import { describe, expect, it } from "vitest";

import { newsletter } from "../../src/astro";

type Seen = { id: string; method: string; path: string; url: URL; headers: Headers; body: any };

/** A fake Astro context whose EmDash answers plugin routes with `answer`. */
function page(opts: { method?: string; url?: string; form?: Record<string, string | string[]>; headers?: Record<string, string>; answer?: (s: Seen) => unknown; emdash?: boolean; badForm?: boolean } = {}) {
	const seen: Seen[] = [];
	const url = new URL(opts.url ?? "https://example.com/newsletter/subscribe");
	let body: FormData | undefined;
	if (opts.form) {
		body = new FormData();
		for (const [k, v] of Object.entries(opts.form)) for (const x of Array.isArray(v) ? v : [v]) body.append(k, x);
	}
	const request = opts.badForm ? new Request(url, { method: "POST", body: "{}", headers: { "content-type": "application/json", ...opts.headers } }) : new Request(url, { method: opts.method ?? (body ? "POST" : "GET"), body, headers: opts.headers });
	const handlePublicPluginApiRoute = async (id: string, method: string, path: string, req: Request) => {
		const s: Seen = { id, method, path, url: new URL(req.url), headers: req.headers, body: method === "POST" ? await req.json() : undefined };
		seen.push(s);
		return { data: opts.answer ? opts.answer(s) : { ok: true } };
	};
	const ctx = { request, url, locals: opts.emdash === false ? {} : { emdash: { handlePublicPluginApiRoute } } };
	return { ctx, seen };
}

describe("subscribeFromForm", () => {
	it("posts the form with its origin and forwarded headers, and redirects to the Thanks page setting", async () => {
		const { ctx, seen } = page({ form: { email: "ana@example.org", name: "Ana", topics: ["walks", "events"], "cf-turnstile-response": "tok" }, headers: { referer: "https://example.com/whats-on", "cf-connecting-ip": "203.0.113.9", cookie: "secret=1" }, answer: () => ({ ok: true, thanks: "/thank-you" }) });
		const res = await newsletter(ctx).subscribeFromForm();
		expect(res.status).toBe(303);
		expect(res.headers.get("location")).toBe("/thank-you");
		expect(seen[0]).toMatchObject({ id: "newsletter", method: "POST", path: "/subscribe", body: { email: "ana@example.org", name: "Ana", topics: ["walks", "events"], source: "https://example.com/whats-on", origin: "https://example.com", turnstileToken: "tok" } });
		expect(seen[0]!.url.pathname).toBe("/_emdash/api/plugins/newsletter/subscribe");
		expect(seen[0]!.headers.get("cf-connecting-ip")).toBe("203.0.113.9");
		expect(seen[0]!.headers.get("cookie")).toBeNull();
	});

	it("prefers the form's next field, then the thanks option, then the setting, then the default", async () => {
		const answer = () => ({ ok: true, thanks: "/from-setting" });
		const loc = async (form: Record<string, string>, thanks?: string, a: () => unknown = answer) => (await newsletter(page({ form, answer: a }).ctx, { thanks }).subscribeFromForm()).headers.get("location");
		expect(await loc({ email: "a@example.org", next: "/from-form" }, "/from-option")).toBe("/from-form");
		expect(await loc({ email: "a@example.org" }, "/from-option")).toBe("/from-option");
		expect(await loc({ email: "a@example.org" })).toBe("/from-setting");
		expect(await loc({ email: "a@example.org" }, undefined, () => ({ ok: true }))).toBe("/newsletter/thanks");
	});

	it("only redirects within the site", async () => {
		for (const next of ["https://evil.example/", "//evil.example/", "/\\evil.example"]) {
			const res = await newsletter(page({ form: { email: "a@example.org", next } }).ctx).subscribeFromForm();
			expect(res.headers.get("location")).toBe("/");
		}
	});

	it("tells the page when the signup was refused", async () => {
		const { ctx } = page({ form: { email: "nope" }, answer: () => ({ ok: false, error: "INVALID_INPUT", thanks: "/thanks?from=form" }) });
		expect((await newsletter(ctx).subscribeFromForm()).headers.get("location")).toBe("/thanks?from=form&error=INVALID_INPUT");
		const off = page({ form: { email: "a@example.org" }, emdash: false });
		expect((await newsletter(off.ctx).subscribeFromForm()).headers.get("location")).toBe("/newsletter/thanks?error=UNAVAILABLE");
	});

	it("copes with a body that isn't a form, and a host that answers nothing", async () => {
		const { ctx, seen } = page({ badForm: true, answer: () => undefined });
		const res = await newsletter(ctx).subscribeFromForm();
		expect(res.headers.get("location")).toBe("/newsletter/thanks?error=UNAVAILABLE");
		expect(seen[0]!.body.email).toBe("");
	});

	it("uses another plugin id when installed under one", async () => {
		const { ctx, seen } = page({ form: { email: "a@example.org" } });
		await newsletter(ctx, { pluginId: "news" }).subscribeFromForm();
		expect(seen[0]).toMatchObject({ id: "news", path: "/subscribe" });
		expect(seen[0]!.url.pathname).toBe("/_emdash/api/plugins/news/subscribe");
	});
});

describe("the other helpers", () => {
	it("subscribe() posts JSON with the page's origin", async () => {
		const { ctx, seen } = page({ answer: () => ({ ok: true, thanks: "/t" }) });
		expect(await newsletter(ctx).subscribe({ email: "a@example.org", topics: ["walks"] })).toEqual({ ok: true, thanks: "/t" });
		expect(seen[0]!.body).toEqual({ email: "a@example.org", topics: ["walks"], origin: "https://example.com" });
	});

	it("confirmFromForm reads s and t from the form, or the query", async () => {
		const a = page({ form: { s: "sub_1", t: "tok" }, answer: () => ({ ok: true, manage: "https://example.com/m" }) });
		expect(await newsletter(a.ctx).confirmFromForm()).toEqual({ ok: true, manage: "https://example.com/m" });
		expect(a.seen[0]).toMatchObject({ path: "/confirm", body: { s: "sub_1", t: "tok" } });
		const b = page({ url: "https://example.com/newsletter/confirm?s=sub_2&t=tok2", form: { other: "x" } });
		await newsletter(b.ctx).confirmFromForm();
		expect(b.seen[0]!.body).toEqual({ s: "sub_2", t: "tok2" });
	});

	it("preferences() reads with a GET carrying s and k", async () => {
		const { ctx, seen } = page({ url: "https://example.com/newsletter/manage?s=sub_1&k=sig", answer: () => ({ ok: true, topics: [] }) });
		expect(await newsletter(ctx).preferences()).toEqual({ ok: true, topics: [] });
		expect(seen[0]).toMatchObject({ method: "GET", path: "/preferences" });
		expect(seen[0]!.url.search).toBe("?s=sub_1&k=sig");
	});

	it("updateFromForm sends only what the form has", async () => {
		const a = page({ url: "https://example.com/newsletter/manage?s=sub_1&k=sig", form: { topicsShown: "1", frequency: "digest", pauseDays: "14", unsubscribe: "on" } });
		await newsletter(a.ctx).updateFromForm();
		expect(a.seen[0]!.body).toEqual({ s: "sub_1", k: "sig", topics: [], frequency: "digest", pauseDays: 14, unsubscribe: true });
		const b = page({ form: { s: "sub_2", k: "k2", topics: ["walks"], pauseDays: "" } });
		await newsletter(b.ctx).updateFromForm();
		expect(b.seen[0]!.body).toEqual({ s: "sub_2", k: "k2", topics: ["walks"] });
	});

	it("config() reads the form settings; nothing works without EmDash", async () => {
		const { ctx, seen } = page({ answer: () => ({ ok: true, topics: ["walks"], consentWording: "Yes", turnstile: false }) });
		expect(await newsletter(ctx).config()).toMatchObject({ ok: true, topics: ["walks"] });
		expect(seen[0]).toMatchObject({ method: "GET", path: "/config" });
		expect(await newsletter(page({ emdash: false }).ctx).config()).toEqual({ ok: false, error: "UNAVAILABLE" });
	});

	it("accepts a host that returns the result itself rather than { data }", async () => {
		const ctx = { request: new Request("https://example.com/x"), url: new URL("https://example.com/x"), locals: { emdash: { handlePublicPluginApiRoute: async () => ({ ok: true, topics: [] }) } } };
		expect(await newsletter(ctx).config()).toEqual({ ok: true, topics: [] });
	});
});

describe("the preference centre with nothing given", () => {
	it("asks with empty s and k when the link has none, and sends only what the form holds", async () => {
		const { ctx, seen } = page({ url: "https://example.com/newsletter/manage" });
		await newsletter(ctx).preferences();
		expect(Object.fromEntries(seen[0]!.url.searchParams)).toEqual({ s: "", k: "" });
		const posted = page({ url: "https://example.com/newsletter/manage?s=sub_1&k=key", form: { frequency: "" } });
		await newsletter(posted.ctx).updateFromForm();
		expect(posted.seen[0]!.body).toEqual({ s: "sub_1", k: "key" });
	});
});
