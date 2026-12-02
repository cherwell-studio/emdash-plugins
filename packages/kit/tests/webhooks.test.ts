import { afterEach, describe, expect, it, vi } from "vitest";

import { budgeted } from "../src/budget";
import { hmacSha256 } from "../src/crypto";
import { BACKOFF_MINUTES, addEndpoint, deliverDue, emit, invalidateEndpoints, pruneDeliveries, removeEndpoint, retryDelivery, sign, verifySignature, type Delivery } from "../src/webhooks";
import { expectNoOverrun, kitContext, settle } from "./helpers";

const T0 = Date.UTC(2026, 5, 1, 12, 0, 0);

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

function setup(answer: (url: string, init?: RequestInit) => Response | Promise<Response> = () => new Response("ok"), settings: Record<string, unknown> = { webhookSecret: "s3cret" }) {
	vi.useFakeTimers({ now: T0, toFake: ["Date"] });
	return kitContext({ fetch: answer, settings });
}

const deliveries = (t: ReturnType<typeof kitContext>) => t.storage.deliveries!.all() as Array<{ id: string; data: Delivery }>;

describe("endpoints", () => {
	it("adds https endpoints, defaulting to every event, and refuses anything else", async () => {
		const t = setup();
		const res = await addEndpoint(t.ctx, { url: "https://hooks.example.com/a", events: [] });
		expect(res).toMatchObject({ ok: true, id: expect.stringMatching(/^whe_/) });
		const [ep] = t.storage.webhooks!.all();
		expect(ep!.data).toMatchObject({ url: "https://hooks.example.com/a", events: ["*"], active: true, description: null });
		expect(await addEndpoint(t.ctx, { url: "not a url", events: [] })).toEqual({ ok: false, error: "URL_INVALID" });
		expect(await addEndpoint(t.ctx, { url: "http://hooks.example.com", events: [] })).toEqual({ ok: false, error: "URL_NOT_HTTPS" });
		expect(await addEndpoint(t.ctx, { url: "javascript:alert(1)", events: [] })).toEqual({ ok: false, error: "URL_NOT_HTTPS" });
		expect(t.storage.webhooks!.all()).toHaveLength(1);
	});

	it("is unavailable without a webhooks collection", async () => {
		const t = kitContext({ storage: {} });
		expect(await addEndpoint(t.ctx, { url: "https://x.example", events: [] })).toEqual({ ok: false, error: "WEBHOOKS_UNAVAILABLE" });
		expect(await removeEndpoint(t.ctx, "whe_1")).toBe(false);
		expect(await emit(t.ctx, "a", {})).toBe(0);
		expect(await deliverDue(t.ctx)).toEqual({ delivered: 0, failed: 0, retried: 0 });
		expect(await pruneDeliveries(t.ctx)).toBe(0);
		expect(await retryDelivery(t.ctx, "whd_x")).toBeUndefined();
	});

	it("removes endpoints and drops the cached list, so the next emit sees the change", async () => {
		const t = setup();
		const a = await addEndpoint(t.ctx, { url: "https://a.example", events: ["*"], description: "A" });
		expect(await emit(t.ctx, "x.created", {})).toBe(1);
		expect(await t.kv.get("kit:wh:endpoints")).toHaveLength(1);
		expect(await removeEndpoint(t.ctx, (a as { id: string }).id)).toBe(true);
		expect(await t.kv.get("kit:wh:endpoints")).toBeNull();
		expect(await emit(t.ctx, "x.created", {})).toBe(0);
	});
});

