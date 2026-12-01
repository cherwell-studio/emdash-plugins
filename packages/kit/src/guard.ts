import type { PluginContext } from "emdash/plugin";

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
 * Count one hit in a window; false when over the limit. Costs two host
 * calls (or one when the bucket is new and under the limit). Approximate
 * under contention by design: a limiter, not a ledger.
 */
export async function allow(ctx: PluginContext, bucket: string, subject: string | null | undefined, limit: number, windowSeconds: number): Promise<boolean> {
	if (!subject) return true;
	const slot = Math.floor(Date.now() / 1000 / windowSeconds);
	const key = `kit:rl:${bucket}:${windowSeconds}:${(await sha256(`${bucket}:${subject}`)).slice(0, 24)}:${slot}`;
	const cur = (await ctx.kv.get<number>(key)) ?? 0;
	if (cur >= limit) return false;
	await ctx.kv.set(key, cur + 1);
	return true;
}

/** Remove expired rate-limit buckets; call from a daily cron with a small batch. */
export async function sweepRateLimits(ctx: PluginContext, max = 20) {
	const rows = await ctx.kv.list("kit:rl:");
	const now = Math.floor(Date.now() / 1000);
	let removed = 0;
	for (const r of rows) {
		if (removed >= max) break;
		const parts = r.key.split(":");
		const slot = Number(parts.at(-1));
		const windowSeconds = Number(parts.at(-3));
		// A bucket is stale once its window ended more than a day ago.
		if (Number.isFinite(slot) && Number.isFinite(windowSeconds) && (slot + 1) * windowSeconds < now - 86_400) {
			await ctx.kv.delete(r.key);
			removed++;
		}
	}
	return removed;
}

/** A filled honeypot field means a bot. */
export const honeypot = (input: Record<string, unknown>, field = "website") => typeof input[field] === "string" && input[field] !== "";

/**
 * Verify a Turnstile token when a secret is configured; without one, pass.
 * Needs `challenges.cloudflare.com` in allowedHosts.
 */
export async function turnstile(ctx: PluginContext, tokenValue: unknown, ip: string | null): Promise<boolean> {
	const secretKey = await ctx.settings.get<string>("turnstileSecret");
	if (!secretKey) return true;
	if (typeof tokenValue !== "string" || !tokenValue || !ctx.http) return false;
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
