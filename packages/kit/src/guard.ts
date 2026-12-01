import type { PluginContext } from "emdash/plugin";

import { budgetOf } from "./budget";
import { safeEqual, sha256 } from "./crypto";

/**
 * Public-route protection: fixed-window rate limits in KV (keys hashed, so
 * no address or IP is stored in clear), an optional Cloudflare Turnstile
 * check, a honeypot, and bot/prefetch detection for counters.
 */

export interface RequestMeta {
	ip: string | null;
	userAgent: string | null;
	referer: string | null;
	geo: { country: string | null } | null;
}

export const metaOf = (routeCtx: { requestMeta?: unknown }): RequestMeta =>
	(routeCtx.requestMeta as RequestMeta | undefined) ?? { ip: null, userAgent: null, referer: null, geo: null };

/**
 * The storage collection rate-limit buckets live in, when a plugin declares it:
 *
 *   "rate_limits": { "indexes": ["expiresAt"] }
 *
 * One row per bucket and subject, reused every window, so rows don't pile up as time passes, and a sweep
 * removes up to 100 expired rows in two host calls (`query` + `deleteMany`). Plugins that don't declare it
 * fall back to one KV key per bucket, subject and window, which only a slow key-by-key sweep can clear.
 */
export const RATE_LIMITS = "rate_limits";

interface Bucket {
	slot: number;
	count: number;
	/** When the window ends (ms since the epoch): after this the row can go. */
	expiresAt: number;
}

type Store = {
	get(id: string): Promise<unknown>;
	put(id: string, data: unknown): Promise<void>;
	query(o: { where: Record<string, unknown>; limit: number }): Promise<{ items: Array<{ id: string }>; hasMore: boolean }>;
	deleteMany(ids: string[]): Promise<number>;
};
const storeOf = (ctx: PluginContext): Store | undefined => (ctx.storage as Record<string, Store | undefined> | undefined)?.[RATE_LIMITS];

/**
 * Count one hit in a window; false when over the limit. Costs two host
 * calls (one when already over the limit). Approximate under contention by
 * design: a limiter, not a ledger. Subjects are hashed, never stored.
 */
export async function allow(ctx: PluginContext, bucket: string, subject: string | null | undefined, limit: number, windowSeconds: number): Promise<boolean> {
	if (!subject) return true;
	const now = Date.now();
	const slot = Math.floor(now / 1000 / windowSeconds);
	const hash = (await sha256(`${bucket}:${subject}`)).slice(0, 24);
	const store = storeOf(ctx);
	if (store) {
		const id = `${bucket}:${windowSeconds}:${hash}`;
		const row = (await store.get(id)) as Bucket | null;
		const count = row && row.slot === slot ? row.count : 0;
		if (count >= limit) return false;
		await store.put(id, { slot, count: count + 1, expiresAt: (slot + 1) * windowSeconds * 1000 } satisfies Bucket);
		return true;
	}
	const key = `kit:rl:${bucket}:${windowSeconds}:${hash}:${slot}`;
	const cur = (await ctx.kv.get<number>(key)) ?? 0;
	if (cur >= limit) return false;
	await ctx.kv.set(key, cur + 1);
	return true;
}

/**
 * Remove expired rate-limit buckets. With the `rate_limits` collection, each round of two host calls removes
 * up to 100 rows, for up to `rounds` rounds while the call budget allows. Then (and without the collection)
 * KV buckets whose window ended more than a day ago go one call each, up to `maxKv` (0 skips the KV pass,
 * including its `kv.list`).
 * Run it from a frequent cron (every few minutes or hourly) so a busy site keeps up.
 */
export async function sweepRateLimits(ctx: PluginContext, maxKv = 20, rounds = 5): Promise<number> {
	let removed = 0;
	const store = storeOf(ctx);
	if (store) {
		const budget = budgetOf(ctx);
		for (let i = 0; i < rounds && budget.fits(2); i++) {
			const page = await store.query({ where: { expiresAt: { lt: Date.now() } }, limit: 100 });
			if (!page.items.length) break;
			removed += await store.deleteMany(page.items.map((r) => r.id));
			if (!page.hasMore) break;
		}
	}
	// maxKv 0: the collection only. A minute cron then spends just its storage calls, and a slower one
	// (with maxKv > 0) clears KV keys left from before the collection was declared.
	const budget = budgetOf(ctx);
	if (maxKv <= 0 || !budget.fits(2)) return removed;
	const rows = await ctx.kv.list("kit:rl:");
	const now = Math.floor(Date.now() / 1000);
	let kvRemoved = 0;
	for (const r of rows) {
		if (kvRemoved >= maxKv || !budget.fits(1)) break;
		const parts = r.key.split(":");
		const slot = Number(parts.at(-1));
		const windowSeconds = Number(parts.at(-3));
		// A bucket is stale once its window ended more than a day ago.
		if (Number.isFinite(slot) && Number.isFinite(windowSeconds) && (slot + 1) * windowSeconds < now - 86_400) {
			await ctx.kv.delete(r.key);
			kvRemoved++;
		}
	}
	return removed + kvRemoved;
}

/** A filled honeypot field means a bot. */
export const honeypot = (input: Record<string, unknown>, field = "website") => typeof input[field] === "string" && input[field] !== "";

/**
 * Verify a Turnstile token when a secret is configured; without one, pass.
 * Needs `challenges.cloudflare.com` in allowedHosts. `options.secret` skips the settings read;
 * `options.setting` names a different setting.
 */
export async function turnstile(ctx: PluginContext, tokenValue: unknown, ip: string | null, options: { secret?: string | null; setting?: string } = {}): Promise<boolean> {
	// A plugin that has already loaded its settings can pass the secret and save a host call.
	const secretKey = options.secret !== undefined ? options.secret : await ctx.settings.get<string>(options.setting ?? "turnstileSecret");
	if (!secretKey) return true;
	// Turnstile tokens are at most 2,048 characters; anything longer is refused without a round trip.
	if (typeof tokenValue !== "string" || !tokenValue || tokenValue.length > 2048 || !ctx.http) return false;
	const body = new URLSearchParams({ secret: secretKey, response: tokenValue, ...(ip ? { remoteip: ip } : {}) });
	try {
		const res = await ctx.http.fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body });
		const data = (await res.json()) as { success?: boolean };
		return data.success === true;
	} catch {
		return false;
	}
}

const BOT = /bot|crawl|spider|slurp|facebookexternalhit|whatsapp|slack|discord|telegram|twitter|linkedin|preview|embedly|bingpreview|headless|lighthouse|monitor|curl|wget|python-requests|go-http|scanner|safelinks|proofpoint|mimecast|barracuda/i;

/** A visit a person made, not a bot, scanner, preview or prefetch. */
export function isHuman(meta: RequestMeta, headers: Record<string, string> = {}): boolean {
	const purpose = (headers["sec-purpose"] ?? headers.purpose ?? "").toLowerCase();
	if (purpose.includes("prefetch") || purpose.includes("prerender")) return false;
	if (!meta.userAgent) return false;
	return !BOT.test(meta.userAgent);
}

/** Check a shared server key (for site-to-plugin calls) in constant time. */
export async function serverKeyOk(ctx: PluginContext, given: string | undefined, setting = "serverKey"): Promise<boolean> {
	const key = await ctx.settings.get<string>(setting);
	return !!key && safeEqual(key, given ?? "");
}
