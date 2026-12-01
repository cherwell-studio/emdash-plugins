import { afterEach, describe, expect, it } from "vitest";

import { createPluginRuntimeTestHost, type PluginRuntimeTestHost } from "@emdash-cms/plugin-test";

let host: PluginRuntimeTestHost | undefined;

afterEach(async () => {
	if (host) {
		// The call budget: no route, hook or cron run may need more host calls than a sandbox allows.
		const over = (await host.inspect.kv.list()).filter((e) => e.id.startsWith("kit:over:"));
		await host.dispose();
		host = undefined;
		expect(over.map((o) => o.id)).toEqual([]);
	}
});

const ADMIN = { id: "user_admin", email: "admin@example.com", name: "Admin", role: 50, createdAt: "2026-01-01" };
const EDITOR = { id: "user_editor", email: "editor@example.com", name: "Ed", role: 40, createdAt: "2026-01-01" };
const meta = (ip = "203.0.113.9") => ({ ip, userAgent: "Mozilla/5.0", referer: null, geo: null });

async function setup(extra: Record<string, unknown> = {}) {
	host = await createPluginRuntimeTestHost({ site: { name: "Example", url: "https://example.com" } });
	const values: Record<string, unknown> = { senderName: "Example Tourism", postalAddress: "1 High St, Exampletown EX1 1AA", topics: "events,walks", bounceSecret: "bounce-secret-123", webhookSecret: "whsec_test", ...extra };
	for (const [k, v] of Object.entries(values)) await host.fixtures.plugin.setting(k, v);
	await host.actions.plugin.activate();
	return host;
}

const pub = (h: PluginRuntimeTestHost, route: string, body: unknown, ip?: string) => h.transport.invokeRoute(route, body, { method: "POST", meta: meta(ip) }) as Promise<Record<string, any>>;
const api = (h: PluginRuntimeTestHost, route: string, body: unknown = {}, user = ADMIN) => h.transport.invokeRoute(route, body, { method: "POST", user }) as Promise<Record<string, any>>;
const minute = (h: PluginRuntimeTestHost) => h.transport.invokeHook("cron", { name: "minute", scheduledAt: new Date().toISOString() });
const mails = async (h: PluginRuntimeTestHost, to?: string) => (await h.inspect.email()).map((m) => (m.message ?? m) as Record<string, any>).filter((m) => !to || m.to === to);

/** Sign up and confirm through the link in the email, as a person would. */
async function confirmed(h: PluginRuntimeTestHost, email: string, topics?: string[]) {
	await pub(h, "subscribe", { email, topics, source: "/whats-on" }, `198.51.100.${Math.floor(Math.random() * 200)}`);
	const [mail] = (await mails(h, email)).slice(-1);
	const m = String(mail?.text).match(/\?s=([^&\s]+)&t=([^\s]+)/);
	const res = await pub(h, "confirm", { s: decodeURIComponent(m![1]!), t: decodeURIComponent(m![2]!) });
	expect(res.ok).toBe(true);
	return res.manage as string;
}

describe("signing up", () => {
	it("answers the same for new and known addresses, and confirms by POST with the emailed token", async () => {
		const h = await setup();
		expect(await pub(h, "subscribe", { email: "Ana@Example.org", topics: ["walks", "nonsense"], source: "/walks" })).toMatchObject({ ok: true });
		const [mail] = await mails(h, "ana@example.org");
		expect(mail?.text).toContain("https://example.com/newsletter/confirm?s=");
		expect(mail?.text).toContain("1 High St");
		const subs = await h.inspect.storage.list<Record<string, any>>("subscribers");
		expect(subs).toHaveLength(1);
		expect(subs[0]!.data).toMatchObject({ status: "pending", topics: ["walks"], consent: { method: "double-opt-in", source: "/walks", network: "203.0.113.0" } });
		expect(JSON.stringify(subs[0]!.data)).not.toContain("203.0.113.9");

		const m = String(mail!.text).match(/\?s=([^&\s]+)&t=([^\s]+)/)!;
		expect(await pub(h, "confirm", { s: decodeURIComponent(m[1]!), t: "wrong" })).toEqual({ ok: false, error: "INVALID_TOKEN" });
		const ok = await pub(h, "confirm", { s: decodeURIComponent(m[1]!), t: decodeURIComponent(m[2]!) });
		expect(ok.manage).toMatch(/^https:\/\/example\.com\/newsletter\/manage\?s=sub_[0-9a-f]+&k=/);
		// The token is single-use.
		expect(await pub(h, "confirm", { s: decodeURIComponent(m[1]!), t: decodeURIComponent(m[2]!) })).toEqual({ ok: false, error: "INVALID_TOKEN" });
		expect(await pub(h, "subscribe", { email: "ana@example.org" })).toMatchObject({ ok: true });
		expect(await mails(h, "ana@example.org")).toHaveLength(1);
	});

	it("doesn't resend a confirmation within ten minutes, and ignores the honeypot", async () => {
		const h = await setup();
		await pub(h, "subscribe", { email: "bo@example.org" });
		await pub(h, "subscribe", { email: "bo@example.org" });
		expect(await mails(h, "bo@example.org")).toHaveLength(1);
		expect(await pub(h, "subscribe", { email: "bot@example.org", website: "http://spam.example" })).toMatchObject({ ok: true });
		expect(await mails(h, "bot@example.org")).toHaveLength(0);
	});

	it("uses the signup's own site address in links when it's an allowed origin", async () => {
		const h = await setup({ publicOrigins: "south.example" });
		await pub(h, "subscribe", { email: "cy@example.org", origin: "https://south.example/whats-on" });
		await pub(h, "subscribe", { email: "di@example.org", origin: "https://evil.example" });
		expect((await mails(h, "cy@example.org"))[0]?.text).toContain("https://south.example/newsletter/confirm?");
		expect((await mails(h, "di@example.org"))[0]?.text).toContain("https://example.com/newsletter/confirm?");
	});
});