describe("emit", () => {
	it("queues one delivery per matching endpoint: exact names, prefixes and *", async () => {
		const t = setup();
		await addEndpoint(t.ctx, { url: "https://all.example", events: ["*"] });
		await addEndpoint(t.ctx, { url: "https://crm.example", events: ["crm.*"] });
		await addEndpoint(t.ctx, { url: "https://one.example", events: ["crm.organisation.created"] });
		await addEndpoint(t.ctx, { url: "https://other.example", events: ["newsletter.subscribed"] });
		await t.storage.webhooks!.put("whe_off", { url: "https://off.example", events: ["*"], active: false, description: null, createdAt: "2026-01-01" });
		await invalidateEndpoints(t.ctx);

		expect(await emit(t.ctx, "crm.organisation.created", { id: "org_1" })).toBe(3);
		const rows = deliveries(t);
		expect(rows.map((r) => r.data.url).sort()).toEqual(["https://all.example/", "https://crm.example/", "https://one.example/"]);
		const ids = rows.map((r) => r.id);
		expect(new Set(ids.map((id) => id.replace(/_\d$/, ""))).size).toBe(1);
		expect(ids.every((id) => /^whd_[0-9a-f]{20}_\d$/.test(id))).toBe(true);
		const body = JSON.parse(rows[0]!.data.body);
		expect(body).toEqual({ id: ids[0]!.replace(/_\d$/, ""), event: "crm.organisation.created", createdAt: new Date(T0).toISOString(), data: { id: "org_1" } });
		expect(rows[0]!.data).toMatchObject({ status: "pending", attempts: 0, nextAt: new Date(T0).toISOString(), lastStatus: null });

		expect(await emit(t.ctx, "crmx.thing", {})).toBe(1);
		expect(await emit(t.ctx, "newsletter.subscribed", {})).toBe(2);
	});

	it("reads the endpoint list once per invocation, and once from KV after that", async () => {
		const t = setup();
		await addEndpoint(t.ctx, { url: "https://a.example", events: ["*"] });
		const ctx = budgeted(t.ctx, "emit");
		t.calls.reset();
		await emit(ctx, "a", {});
		await emit(ctx, "b", {});
		await emit(ctx, "c", {});
		expect(t.calls.log.filter((c) => c.startsWith("storage.webhooks") || c.startsWith("kv."))).toEqual(["kv.get", "storage.webhooks.query", "kv.set"]);
		// A new invocation (a new budgeted context, so a new kv proxy) reads the KV cache instead of storage.
		t.calls.reset();
		await emit(budgeted(t.ctx, "emit2"), "d", {});
		expect(t.calls.log).toEqual(["kv.get", "storage.deliveries.putMany"]);
		expectNoOverrun(t);
	});

	it("does nothing without endpoints", async () => {
		const t = setup();
		expect(await emit(t.ctx, "a", {})).toBe(0);
		expect(deliveries(t)).toEqual([]);
		const noEndpoints = kitContext({ storage: { deliveries: { indexes: ["status", "createdAt", ["status", "nextAt"]] } } });
		expect(await emit(noEndpoints.ctx, "a", {})).toBe(0);
	});
});

describe("signatures", () => {
	it("signs as t=<unix>,v1=<hex hmac of t.body>", async () => {
		const sig = await sign("s3cret", '{"a":1}', 1700000000);
		expect(sig).toBe(`t=1700000000,v1=${await hmacSha256("s3cret", '1700000000.{"a":1}')}`);
		vi.useFakeTimers({ now: T0, toFake: ["Date"] });
		expect(await sign("s", "b")).toMatch(new RegExp(`^t=${T0 / 1000},v1=[0-9a-f]{64}$`));
	});

	it("verifies within the replay window, and refuses tampering, other secrets, stale or future timestamps", async () => {
		const now = 1700000000;
		const header = await sign("s3cret", "body", now);
		expect(await verifySignature("s3cret", "body", header, 300, now)).toBe(true);
		expect(await verifySignature("s3cret", "body", header, 300, now + 300)).toBe(true);
		expect(await verifySignature("s3cret", "body", header, 300, now + 301)).toBe(false);
		expect(await verifySignature("s3cret", "body", header, 300, now - 301)).toBe(false);
		expect(await verifySignature("s3cret", "bodY", header, 300, now)).toBe(false);
		expect(await verifySignature("other", "body", header, 300, now)).toBe(false);
		expect(await verifySignature("s3cret", "body", header.replace(`t=${now}`, `t=${now + 1}`), 300, now)).toBe(false);
		expect(await verifySignature("s3cret", "body", header.slice(0, -1), 300, now)).toBe(false);
	});

	it("accepts any of several v1 values (a key rotation), and refuses malformed headers", async () => {
		const now = 1700000000;
		const good = (await sign("s3cret", "b", now)).split(",v1=")[1];
		expect(await verifySignature("s3cret", "b", `t=${now}, v1=${"0".repeat(64)}, v1=${good}`, 300, now)).toBe(true);
		for (const bad of [null, undefined, "", "v1=abc", `t=${now}`, `t=abc,v1=${good}`, `t=-5,v1=${good}`, `t=${now},v2=${good}`]) {
			expect(await verifySignature("s3cret", "b", bad, 300, now)).toBe(false);
		}
		expect(await verifySignature("", "b", `t=${now},v1=${good}`, 300, now)).toBe(false);
		vi.useFakeTimers({ now: now * 1000, toFake: ["Date"] });
		expect(await verifySignature("s3cret", "b", `t=${now},v1=${good}`)).toBe(true);
	});
});

