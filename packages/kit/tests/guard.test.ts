import { createTestContext } from "@cherwell/emdash-kit/testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { budgeted } from "../src/budget";
import { sha256 } from "../src/crypto";
import { RATE_LIMITS, allow, honeypot, isHuman, metaOf, serverKeyOk, sweepRateLimits, turnstile } from "../src/guard";
import { expectNoOverrun, kitContext, settle } from "./helpers";

const T0 = Date.UTC(2026, 5, 1, 12, 0, 0);
afterEach(() => {
	vi.useRealTimers();
});
const at = (ms: number) => vi.useFakeTimers({ now: ms, toFake: ["Date"] });

/** Without the rate_limits collection: the KV fallback. */
const kvOnly = () => createTestContext({ storage: {} });

describe("allow, KV path", () => {
	it("counts hits per window and refuses past the limit, with the subject hashed", async () => {
		at(T0);
		const t = kvOnly();
		for (let i = 0; i < 3; i++) expect(await allow(t.ctx, "sub-ip", "203.0.113.9", 3, 3600)).toBe(true);
		expect(await allow(t.ctx, "sub-ip", "203.0.113.9", 3, 3600)).toBe(false);
		expect(await allow(t.ctx, "sub-ip", "198.51.100.1", 3, 3600)).toBe(true);
		expect(await allow(t.ctx, "other", "203.0.113.9", 3, 3600)).toBe(true);
		const keys = t.kv.keys("kit:rl:");
		expect(keys.join()).not.toContain("203.0.113.9");
		const hash = (await sha256("sub-ip:203.0.113.9")).slice(0, 24);
		expect(keys).toContain(`kit:rl:sub-ip:3600:${hash}:${Math.floor(T0 / 3_600_000)}`);
		expect(await t.kv.get(`kit:rl:sub-ip:3600:${hash}:${Math.floor(T0 / 3_600_000)}`)).toBe(3);
	});

	it("starts afresh in the next window", async () => {
		const start = Math.ceil(T0 / 60_000) * 60_000;
		at(start);
		const t = kvOnly();
		expect(await allow(t.ctx, "b", "s", 1, 60)).toBe(true);
		at(start + 59_999);
		expect(await allow(t.ctx, "b", "s", 1, 60)).toBe(false);
		at(start + 60_000);
		expect(await allow(t.ctx, "b", "s", 1, 60)).toBe(true);
	});

	it("costs two calls under the limit and one over it, and lets anonymous calls through", async () => {
		const t = kvOnly();
		t.calls.reset();
		await allow(t.ctx, "b", "s", 1, 60);
		expect(t.calls.count).toBe(2);
		t.calls.reset();
		await allow(t.ctx, "b", "s", 1, 60);
		expect(t.calls.count).toBe(1);
		t.calls.reset();
		for (const s of [null, undefined, ""]) expect(await allow(t.ctx, "b", s, 0, 60)).toBe(true);
		expect(t.calls.count).toBe(0);
	});
});

describe("allow, rate_limits collection", () => {
	it("keeps one row per bucket and subject, reused across windows", async () => {
		const start = Math.ceil(T0 / 60_000) * 60_000;
		at(start);
		const t = kitContext();
		const rows = t.storage[RATE_LIMITS]!;
		expect(await allow(t.ctx, "claim-ip", "203.0.113.9", 2, 60)).toBe(true);
		expect(await allow(t.ctx, "claim-ip", "203.0.113.9", 2, 60)).toBe(true);
		expect(await allow(t.ctx, "claim-ip", "203.0.113.9", 2, 60)).toBe(false);
		const hash = (await sha256("claim-ip:203.0.113.9")).slice(0, 24);
		const slot = start / 60_000;
		expect(rows.all()).toEqual([{ id: `claim-ip:60:${hash}`, data: { slot, count: 2, expiresAt: (slot + 1) * 60_000 } }]);
		at(start + 60_000);
		expect(await allow(t.ctx, "claim-ip", "203.0.113.9", 2, 60)).toBe(true);
		expect(rows.all()).toEqual([{ id: `claim-ip:60:${hash}`, data: { slot: slot + 1, count: 1, expiresAt: (slot + 2) * 60_000 } }]);
		expect(t.kv.keys()).toEqual([]);
	});

	it("costs two calls under the limit and one over it", async () => {
		const t = kitContext();
		t.calls.reset();
		await allow(t.ctx, "b", "s", 1, 60);
		expect(t.calls.log).toEqual(["storage.rate_limits.get", "storage.rate_limits.put"]);
		t.calls.reset();
		expect(await allow(t.ctx, "b", "s", 1, 60)).toBe(false);
		expect(t.calls.log).toEqual(["storage.rate_limits.get"]);
	});

	it("works through a budgeted context", async () => {
		const t = kitContext();
		const ctx = budgeted(t.ctx, "route");
		expect(await allow(ctx, "b", "s", 5, 60)).toBe(true);
		expect(t.storage[RATE_LIMITS]!.all()).toHaveLength(1);
		expectNoOverrun(t);
	});
});

