import { callRoute, readManifest } from "@cherwell/emdash-kit/testing";
import { describe, expect, it } from "vitest";

import { api, at, confirmLink, confirmed, daily, get, mails, minute, plugin, pub, setup } from "./helpers";

describe("signing up", () => {
	it("stores consent evidence without the full address, and the token only hashed", async () => {
		const t = await setup();
		expect(await pub(t, "subscribe", { email: " Ana@Example.org ", name: "Ana", topics: ["walks", "nonsense"], source: "/walks" })).toEqual({ ok: true, thanks: "/newsletter/thanks" });
		expect(t.calls.count).toBeLessThanOrEqual(28);
		const [row] = t.storage.subscribers!.all() as Array<{ data: any }>;
		expect(row!.data).toMatchObject({ email: "ana@example.org", status: "pending", topics: ["walks"], consent: { method: "double-opt-in", source: "/walks", network: "203.0.113.0", wording: "Send me the newsletter. I can unsubscribe at any time." } });
		expect(JSON.stringify(row)).not.toContain("203.0.113.9");
		const link = confirmLink(t, "ana@example.org");
		expect(JSON.stringify(row)).not.toContain(link.t);
		const [mail] = mails(t, "ana@example.org");
		expect(mail).toMatchObject({ subject: "Please confirm your subscription to Example Tourism" });
		expect(mail!.text).toMatch(/^Hello Ana,/);
		expect(mail!.text).toContain("https://example.com/newsletter/confirm?s=");
		expect(mail!.text).toContain("works for 7 days");
		expect(mail!.text).toContain("Example Tourism, 1 High St");
	});

	it("gives every new subscriber all topics when they pick none, and records an IPv6 network", async () => {
		const t = await setup({ replyTo: "hello@example.com" });
		await pub(t, "subscribe", { email: "v6@example.org" }, "2001:db8:1:2:3:4:5:6");
		const [row] = t.storage.subscribers!.all() as Array<{ data: any }>;
		expect(row!.data).toMatchObject({ topics: ["events", "walks"], consent: { network: "2001:db8:1:2::", source: null } });
		expect(mails(t)[0]!.replyTo).toBe("hello@example.com");
	});

	it("answers the same for new, pending and confirmed addresses", async () => {
		const t = await setup();
		await confirmed(t, "known@example.org");
		expect(await pub(t, "subscribe", { email: "known@example.org" })).toEqual({ ok: true, thanks: "/newsletter/thanks" });
		expect(await pub(t, "subscribe", { email: "new@example.org" })).toEqual({ ok: true, thanks: "/newsletter/thanks" });
		expect(mails(t, "known@example.org")).toHaveLength(1);
	});

	it("refuses bad input, and says where to go next even then", async () => {
		const t = await setup({ thanksPath: "/thank-you" });
		expect(await pub(t, "subscribe", { email: "not-an-email" })).toEqual({ ok: false, error: "INVALID_INPUT", thanks: "/thank-you" });
		expect(await pub(t, "subscribe", null)).toMatchObject({ ok: false, error: "INVALID_INPUT" });
	});

	it("ignores the honeypot quietly", async () => {
		const t = await setup();
		expect(await pub(t, "subscribe", { email: "bot@example.org", website: "http://spam.example" })).toMatchObject({ ok: true });
		expect(t.sent).toHaveLength(0);
		expect(t.storage.subscribers!.all()).toHaveLength(0);
	});

	it("doesn't resend a confirmation within ten minutes, then does with a fresh token", async () => {
		const t = await setup();
		at("2026-06-01T10:00:00Z");
		await pub(t, "subscribe", { email: "bo@example.org" });
		await pub(t, "subscribe", { email: "bo@example.org" });
		expect(mails(t, "bo@example.org")).toHaveLength(1);
		const first = confirmLink(t, "bo@example.org");
		at("2026-06-01T10:11:00Z");
		await pub(t, "subscribe", { email: "bo@example.org" });
		expect(mails(t, "bo@example.org")).toHaveLength(2);
		expect(await pub(t, "confirm", first)).toEqual({ ok: false, error: "INVALID_TOKEN" });
		expect(await pub(t, "confirm", confirmLink(t, "bo@example.org"))).toMatchObject({ ok: true });
	});

	it("rate-limits by address and by network address, quietly", async () => {
		const t = await setup({ signupsPerIp: 2 });
		await pub(t, "subscribe", { email: "a1@example.org" }, "192.0.2.1");
		await pub(t, "subscribe", { email: "a2@example.org" }, "192.0.2.1");
		expect(await pub(t, "subscribe", { email: "a3@example.org" }, "192.0.2.1")).toMatchObject({ ok: true });
		expect(mails(t, "a3@example.org")).toHaveLength(0);
		// Three a day per address, whoever asks.
		at("2026-06-01T08:00:00Z");
		for (let i = 0; i < 4; i++) {
			at(`2026-06-01T${10 + i}:00:00Z`);
			await pub(t, "subscribe", { email: "same@example.org" }, `192.0.2.${10 + i}`);
		}
		expect(mails(t, "same@example.org")).toHaveLength(3);
	});

	it("keeps rate limits in the rate_limits collection and sweeps expired rows every minute", async () => {
		const t = await setup();
		await pub(t, "subscribe", { email: "rl@example.org" });
		expect(t.storage.rate_limits!.all().length).toBe(2);
		expect(t.kv.keys("kit:rl:")).toEqual([]);
		at(new Date(Date.now() + 2 * 86_400_000).toISOString());
		await minute(t);
		expect(t.storage.rate_limits!.all()).toHaveLength(0);
	});

	it("falls back to KV rate limits when the collection isn't declared", async () => {
		const storage = readManifest(new URL("../..", import.meta.url).pathname).storage;
		delete storage.rate_limits;
		const t = await setup({}, { storage });
		await pub(t, "subscribe", { email: "kv@example.org" });
		expect(t.kv.keys("kit:rl:")).toHaveLength(2);
		at(new Date(Date.now() + 3 * 86_400_000).toISOString());
		await minute(t);
		await daily(t);
		expect(t.kv.keys("kit:rl:")).toEqual([]);
	});

	it("needs a valid Turnstile response when a secret is set", async () => {
		let answer = true;
		const t = await setup({ turnstileSecret: "ts-secret" }, { fetch: () => Response.json({ success: answer }) });
		expect(await pub(t, "subscribe", { email: "tt@example.org" })).toMatchObject({ ok: false, error: "CHALLENGE_FAILED" });
		expect(await pub(t, "subscribe", { email: "tt@example.org", turnstileToken: "tok" })).toMatchObject({ ok: true });
		expect(mails(t, "tt@example.org")).toHaveLength(1);
		answer = false;
		expect(await pub(t, "subscribe", { email: "tu@example.org", turnstileToken: "tok" })).toMatchObject({ ok: false, error: "CHALLENGE_FAILED" });
	});

	it("uses the signup's own site address in links only when it's allowed", async () => {
		const t = await setup({ publicOrigins: "south.example, https://north.example" });
		await pub(t, "subscribe", { email: "cy@example.org", origin: "https://south.example/whats-on" });
		await pub(t, "subscribe", { email: "di@example.org", origin: "https://evil.example" });
		await pub(t, "subscribe", { email: "el@example.org", origin: "not a url" });
		expect(mails(t, "cy@example.org")[0]!.text).toContain("https://south.example/newsletter/confirm?");
		expect(mails(t, "di@example.org")[0]!.text).toContain("https://example.com/newsletter/confirm?");
		expect(mails(t, "el@example.org")[0]!.text).toContain("https://example.com/newsletter/confirm?");
		const res = await pub(t, "confirm", confirmLink(t, "cy@example.org"));
		expect(res.manage).toMatch(/^https:\/\/south\.example\/newsletter\/manage\?s=sub_/);
	});

	it("stores custom fields the settings declare, and nothing else", async () => {
		const t = await setup({ subscriberFields: JSON.stringify([{ key: "postcode", label: "Postcode", type: "text" }]) });
		await pub(t, "subscribe", { email: "cf@example.org", custom: { postcode: "OX1 1AA", other: "x" } });
		const [row] = t.storage.subscribers!.all() as Array<{ data: any }>;
		expect(row!.data.custom).toEqual({ postcode: "OX1 1AA" });
	});

	it("sends nothing without an email transport, but still records the signup", async () => {
		const t = await setup({}, { email: false });
		expect(await pub(t, "subscribe", { email: "nt@example.org" })).toMatchObject({ ok: true });
		expect(t.storage.subscribers!.all()).toHaveLength(1);
	});
});