describe("deliverDue", () => {
	it("posts due deliveries with signed headers and marks them delivered", async () => {
		const t = setup();
		await addEndpoint(t.ctx, { url: "https://a.example/hook", events: ["*"] });
		await emit(t.ctx, "crm.organisation.created", { id: 1 });
		const ctx = budgeted(t.ctx, "cron");
		expect(await deliverDue(ctx)).toEqual({ delivered: 1, failed: 0, retried: 0 });
		const [req] = t.requests;
		const headers = req!.init!.headers as Record<string, string>;
		const [row] = deliveries(t);
		expect(req!.url).toBe("https://a.example/hook");
		expect(req!.init!.method).toBe("POST");
		expect(req!.init!.body).toBe(row!.data.body);
		expect(headers).toMatchObject({ "Content-Type": "application/json", "User-Agent": "EmDash-Webhooks/1", "X-Webhook-Event": "crm.organisation.created", "X-Webhook-Id": row!.id });
		expect(await verifySignature("s3cret", row!.data.body, headers["X-Webhook-Signature"], 300, T0 / 1000)).toBe(true);
		expect(row!.data).toMatchObject({ status: "delivered", attempts: 1, lastStatus: 200 });
		// Nothing left to do.
		expect(await deliverDue(budgeted(t.ctx, "cron2"))).toEqual({ delivered: 0, failed: 0, retried: 0 });
		expectNoOverrun(t);
	});

	it("sends no signature without a secret, and gives every copy of one event the same X-Webhook-Id", async () => {
		const t = setup(() => new Response(null, { status: 204 }), {});
		await addEndpoint(t.ctx, { url: "https://a.example", events: ["*"] });
		await addEndpoint(t.ctx, { url: "https://b.example", events: ["*"] });
		await emit(t.ctx, "e", {});
		expect(await deliverDue(t.ctx)).toEqual({ delivered: 2, failed: 0, retried: 0 });
		const hs = t.requests.map((r) => r.init!.headers as Record<string, string>);
		expect(hs.every((h) => !("X-Webhook-Signature" in h))).toBe(true);
		expect(hs[0]!["X-Webhook-Id"]).toBe(hs[1]!["X-Webhook-Id"]);
		expect(hs[0]!["X-Webhook-Id"]).toMatch(/^whd_[0-9a-f]{20}$/);
	});

	it("keeps the whole id when the random part happens to be all digits", async () => {
		const t = setup();
		await addEndpoint(t.ctx, { url: "https://a.example", events: ["*"] });
		vi.spyOn(crypto, "randomUUID").mockReturnValue("12345678-1234-1234-1234-123456789012");
		await emit(t.ctx, "e", {});
		const [row] = deliveries(t);
		expect(row!.id).toBe("whd_12345678123412341234");
		await deliverDue(t.ctx);
		expect((t.requests[0]!.init!.headers as Record<string, string>)["X-Webhook-Id"]).toBe("whd_12345678123412341234");
		expect(JSON.parse(row!.data.body).id).toBe("whd_12345678123412341234");
	});

	it("backs off on failure (1, 5, 30… minutes), then gives up after eight attempts", async () => {
		const status = 500;
		const t = setup(() => new Response("no", { status }));
		await addEndpoint(t.ctx, { url: "https://a.example", events: ["*"] });
		await emit(t.ctx, "e", {});
		const seen: Array<{ attempts: number; nextAt: string; lastStatus: number | null; status: string }> = [];
		for (let i = 0; i < BACKOFF_MINUTES.length; i++) {
			expect(await deliverDue(t.ctx)).toEqual({ delivered: 0, failed: 0, retried: 1 });
			const d = deliveries(t)[0]!.data;
			seen.push({ attempts: d.attempts, nextAt: d.nextAt, lastStatus: d.lastStatus, status: d.status });
			// Not due yet.
			expect(await deliverDue(t.ctx)).toEqual({ delivered: 0, failed: 0, retried: 0 });
			vi.setSystemTime(new Date(d.nextAt).getTime());
		}
		const start = T0;
		let at = start;
		expect(seen.map((s) => s.attempts)).toEqual([1, 2, 3, 4, 5, 6, 7]);
		for (const [i, s] of seen.entries()) {
			expect(new Date(s.nextAt).getTime() - at).toBe(BACKOFF_MINUTES[i]! * 60_000);
			at = new Date(s.nextAt).getTime();
			expect(s).toMatchObject({ lastStatus: 500, status: "pending" });
		}
		expect(await deliverDue(t.ctx)).toEqual({ delivered: 0, failed: 1, retried: 0 });
		expect(deliveries(t)[0]!.data).toMatchObject({ status: "failed", attempts: 8, lastStatus: 500 });
		expect(t.requests).toHaveLength(8);
	});

	it("counts a network error or a redirect as a failure", async () => {
		const t = setup(async (url) => {
			if (url.includes("down")) throw new Error("connect ECONNREFUSED");
			return new Response(null, { status: 301 });
		});
		await addEndpoint(t.ctx, { url: "https://down.example", events: ["*"] });
		await addEndpoint(t.ctx, { url: "https://moved.example", events: ["*"] });
		await emit(t.ctx, "e", {});
		expect(await deliverDue(t.ctx)).toEqual({ delivered: 0, failed: 0, retried: 2 });
		expect(deliveries(t).map((d) => d.data.lastStatus).sort()).toEqual([0, 301]);
	});

	it("takes a custom schedule, attempt limit, batch size, secret setting and header names", async () => {
		const t = setup(() => new Response("no", { status: 503 }), { hookKey: "k2" });
		await addEndpoint(t.ctx, { url: "https://a.example", events: ["*"] });
		await emit(t.ctx, "e", {});
		await emit(t.ctx, "f", {});
		const opts = { backoffMinutes: [2], maxAttempts: 4, batch: 1, secretSetting: "hookKey", headers: { event: "X-Event", id: "X-Id", signature: "X-Sig", userAgent: "Mine/2" } };
		expect(await deliverDue(t.ctx, opts)).toEqual({ delivered: 0, failed: 0, retried: 1 });
		const h = t.requests[0]!.init!.headers as Record<string, string>;
		expect(Object.keys(h).sort()).toEqual(["Content-Type", "User-Agent", "X-Event", "X-Id", "X-Sig"]);
		expect(h["User-Agent"]).toBe("Mine/2");
		expect(await verifySignature("k2", t.requests[0]!.init!.body as string, h["X-Sig"], 300, T0 / 1000)).toBe(true);
		// Past the end of a one-entry schedule, every retry waits the last interval (no NaN date).
		const first = deliveries(t).find((d) => d.data.attempts === 1)!;
		expect(new Date(first.data.nextAt).getTime() - T0).toBe(2 * 60_000);
		for (let i = 0; i < 7; i++) {
			vi.setSystemTime(Date.now() + 2 * 60_000);
			await deliverDue(t.ctx, opts);
		}
		expect(deliveries(t).map((d) => [d.data.status, d.data.attempts])).toEqual([
			["failed", 4],
			["failed", 4],
		]);
	});

	it("never schedules into the past, even with a negative or junk interval", async () => {
		const t = setup(() => new Response("no", { status: 500 }));
		await addEndpoint(t.ctx, { url: "https://a.example", events: ["*"] });
		await emit(t.ctx, "e", {});
		await deliverDue(t.ctx, { backoffMinutes: [Number.NaN] });
		expect(deliveries(t)[0]!.data.nextAt).toBe(new Date(T0).toISOString());
		await deliverDue(t.ctx, { backoffMinutes: [-5] });
		expect(deliveries(t)[0]!.data).toMatchObject({ attempts: 2, nextAt: new Date(T0).toISOString() });
	});

	it("treats a missing attempt count as zero", async () => {
		const t = setup(() => new Response("no", { status: 500 }));
		await addEndpoint(t.ctx, { url: "https://a.example", events: ["*"] });
		await emit(t.ctx, "e", {});
		const [row] = deliveries(t);
		await t.storage.deliveries!.put(row!.id, { ...row!.data, attempts: undefined } as never);
		await deliverDue(t.ctx);
		expect(deliveries(t)[0]!.data.attempts).toBe(1);
	});

	it("stays within the call budget: two calls a delivery, ten at most, none when the budget is spent", async () => {
		const t = setup();
		await addEndpoint(t.ctx, { url: "https://a.example", events: ["*"] });
		for (let i = 0; i < 15; i++) await emit(t.ctx, `e${i}`, {});
		const ctx = budgeted(t.ctx, "cron");
		expect(await deliverDue(ctx)).toEqual({ delivered: 10, failed: 0, retried: 0 });
		const tight = budgeted(t.ctx, "tight", 10);
		// 10 calls: settings.get, query, then (10 - 2 - 1 spare) / 2 = 3 deliveries.
		expect(await deliverDue(tight)).toEqual({ delivered: 3, failed: 0, retried: 0 });
		const spent = budgeted(t.ctx, "spent", 3);
		expect(await deliverDue(spent)).toEqual({ delivered: 0, failed: 0, retried: 0 });
		await settle();
		expectNoOverrun(t);
	});

	it("stops mid-batch when other work used the budget", async () => {
		const t = setup();
		await addEndpoint(t.ctx, { url: "https://a.example", events: ["*"] });
		for (let i = 0; i < 4; i++) await emit(t.ctx, `e${i}`, {});
		const ctx = budgeted(t.ctx, "shared", 12);
		// Another call sneaks in during each fetch (a hook, say), so the loop must re-check the budget.
		const realFetch = ctx.http!.fetch.bind(ctx.http);
		(ctx as any).http = { fetch: async (u: string, i: RequestInit) => (await ctx.kv.get("x"), realFetch(u, i)) };
		const out = await deliverDue(ctx);
		expect(out.delivered).toBeLessThan(4);
		await settle();
		expectNoOverrun(t);
	});

	it("does nothing without network access", async () => {
		const t = kitContext();
		await addEndpoint(t.ctx, { url: "https://a.example", events: ["*"] });
		await emit(t.ctx, "e", {});
		expect(await deliverDue(t.ctx)).toEqual({ delivered: 0, failed: 0, retried: 0 });
	});
});