describe("sweepRateLimits", () => {
	it("removes expired rows in rounds of 100 and keeps live ones", async () => {
		at(T0);
		const t = kitContext();
		const rows = t.storage[RATE_LIMITS]!;
		for (let i = 0; i < 250; i++) await rows.put(`old${i}`, { slot: 1, count: 1, expiresAt: T0 - 1000 - i });
		await rows.put("live", { slot: 2, count: 1, expiresAt: T0 + 60_000 });
		t.calls.reset();
		expect(await sweepRateLimits(t.ctx)).toBe(250);
		expect(rows.all().map((r) => r.id)).toEqual(["live"]);
		expect(t.calls.log.filter((c) => c.startsWith("storage."))).toEqual([
			"storage.rate_limits.query",
			"storage.rate_limits.deleteMany",
			"storage.rate_limits.query",
			"storage.rate_limits.deleteMany",
			"storage.rate_limits.query",
			"storage.rate_limits.deleteMany",
		]);
	});

	it("stops after `rounds`, and when the budget runs low", async () => {
		at(T0);
		const t = kitContext();
		const rows = t.storage[RATE_LIMITS]!;
		for (let i = 0; i < 350; i++) await rows.put(`old${i}`, { slot: 1, count: 1, expiresAt: T0 - 1000 });
		expect(await sweepRateLimits(t.ctx, 20, 2)).toBe(200);
		// A budget of 4: one round (2 calls) leaves 2, not enough for another with a spare, nor for the KV pass.
		const ctx = budgeted(t.ctx, "sweep", 4);
		expect(await sweepRateLimits(ctx)).toBe(100);
		await settle();
		expectNoOverrun(t);
		expect(await sweepRateLimits(t.ctx, 0, 0)).toBe(0);
		expect(rows.all()).toHaveLength(50);
	});

	it("stops when a round finds nothing", async () => {
		const t = kitContext();
		t.calls.reset();
		expect(await sweepRateLimits(t.ctx)).toBe(0);
		expect(t.calls.log).toEqual(["storage.rate_limits.query", "kv.list"]);
	});

	it("removes KV buckets whose window ended more than a day ago, up to maxKv, one call each", async () => {
		at(T0);
		const t = kvOnly();
		const now = T0 / 1000;
		const stale = Math.floor((now - 86_400 - 7200) / 3600);
		const fresh = Math.floor((now - 3600) / 3600);
		for (let i = 0; i < 5; i++) await t.kv.set(`kit:rl:sub:ip:3600:hash${i}:${stale}`, 1);
		await t.kv.set(`kit:rl:sub-ip:3600:hashF:${fresh}`, 1);
		await t.kv.set("kit:rl:junk", 1);
		await t.kv.set("kit:rl:a:b:c:notanumber", 1);
		await t.kv.set("other:key", 1);
		t.calls.reset();
		expect(await sweepRateLimits(t.ctx, 3)).toBe(3);
		expect(t.calls.log).toEqual(["kv.list", "kv.delete", "kv.delete", "kv.delete"]);
		expect(await sweepRateLimits(t.ctx)).toBe(2);
		expect(t.kv.keys()).toEqual(["kit:rl:a:b:c:notanumber", `kit:rl:sub-ip:3600:hashF:${fresh}`, "kit:rl:junk", "other:key"].sort());
	});

	it("stops deleting KV keys when the budget runs out", async () => {
		at(T0);
		const t = kvOnly();
		for (let i = 0; i < 10; i++) await t.kv.set(`kit:rl:b:60:h${i}:1`, 1);
		const ctx = budgeted(t.ctx, "kvsweep", 5);
		// list (1), then deletes while one call plus a spare fit: 5 - 1 = 4 left → 3 deletes.
		expect(await sweepRateLimits(ctx)).toBe(3);
		await settle();
		expectNoOverrun(t);
	});

	it("skips the KV pass, list included, when maxKv is 0", async () => {
		at(T0);
		const t = kitContext();
		await t.storage[RATE_LIMITS]!.put("old", { slot: 1, count: 1, expiresAt: 1 });
		await t.kv.set("kit:rl:b:60:h:1", 1);
		t.calls.reset();
		expect(await sweepRateLimits(t.ctx, 0)).toBe(1);
		expect(t.calls.log).toEqual(["storage.rate_limits.query", "storage.rate_limits.deleteMany"]);
		expect(t.kv.keys("kit:rl:")).toHaveLength(1);
		const kv = kvOnly();
		await kv.kv.set("kit:rl:b:60:h:1", 1);
		kv.calls.reset();
		expect(await sweepRateLimits(kv.ctx, 0)).toBe(0);
		expect(kv.calls.count).toBe(0);
	});

	it("sweeps the collection first, then old KV keys left from before it was declared", async () => {
		at(T0);
		const t = kitContext();
		await t.storage[RATE_LIMITS]!.put("old", { slot: 1, count: 1, expiresAt: 1 });
		await t.kv.set("kit:rl:b:60:h:1", 1);
		expect(await sweepRateLimits(t.ctx)).toBe(2);
	});
});

