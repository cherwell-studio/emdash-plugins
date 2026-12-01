import type { StorageCollection } from "emdash";
import type { PluginContext } from "emdash/plugin";

import { budgetOf } from "./budget";
import { hmacSha256, id, safeEqual } from "./crypto";

/**
 * Outbound webhooks. Endpoints live in the plugin's `webhooks` collection;
 * one signing secret lives in the `webhookSecret` setting. `emit` only
 * queues (two host calls), and a cron delivers in budgeted batches with
 * exponential backoff, so a slow receiver never slows a visitor.
 *
 * Each request carries:
 *   X-Webhook-Event: crm.organisation.created
 *   X-Webhook-Id:    whd_…   (stable across retries; dedupe on it)
 *   X-Webhook-Signature: t=<unix>,v1=<hex hmac-sha256(secret, "<t>.<body>")>
 *
 * Manifest needs: capability `network:request:unrestricted`; storage
 *   "webhooks":   { "indexes": ["createdAt"] }
 *   "deliveries": { "indexes": ["status", "createdAt", ["status", "nextAt"]] }
 */

export interface Endpoint {
	url: string;
	/** Event names, or ["*"]. */
	events: string[];
	active: boolean;
	description: string | null;
	createdAt: string;
}

export interface Delivery {
	endpointId: string;
	url: string;
	event: string;
	body: string;
	status: "pending" | "delivered" | "failed";
	attempts: number;
	nextAt: string;
	lastStatus: number | null;
	createdAt: string;
}

/** Minutes to wait after each failed attempt; a delivery fails for good after one more attempt than this has entries. */
export const BACKOFF_MINUTES: readonly number[] = [1, 5, 30, 120, 360, 720, 1440];

/** Optional knobs for `deliverDue`; every default is the behaviour described above. */
export interface DeliverOptions {
	/** Minutes to wait after the 1st, 2nd… failure. Attempts past the end reuse the last entry. */
	backoffMinutes?: readonly number[];
	/** Attempts before a delivery is marked failed. Default: `backoffMinutes.length + 1` (8). */
	maxAttempts?: number;
	/** Most deliveries per run (still capped by the call budget). Default 10. */
	batch?: number;
	/** The setting holding the signing secret. Default "webhookSecret". */
	secretSetting?: string;
	/** Header names, for receivers that expect their own. */
	headers?: { event?: string; id?: string; signature?: string; userAgent?: string };
}
const CACHE = "kit:wh:endpoints";

const cols = (ctx: PluginContext) => {
	const s = ctx.storage as Record<string, StorageCollection<unknown> | undefined>;
	return { endpoints: s.webhooks as StorageCollection<Endpoint> | undefined, deliveries: s.deliveries as StorageCollection<Delivery> | undefined };
};

type EndpointList = Array<{ id: string; url: string; events: string[] }>;
/** Per invocation: a handler that emits five events reads the endpoint list once. */
const memo = new WeakMap<object, EndpointList>();

/** Active endpoints: cached in KV, and remembered for the rest of the invocation. */
async function activeEndpoints(ctx: PluginContext): Promise<EndpointList> {
	const remembered = memo.get(ctx.kv);
	if (remembered) return remembered;
	const cached = await ctx.kv.get<EndpointList>(CACHE);
	if (cached) {
		memo.set(ctx.kv, cached);
		return cached;
	}
	const { endpoints } = cols(ctx);
	if (!endpoints) return [];
	const res = await endpoints.query({ limit: 50 });
	const list = res.items.filter((e) => e.data.active).map((e) => ({ id: e.id, url: e.data.url, events: e.data.events }));
	await ctx.kv.set(CACHE, list);
	memo.set(ctx.kv, list);
	return list;
}

export async function invalidateEndpoints(ctx: PluginContext) {
	memo.delete(ctx.kv);
	await ctx.kv.delete(CACHE);
}

/** Queue an event for every endpoint that wants it. */
export async function emit(ctx: PluginContext, event: string, data: unknown): Promise<number> {
	const { deliveries } = cols(ctx);
	if (!deliveries) return 0;
	const targets = (await activeEndpoints(ctx)).filter((e) => e.events.includes("*") || e.events.includes(event) || e.events.some((p) => p.endsWith(".*") && event.startsWith(p.slice(0, -1))));
	if (!targets.length) return 0;
	const now = new Date().toISOString();
	const deliveryId = id("whd");
	const body = JSON.stringify({ id: deliveryId, event, createdAt: now, data });
	await deliveries.putMany(
		targets.map((t, i) => ({
			id: `${deliveryId}${targets.length > 1 ? `_${i}` : ""}`,
			data: { endpointId: t.id, url: t.url, event, body, status: "pending" as const, attempts: 0, nextAt: now, lastStatus: null, createdAt: now },
		})),
	);
	return targets.length;
}

export async function sign(secret: string, body: string, at = Math.floor(Date.now() / 1000)) {
	return `t=${at},v1=${await hmacSha256(secret, `${at}.${body}`)}`;
}

/**
 * Check an `X-Webhook-Signature` header (`t=<unix>,v1=<hex>`) for a body, in constant time, and refuse
 * timestamps more than `toleranceSeconds` from now (a replayed request). For receivers and tests; the
 * header may carry several `v1=` values while a secret is being rotated.
 */