describe("the confirmation email", () => {
	it("won't greet with a name that could carry a message or link to a stranger", async () => {
		const t = await setup();
		await pub(t, "subscribe", { email: "x@example.org", name: "Win money at http://spam.example" });
		await pub(t, "subscribe", { email: "y@example.org", name: "Siân O'Brien-Jones" });
		expect(mails(t, "x@example.org")[0]!.text).toMatch(/^Hello,\n/);
		expect(mails(t, "x@example.org")[0]!.text).not.toContain("spam.example");
		expect(mails(t, "y@example.org")[0]!.text).toMatch(/^Hello Siân O'Brien-Jones,/);
	});

	it("follows the wording settings, and always includes the link", async () => {
		const t = await setup({ confirmSubject: "Bestätigen Sie Ihr Abo bei {sender}", confirmEmail: "Hallo{name}! Klicken Sie: {link} (gültig {days} Tage, {sender})", confirmDays: 3 });
		await pub(t, "subscribe", { email: "de@example.org", name: "Jo" });
		const [mail] = mails(t, "de@example.org");
		expect(mail!.subject).toBe("Bestätigen Sie Ihr Abo bei Example Tourism");
		expect(mail!.text).toMatch(/^Hallo Jo! Klicken Sie: https:\/\/example\.com\/newsletter\/confirm\?s=\S+ \(gültig 3 Tage, Example Tourism\)/);
		const t2 = await setup({ confirmEmail: "Just click.", senderName: "", postalAddress: "" });
		await pub(t2, "subscribe", { email: "nolink@example.org" });
		const [m2] = mails(t2, "nolink@example.org");
		expect(m2!.subject).toBe("Please confirm your subscription");
		expect(m2!.text).toMatch(/^Just click\.\n\nhttps:\/\/example\.com\/newsletter\/confirm\?s=/);
	});

	it("strips line breaks from the sender name, so it can't inject headers into the subject", async () => {
		const t = await setup({ senderName: "Example\r\nBcc: victim@example.net" });
		await pub(t, "subscribe", { email: "h@example.org" });
		expect(mails(t, "h@example.org")[0]!.subject).toBe("Please confirm your subscription to Example Bcc: victim@example.net");
	});
});

describe("confirming", () => {
	it("is single-use, needs the right token, and expires after the confirmation lifetime", async () => {
		const t = await setup({ confirmDays: 2 });
		at("2026-06-01T10:00:00Z");
		await pub(t, "subscribe", { email: "ana@example.org" });
		const link = confirmLink(t, "ana@example.org");
		expect(await pub(t, "confirm", { s: link.s, t: "wrong" })).toEqual({ ok: false, error: "INVALID_TOKEN" });
		expect(await pub(t, "confirm", { s: "sub_nope", t: link.t })).toEqual({ ok: false, error: "INVALID_TOKEN" });
		expect(await pub(t, "confirm", { s: link.s })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		at("2026-06-03T10:00:01Z");
		expect(await pub(t, "confirm", link)).toEqual({ ok: false, error: "INVALID_TOKEN" });
		at("2026-06-03T09:59:00Z");
		const res = await pub(t, "confirm", link);
		expect(res).toMatchObject({ ok: true, manage: expect.stringMatching(/^https:\/\/example\.com\/newsletter\/manage\?s=sub_[0-9a-f]+&k=/) });
		expect(await pub(t, "confirm", link)).toEqual({ ok: false, error: "INVALID_TOKEN" });
		expect(t.storage.subscribers!.all()[0]!.data).toMatchObject({ status: "confirmed", confirmHash: null });
	});

	it("never lets a confirmation link outlive the unconfirmed signup", async () => {
		const t = await setup({ confirmDays: 30, pendingDays: 2 });
		await pub(t, "subscribe", { email: "short@example.org" });
		expect(mails(t)[0]!.text).toContain("works for 2 days");
	});

	it("refuses an old link once the address has bounced or complained", async () => {
		const t = await setup();
		await pub(t, "subscribe", { email: "late@example.org" });
		const link = confirmLink(t, "late@example.org");
		const { bounce } = await import("../../src/subscribers");
		const { settings } = await import("../../src/model");
		await bounce(t.ctx, await settings(t.ctx), { email: "late@example.org", type: "complaint" });
		expect(await pub(t, "confirm", link)).toEqual({ ok: false, error: "INVALID_TOKEN" });
	});

	it("refuses an outstanding link after a complaint even when the record kept its token", async () => {
		const t = await setup();
		await pub(t, "subscribe", { email: "kept@example.org" });
		const link = confirmLink(t, "kept@example.org");
		const { suppress } = await import("../../src/subscribers");
		await suppress(t.ctx, "kept@example.org", "complaint");
		expect(await pub(t, "confirm", link)).toEqual({ ok: false, error: "INVALID_TOKEN" });
	});

	it("lets someone who unsubscribed come back only by confirming again", async () => {
		const t = await setup();
		const { s, k } = await confirmed(t, "back@example.org");
		await pub(t, "preferences", { s, k, unsubscribe: true });
		expect(t.storage.suppressions!.all()).toHaveLength(1);
		await pub(t, "subscribe", { email: "back@example.org" }, "192.0.2.77");
		expect((t.storage.subscribers!.all()[0]!.data as any).status).toBe("unsubscribed");
		expect(await pub(t, "confirm", confirmLink(t, "back@example.org"))).toMatchObject({ ok: true });
		expect(t.storage.subscribers!.all()[0]!.data).toMatchObject({ status: "confirmed", unsubscribedAt: null });
		expect(t.storage.suppressions!.all()).toHaveLength(0);
	});

	it("never lets a bounced, complained or erased address sign itself back up", async () => {
		const t = await setup();
		const { suppress } = await import("../../src/subscribers");
		for (const [email, reason] of [["b@example.org", "bounce"], ["c@example.org", "complaint"], ["e@example.org", "erased"]] as const) {
			await suppress(t.ctx, email, reason);
			expect(await pub(t, "subscribe", { email }, "192.0.2.90")).toMatchObject({ ok: true });
			expect(mails(t, email)).toHaveLength(0);
		}
		await suppress(t.ctx, "m@example.org", "manual");
		await pub(t, "subscribe", { email: "m@example.org" }, "192.0.2.91");
		expect(mails(t, "m@example.org")).toHaveLength(1);
	});

	it("doesn't let a stranger turn a paused subscriber back into an unconfirmed signup", async () => {
		const t = await setup();
		const { s, k } = await confirmed(t, "rest@example.org");
		await pub(t, "preferences", { s, k, pauseDays: 30 });
		expect(await t.storage.subscribers!.get(s)).toMatchObject({ status: "paused" });
		await pub(t, "subscribe", { email: "rest@example.org" }, "192.0.2.92");
		expect(mails(t, "rest@example.org")).toHaveLength(1);
		at(new Date(Date.now() + 86_400_000).toISOString());
		await daily(t);
		expect((await t.storage.subscribers!.get(s)) as any).toMatchObject({ status: "paused" });
	});
});

describe("unconfirmed signups", () => {
	it("are deleted after the retention period, counted from the latest request", async () => {
		const t = await setup({ pendingDays: 14 });
		at("2026-06-01T10:00:00Z");
		await pub(t, "subscribe", { email: "old@example.org" });
		await pub(t, "subscribe", { email: "again@example.org" });
		at("2026-06-13T10:00:00Z");
		await pub(t, "subscribe", { email: "again@example.org" }, "192.0.2.30");
		at("2026-06-16T10:00:00Z");
		await daily(t);
		expect((t.storage.subscribers!.all() as Array<{ data: any }>).map((r) => r.data.email)).toEqual(["again@example.org"]);
		expect(await pub(t, "confirm", confirmLink(t, "again@example.org"))).toMatchObject({ ok: true });
	});

	it("are pruned in rounds of a hundred within the call budget", async () => {
		const t = await setup();
		const old = new Date(Date.now() - 30 * 86_400_000).toISOString();
		await t.ctx.storage.subscribers.putMany(Array.from({ length: 230 }, (_, i) => ({ id: `sub_p${i}`, data: { email: `p${i}@example.org`, status: "pending", createdAt: old } })));
		t.calls.reset();
		await daily(t);
		expect(t.storage.subscribers!.all()).toHaveLength(0);
	});
});

describe("the preference centre", () => {
	it("reads and changes preferences only with a valid manage link", async () => {
		const t = await setup();
		const { s, k } = await confirmed(t, "ed@example.org", ["events"]);
		expect(await get(t, "preferences", { s, k })).toEqual({ ok: true, email: "e…@example.org", status: "confirmed", topics: ["events"], frequency: "all", pausedUntil: null, available: ["events", "walks"] });
		expect(await get(t, "preferences", { s, k: "forged" })).toEqual({ ok: false, error: "INVALID_TOKEN" });
		expect(await get(t, "preferences", { s })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(await pub(t, "preferences", { s, k: "forged", topics: [] })).toEqual({ ok: false, error: "INVALID_TOKEN" });
		expect(await pub(t, "preferences", { s, k, frequency: "weekly" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(await pub(t, "preferences", { s, k, topics: ["walks", "bogus"], frequency: "digest" })).toEqual({ ok: true, status: "confirmed" });
		expect(await t.storage.subscribers!.get(s)).toMatchObject({ topics: ["walks"], frequency: "digest" });
	});

	it("refuses a correctly signed link for someone who was erased", async () => {
		const t = await setup();
		const { s, k } = await confirmed(t, "gone@example.org");
		await api(t, "privacy/erase", { email: "gone@example.org" });
		expect(await get(t, "preferences", { s, k })).toEqual({ ok: false, error: "INVALID_TOKEN" });
		expect(await pub(t, "preferences", { s, k, unsubscribe: true })).toEqual({ ok: false, error: "INVALID_TOKEN" });
	});

	it("pauses and resumes", async () => {
		const t = await setup();
		at("2026-06-01T10:00:00Z");
		const { s, k } = await confirmed(t, "p@example.org");
		expect(await pub(t, "preferences", { s, k, pauseDays: 10 })).toEqual({ ok: true, status: "paused" });
		expect(await t.storage.subscribers!.get(s)).toMatchObject({ status: "paused", pausedUntil: "2026-06-11" });
		expect(await pub(t, "preferences", { s, k, pauseDays: 0 })).toEqual({ ok: true, status: "confirmed" });
		expect(await t.storage.subscribers!.get(s)).toMatchObject({ status: "confirmed", pausedUntil: null });
	});

	it("only records a pause for someone not yet confirmed", async () => {
		const t = await setup();
		await pub(t, "subscribe", { email: "pend@example.org" });
		const { s } = confirmLink(t, "pend@example.org");
		const { signValue } = await import("@cherwell/emdash-kit");
		const k = await signValue(t.ctx, "manage", s);
		expect(await pub(t, "preferences", { s, k, pauseDays: 5 })).toEqual({ ok: true, status: "pending" });
	});

	it("unsubscribes, suppresses, and emits a webhook", async () => {
		const t = await setup();
		await t.ctx.storage.webhooks.put("whe_1", { url: "https://hooks.example/x", events: ["*"], active: true, description: null, createdAt: "2026-01-01" });
		const { s, k } = await confirmed(t, "u@example.org");
		expect(await pub(t, "preferences", { s, k, unsubscribe: true })).toEqual({ ok: true, status: "unsubscribed" });
		expect(t.storage.suppressions!.all()[0]!.data).toMatchObject({ reason: "unsubscribed" });
		const events = (t.storage.deliveries!.all() as Array<{ data: any }>).map((d) => d.data.event);
		expect(events).toEqual(["newsletter.subscriber.confirmed", "newsletter.subscriber.unsubscribed"]);
	});
});

describe("bounces and complaints", () => {
	const bounce = (t: Awaited<ReturnType<typeof setup>>, body: unknown, secret?: string) =>
		callRoute(t, plugin, "bounce", body, { headers: secret === undefined ? { "x-bounce-secret": "bounce-secret-123" } : secret ? { "x-bounce-secret": secret } : {} });

	it("need the bounce secret", async () => {
		const t = await setup();
		expect(await bounce(t, { email: "x@example.org", type: "bounce" }, "nope")).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await bounce(t, { email: "x@example.org", type: "bounce" }, "")).toEqual({ ok: false, error: "FORBIDDEN" });
		const t2 = await setup({ bounceSecret: "" });
		expect(await bounce(t2, { email: "x@example.org", type: "bounce" })).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await bounce(t, { email: "x@example.org", type: "deferred" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
	});

	it("suppress hard bounces and complaints at once, soft bounces after the limit", async () => {
		const t = await setup({ softBounceLimit: 2 });
		await confirmed(t, "hard@example.org");
		await confirmed(t, "soft@example.org");
		await confirmed(t, "angry@example.org");
		expect(await bounce(t, { email: "HARD@example.org", type: "bounce" })).toEqual({ ok: true });
		await bounce(t, { email: "angry@example.org", type: "complaint" });
		await bounce(t, { email: "soft@example.org", type: "soft_bounce" });
		expect(await api(t, "subscribers/stats")).toEqual({ ok: true, confirmed: 1, pending: 0, paused: 0, unsubscribed: 2 });
		await bounce(t, { email: "soft@example.org", type: "soft_bounce" });
		expect(await api(t, "subscribers/stats")).toMatchObject({ confirmed: 0, unsubscribed: 3 });
		const reasons = (t.storage.suppressions!.all() as Array<{ data: any }>).map((x) => x.data.reason).sort();
		expect(reasons).toEqual(["bounce", "bounce", "complaint"]);
	});

	it("suppress an address that isn't on the list", async () => {
		const t = await setup();
		await bounce(t, { email: "stranger@example.org", type: "soft_bounce" });
		expect(t.storage.suppressions!.all()).toHaveLength(1);
	});
});