describe("honeypot", () => {
	it("is a bot when the hidden field has anything in it", () => {
		expect(honeypot({ website: "http://spam" })).toBe(true);
		expect(honeypot({ website: "" })).toBe(false);
		expect(honeypot({})).toBe(false);
		expect(honeypot({ website: 1 })).toBe(false);
		expect(honeypot({ url: "x" }, "url")).toBe(true);
	});
});

describe("turnstile", () => {
	const ok = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

	it("passes when no secret is configured, without touching the network", async () => {
		const t = kitContext({ fetch: ok({ success: false }) });
		expect(await turnstile(t.ctx, undefined, null)).toBe(true);
		expect(t.requests).toEqual([]);
	});

	it("posts the secret, token and IP to siteverify and trusts only success: true", async () => {
		const t = kitContext({ settings: { turnstileSecret: "sec" }, fetch: ok({ success: true }) });
		expect(await turnstile(t.ctx, "tok", "203.0.113.9")).toBe(true);
		const [req] = t.requests;
		expect(req!.url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
		expect(req!.init!.method).toBe("POST");
		expect(Object.fromEntries(req!.init!.body as URLSearchParams)).toEqual({ secret: "sec", response: "tok", remoteip: "203.0.113.9" });
		const noIp = kitContext({ settings: { turnstileSecret: "sec" }, fetch: ok({ success: true }) });
		await turnstile(noIp.ctx, "tok", null);
		expect(Object.fromEntries(noIp.requests[0]!.init!.body as URLSearchParams)).toEqual({ secret: "sec", response: "tok" });
	});

	it("fails closed on a refusal, an error, bad JSON, a missing token or no network", async () => {
		const secret = { turnstileSecret: "sec" };
		expect(await turnstile(kitContext({ settings: secret, fetch: ok({ success: false, "error-codes": ["invalid-input-response"] }) }).ctx, "t", null)).toBe(false);
		expect(await turnstile(kitContext({ settings: secret, fetch: ok({ success: "true" }) }).ctx, "t", null)).toBe(false);
		expect(await turnstile(kitContext({ settings: secret, fetch: () => new Response("<html>", { status: 500 }) }).ctx, "t", null)).toBe(false);
		expect(
			await turnstile(
				kitContext({
					settings: secret,
					fetch: () => {
						throw new Error("network");
					},
				}).ctx,
				"t",
				null,
			),
		).toBe(false);
		const t = kitContext({ settings: secret, fetch: ok({ success: true }) });
		for (const bad of [undefined, null, "", 42, "x".repeat(2049)]) expect(await turnstile(t.ctx, bad, null)).toBe(false);
		expect(t.requests).toEqual([]);
		expect(await turnstile(kitContext({ settings: secret }).ctx, "t", null)).toBe(false);
	});

	it("takes the secret from the caller (no settings read) or from another setting", async () => {
		const t = kitContext({ settings: { captcha: "other" }, fetch: ok({ success: true }) });
		t.calls.reset();
		expect(await turnstile(t.ctx, "tok", null, { secret: "given" })).toBe(true);
		expect(t.calls.log).toEqual(["http.fetch"]);
		expect(Object.fromEntries(t.requests[0]!.init!.body as URLSearchParams).secret).toBe("given");
		expect(await turnstile(t.ctx, undefined, null, { secret: null })).toBe(true);
		expect(await turnstile(t.ctx, "tok", null, { setting: "captcha" })).toBe(true);
		expect(Object.fromEntries(t.requests[1]!.init!.body as URLSearchParams).secret).toBe("other");
	});
});

describe("isHuman", () => {
	const meta = (ua: string | null) => ({ ip: "1.2.3.4", userAgent: ua, referer: null, geo: null });

	it("tells people from bots, previews and prefetches", () => {
		expect(isHuman(meta("Mozilla/5.0 (Macintosh) Safari/605"))).toBe(true);
		for (const ua of ["Slackbot-LinkExpanding 1.0", "Googlebot/2.1", "curl/8.4", "python-requests/2.31", "Mozilla/5.0 HeadlessChrome/120", "facebookexternalhit/1.1", "Microsoft Office SafeLinks"]) expect(isHuman(meta(ua)), ua).toBe(false);
		expect(isHuman(meta(null))).toBe(false);
		expect(isHuman(meta(""))).toBe(false);
		expect(isHuman(meta("Mozilla/5.0 Chrome/130"), { "sec-purpose": "prefetch;prerender" })).toBe(false);
		expect(isHuman(meta("Mozilla/5.0 Chrome/130"), { purpose: "Prefetch" })).toBe(false);
		expect(isHuman(meta("Mozilla/5.0 Chrome/130"), { "sec-purpose": "prerender" })).toBe(false);
		expect(isHuman(meta("Mozilla/5.0 Chrome/130"), { "sec-purpose": "" })).toBe(true);
	});
});

describe("serverKeyOk", () => {
	it("accepts only the configured key, and nothing when none is set", async () => {
		const t = kitContext({ settings: { serverKey: "k3y", otherKey: "zz" } });
		expect(await serverKeyOk(t.ctx, "k3y")).toBe(true);
		expect(await serverKeyOk(t.ctx, "k3y ")).toBe(false);
		expect(await serverKeyOk(t.ctx, undefined)).toBe(false);
		expect(await serverKeyOk(t.ctx, "zz", "otherKey")).toBe(true);
		expect(await serverKeyOk(kitContext().ctx, "")).toBe(false);
		expect(await serverKeyOk(kitContext().ctx, undefined)).toBe(false);
	});
});

describe("metaOf", () => {
	it("returns the host's request meta, or empty meta", () => {
		const m = { ip: "1.1.1.1", userAgent: "UA", referer: "https://r.example", geo: { country: "GB" } };
		expect(metaOf({ requestMeta: m })).toBe(m);
		expect(metaOf({})).toEqual({ ip: null, userAgent: null, referer: null, geo: null });
	});
});