export async function verifySignature(secret: string, body: string, header: string | null | undefined, toleranceSeconds = 300, now = Math.floor(Date.now() / 1000)): Promise<boolean> {
	if (!secret || typeof header !== "string") return false;
	let at = Number.NaN;
	const given: string[] = [];
	for (const part of header.split(",")) {
		const [k, v] = part.trim().split("=", 2) as [string, string | undefined];
		if (k === "t" && v && /^\d+$/.test(v)) at = Number(v);
		else if (k === "v1" && v) given.push(v);
	}
	if (!Number.isSafeInteger(at) || !given.length || Math.abs(now - at) > toleranceSeconds) return false;
	const expected = (await sign(secret, body, at)).split(",v1=")[1]!;
	let match = false;
	for (const g of given) match = safeEqual(expected, g) || match;
	return match;
}

/** The id a receiver dedupes on: the emitted id, without the `_<n>` suffix one event's copies carry. */
const deliveryIdOf = (rowId: string) => /^(whd_[0-9a-f]{20})(?:_\d+)?$/.exec(rowId)?.[1] ?? rowId.replace(/_\d+$/, "");

/** Deliver what's due, as many as the call budget allows (two calls each). */
export async function deliverDue(ctx: PluginContext, options: DeliverOptions = {}): Promise<{ delivered: number; failed: number; retried: number }> {
	const out = { delivered: 0, failed: 0, retried: 0 };
	const { deliveries } = cols(ctx);
	if (!deliveries || !ctx.http) return out;
	const backoff = options.backoffMinutes?.length ? options.backoffMinutes : BACKOFF_MINUTES;
	const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? backoff.length + 1));
	const h = { event: "X-Webhook-Event", id: "X-Webhook-Id", signature: "X-Webhook-Signature", userAgent: "EmDash-Webhooks/1", ...options.headers };
	const budget = budgetOf(ctx);
	const max = Math.max(0, Math.min(Math.floor(options.batch ?? 10), Math.floor((budget.remaining() - 2) / 2)));
	if (!max) return out;
	const due = await deliveries.query({ where: { status: "pending", nextAt: { lte: new Date().toISOString() } }, orderBy: { nextAt: "asc" }, limit: max });
	// The secret is read only when there's something to send, so an idle run costs one call.
	if (!due.items.length) return out;
	const secret = (await ctx.settings.get<string>(options.secretSetting ?? "webhookSecret")) ?? "";
	for (const d of due.items) {
		if (!budget.fits(2)) break;
		const deliveryId = deliveryIdOf(d.id);
		let status = 0;
		try {
			const res = await ctx.http.fetch(d.data.url, {
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"User-Agent": h.userAgent,
					[h.event]: d.data.event,
					[h.id]: deliveryId,
					...(secret ? { [h.signature]: await sign(secret, d.data.body) } : {}),
				},
				body: d.data.body,
			});
			status = res.status;
		} catch {
			status = 0;
		}
		const attempts = (Number.isFinite(d.data.attempts) ? d.data.attempts : 0) + 1;
		if (status >= 200 && status < 300) {
			await deliveries.updateIf(d.id, { where: { status: "pending" }, set: { status: "delivered", attempts, lastStatus: status } });
			out.delivered++;
		} else if (attempts >= maxAttempts) {
			await deliveries.updateIf(d.id, { where: { status: "pending" }, set: { status: "failed", attempts, lastStatus: status } });
			out.failed++;
		} else {
			// Past the end of the schedule, keep the last interval rather than index off the end (NaN → RangeError).
			const minutes = Math.max(0, Number(backoff[Math.min(attempts, backoff.length) - 1]) || 0);
			const nextAt = new Date(Date.now() + minutes * 60_000).toISOString();
			await deliveries.updateIf(d.id, { where: { status: "pending" }, set: { attempts, lastStatus: status, nextAt } });
			out.retried++;
		}
	}
	return out;
}

/** Drop delivered and failed records older than `days`, a bounded batch (`batch`, default 50) at a time. */
export async function pruneDeliveries(ctx: PluginContext, days = 30, batch = 50) {
	const { deliveries } = cols(ctx);
	if (!deliveries || !Number.isFinite(days) || days < 0) return 0;
	const before = new Date(Date.now() - days * 86_400_000).toISOString();
	const old = await deliveries.query({ where: { createdAt: { lt: before } }, limit: Math.max(1, Math.min(100, Math.floor(batch))) });
	const ids = old.items.filter((d) => d.data.status !== "pending").map((d) => d.id);
	return ids.length ? deliveries.deleteMany(ids) : 0;
}

export async function addEndpoint(ctx: PluginContext, input: { url: string; events: string[]; description?: string | null }) {
	const { endpoints } = cols(ctx);
	if (!endpoints) return { ok: false as const, error: "WEBHOOKS_UNAVAILABLE" };
	let url: URL;
	try {
		url = new URL(input.url);
	} catch {
		return { ok: false as const, error: "URL_INVALID" };
	}
	if (url.protocol !== "https:") return { ok: false as const, error: "URL_NOT_HTTPS" };
	const endpointId = id("whe");
	await endpoints.put(endpointId, { url: url.toString(), events: input.events.length ? input.events : ["*"], active: true, description: input.description ?? null, createdAt: new Date().toISOString() });
	await invalidateEndpoints(ctx);
	return { ok: true as const, id: endpointId };
}

export async function removeEndpoint(ctx: PluginContext, endpointId: string) {
	const { endpoints } = cols(ctx);
	if (!endpoints) return false;
	const removed = await endpoints.delete(endpointId);
	await invalidateEndpoints(ctx);
	return removed;
}

/** Put a failed delivery back in the queue. */
export async function retryDelivery(ctx: PluginContext, deliveryId: string) {
	const { deliveries } = cols(ctx);
	return deliveries?.updateIf(deliveryId, { where: { status: "failed" }, set: { status: "pending", attempts: 0, nextAt: new Date().toISOString() } });
}