describe("the preference centre", () => {
	it("reads and changes preferences only with a valid manage link, and unsubscribing suppresses", async () => {
		const h = await setup();
		const manage = new URL(await confirmed(h, "ed@example.org", ["events"]));
		const s = manage.searchParams.get("s")!;
		const k = manage.searchParams.get("k")!;
		const read = (await h.transport.invokeRoute("preferences", { s, k }, { method: "GET" })) as Record<string, any>;
		expect(read).toMatchObject({ email: "e…@example.org", topics: ["events"], available: ["events", "walks"] });
		expect(await h.transport.invokeRoute("preferences", { s, k: "forged" }, { method: "GET" })).toEqual({ ok: false, error: "INVALID_TOKEN" });
		await pub(h, "preferences", { s, k, topics: ["walks", "bogus"], frequency: "digest" });
		expect((await h.inspect.storage.get<Record<string, any>>("subscribers", s))).toMatchObject({ topics: ["walks"], frequency: "digest" });
		expect((await pub(h, "preferences", { s, k, unsubscribe: true }))).toMatchObject({ status: "unsubscribed" });
		expect((await h.inspect.storage.list("suppressions")).length).toBe(1);
	});
});

describe("campaigns", () => {
	it("won't send without the sender's name and postal address", async () => {
		const h = await setup({ senderName: "", postalAddress: "" });
		const data = await api(h, "campaigns/draft", { subject: "Hello", body: "Hi there" });
		expect(await api(h, "campaigns/send", { id: data.id })).toEqual({ ok: false, error: "SENDER_DETAILS_MISSING" });
	});

	it("sends in batches to matching subscribers, nobody twice, with text and HTML and a manage link", async () => {
		const h = await setup({ batchSize: 3 });
		for (const who of ["a", "b", "c", "d"]) await confirmed(h, `${who}@example.org`, ["walks"]);
		await confirmed(h, "events@example.org", ["events"]);
		await pub(h, "subscribe", { email: "pending@example.org" });
		const data = await api(h, "campaigns/draft", { subject: "Spring walks", body: "# New routes\n\nSee [the walks](https://example.com/walks) and **enjoy**.", topics: ["walks"] });
		expect(await api(h, "campaigns/send", { id: data.id }, EDITOR)).toMatchObject({ ok: false });
		expect(await api(h, "campaigns/send", { id: data.id })).toMatchObject({ ok: true });
		for (let i = 0; i < 4; i++) await minute(h);
		const sent = (await mails(h)).filter((m) => m.subject === "Spring walks");
		expect(sent.map((m) => m.to).sort()).toEqual(["a@example.org", "b@example.org", "c@example.org", "d@example.org"]);
		expect(sent[0]!.html).toContain('<a href="https://example.com/walks">the walks</a>');
		expect(sent[0]!.html).toContain("<strong>enjoy</strong>");
		expect(sent[0]!.text).toContain("/newsletter/manage?s=");
		const c = (await api(h, "campaigns/get", { id: data.id })).campaign;
		expect(c).toMatchObject({ status: "sent", sent: 4, failed: 0 });
	});

	it("schedules, pauses and cancels", async () => {
		const h = await setup();
		await confirmed(h, "f@example.org");
		const data = await api(h, "campaigns/draft", { subject: "Later", body: "Soon" });
		await api(h, "campaigns/send", { id: data.id, sendAt: new Date(Date.now() + 86_400_000).toISOString() });
		await minute(h);
		expect((await api(h, "campaigns/get", { id: data.id })).campaign.status).toBe("scheduled");
		await api(h, "campaigns/state", { id: data.id, to: "paused" });
		expect(await api(h, "campaigns/state", { id: data.id, to: "draft" })).toEqual({ ok: false, error: "WRONG_STATE" });
		await api(h, "campaigns/state", { id: data.id, to: "cancelled" });
		await minute(h);
		expect((await mails(h)).filter((m) => m.subject === "Later")).toHaveLength(0);
	});
});