describe("retry and prune", () => {
	it("puts a failed delivery back in the queue, and leaves others alone", async () => {
		const t = setup(() => new Response("no", { status: 500 }));
		await addEndpoint(t.ctx, { url: "https://a.example", events: ["*"] });
		await emit(t.ctx, "e", {});
		await deliverDue(t.ctx, { maxAttempts: 1 });
		const [row] = deliveries(t);
		expect(row!.data.status).toBe("failed");
		vi.setSystemTime(T0 + 3_600_000);
		expect(await retryDelivery(t.ctx, row!.id)).toMatchObject({ applied: true });
		expect(deliveries(t)[0]!.data).toMatchObject({ status: "pending", attempts: 0, nextAt: new Date(T0 + 3_600_000).toISOString() });
		expect(await retryDelivery(t.ctx, row!.id)).toEqual({ applied: false });
		expect(await retryDelivery(t.ctx, "whd_missing")).toEqual({ applied: false });
	});

	it("drops finished deliveries older than the cutoff, keeps pending ones, a batch at a time", async () => {
		const t = setup();
		const old = new Date(T0 - 40 * 86_400_000).toISOString();
		const recent = new Date(T0 - 5 * 86_400_000).toISOString();
		const row = (status: Delivery["status"], createdAt: string): Delivery => ({ endpointId: "e", url: "https://a.example", event: "e", body: "{}", status, attempts: 1, nextAt: createdAt, lastStatus: 200, createdAt });
		for (let i = 0; i < 5; i++) await t.storage.deliveries!.put(`old_${i}`, row("delivered", old));
		await t.storage.deliveries!.put("old_failed", row("failed", old));
		await t.storage.deliveries!.put("old_pending", row("pending", old));
		await t.storage.deliveries!.put("recent", row("delivered", recent));
		expect(await pruneDeliveries(t.ctx, 30, 3)).toBe(3);
		expect(await pruneDeliveries(t.ctx)).toBe(3);
		expect(await pruneDeliveries(t.ctx)).toBe(0);
		expect(deliveries(t).map((d) => d.id).sort()).toEqual(["old_pending", "recent"]);
		expect(await pruneDeliveries(t.ctx, 0)).toBe(1);
		expect(deliveries(t).map((d) => d.id)).toEqual(["old_pending"]);
	});

	it("keeps everything for a nonsense retention rather than throw", async () => {
		const t = setup();
		await t.storage.deliveries!.put("d", { status: "delivered", createdAt: "2000-01-01" } as never);
		expect(await pruneDeliveries(t.ctx, Number.NaN)).toBe(0);
		expect(await pruneDeliveries(t.ctx, -1)).toBe(0);
		expect(deliveries(t)).toHaveLength(1);
	});
});