describe("bounces, import and privacy", () => {
	it("needs the bounce secret, suppresses hard bounces at once and soft bounces after the limit", async () => {
		const h = await setup({ softBounceLimit: 2 });
		await confirmed(h, "hard@example.org");
		await confirmed(h, "soft@example.org");
		const bounce = (body: unknown, secret = "bounce-secret-123") => h.actions.routes.request("bounce", { method: "POST", headers: { "x-bounce-secret": secret }, body }).then(async (r) => ((await r.json()) as { data: Record<string, any> }).data);
		expect((await bounce({ email: "hard@example.org", type: "bounce" }, "nope")).error).toBe("FORBIDDEN");
		await bounce({ email: "hard@example.org", type: "bounce" });
		await bounce({ email: "soft@example.org", type: "soft_bounce" });
		expect((await api(h, "subscribers/stats"))).toMatchObject({ confirmed: 1, unsubscribed: 1 });
		await bounce({ email: "soft@example.org", type: "soft_bounce" });
		expect((await api(h, "subscribers/stats"))).toMatchObject({ confirmed: 0, unsubscribed: 2 });
		// A bounced address can't sign itself back up.
		await pub(h, "subscribe", { email: "hard@example.org" }, "192.0.2.50");
		expect((await mails(h, "hard@example.org")).length).toBe(1);
	});

	it("imports only rows with recorded consent, and erasure leaves just a hashed suppression", async () => {
		const h = await setup();
		await h.admin.submit("/subscribers", "import", { csv: "email,name,topics,consent_at,source\ng@example.org,G,walks;events,2026-03-01T10:00:00Z,old site\nh@example.org,H,,,\nnot-an-email,X,,2026-03-01,\n" }, { user: ADMIN } as never);
		const subs = await h.inspect.storage.list<Record<string, any>>("subscribers");
		expect(subs.map((s) => s.data.email)).toEqual(["g@example.org"]);
		expect(subs[0]!.data.consent).toMatchObject({ method: "imported", at: "2026-03-01T10:00:00Z", source: "old site" });
		expect((await api(h, "privacy/export", { email: "g@example.org" })).subscriber.email).toBe("g@example.org");
		expect(await api(h, "privacy/erase", { email: "g@example.org" }, EDITOR)).toMatchObject({ ok: false });
		await api(h, "privacy/erase", { email: "g@example.org" });
		expect(await h.inspect.storage.list("subscribers")).toHaveLength(0);
		const sup = await h.inspect.storage.list<Record<string, any>>("suppressions");
		expect(sup).toHaveLength(1);
		expect(JSON.stringify(sup)).not.toContain("g@example.org");
	});
});

describe("digests and admin", () => {
	it("collects newly published entries and drafts a digest from them", async () => {
		const h = await setup({ digestCollections: "posts" });
		await h.fixtures.collection({ slug: "posts", label: "Posts" });
		await h.transport.invokeHook("content:afterPublish", { collection: "posts", content: { id: "p1", slug: "spring", data: { title: "Spring is here", excerpt: "Bluebells at last." } } });
		await h.transport.invokeHook("content:afterPublish", { collection: "pages", content: { id: "x", data: { title: "Ignored" } } });
		const data = await api(h, "campaigns/digest", {});
		const c = (await api(h, "campaigns/get", { id: data.id })).campaign;
		expect(c).toMatchObject({ digest: true, status: "draft" });
		expect(c.body).toContain("## Spring is here");
		expect(c.body).not.toContain("Ignored");
		expect(await api(h, "campaigns/digest", {})).toEqual({ ok: false, error: "NOTHING_NEW" });
	});

	it("renders every admin page and the widget", async () => {
		const h = await setup({ digestCollections: "posts" });
		await confirmed(h, "i@example.org");
		await api(h, "campaigns/draft", { subject: "Draft one", body: "Body" });
		for (const page of ["/campaigns", "/subscribers", "/digest", "/privacy", "/webhooks", "/audit"]) {
			const view = await h.admin.loadPage(page, { user: ADMIN } as never);
			expect(JSON.stringify(view)).not.toContain("Something went wrong");
		}
		expect(JSON.stringify(await h.admin.loadWidget("subscribers", { user: ADMIN } as never))).toContain("Subscribers");
		const sent = await h.admin.submit("/campaigns", "act", { id: (await api(h, "campaigns/list")).campaigns[0].id, action: "test" }, { user: ADMIN } as never);
		expect(JSON.stringify(sent)).toContain("Test sent to admin@example.com");
	});
});
