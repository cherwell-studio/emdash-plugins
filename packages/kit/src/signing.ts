import type { PluginContext } from "emdash/plugin";

import { hmacSha256, safeEqual, token } from "./crypto";

/**
 * Short-lived signed links, for things an admin opens with a plain link
 * (CSV downloads, QR images) where the browser can't send EmDash's CSRF
 * header. The key is generated per install and kept in KV.
 */

const KEY = "kit:signingKey";

/** Per invocation, so signing many links (a batch of emails) reads the key once. */
const memo = new WeakMap<object, string>();

async function signingKey(ctx: PluginContext): Promise<string> {
	const remembered = memo.get(ctx.kv);
	if (remembered) return remembered;
	let key = await ctx.kv.get<string>(KEY);
	if (!key) {
		const fresh = token(32);
		const res = await ctx.kv.compareAndSet(KEY, null, fresh);
		key = res.applied ? fresh : ((await ctx.kv.get<string>(KEY)) ?? fresh);
	}
	memo.set(ctx.kv, key);
	return key;
}

const b64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)));

/** `purpose.subject.expiry.signature` (subject base64url), valid for `ttlSeconds`. */
export async function signLink(ctx: PluginContext, purpose: string, subject: string, ttlSeconds = 600): Promise<string> {
	const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
	const body = `${purpose}.${b64(subject)}.${exp}`;
	return `${body}.${(await hmacSha256(await signingKey(ctx), body)).slice(0, 32)}`;
}

/** The subject when the link is valid for this purpose, else null. */
export async function verifyLink(ctx: PluginContext, purpose: string, value: unknown): Promise<string | null> {
	if (typeof value !== "string") return null;
	// Split from the right: the subject is base64url and the expiry and signature have no dots, but a
	// purpose may ("export.csv").
	const parts = value.split(".");
	if (parts.length < 4) return null;
	const [subject, exp, sig] = parts.slice(-3) as [string, string, string];
	const p = parts.slice(0, -3).join(".");
	if (p !== purpose || !/^\d+$/.test(exp) || Number(exp) < Date.now() / 1000) return null;
	const expected = (await hmacSha256(await signingKey(ctx), `${p}.${subject}.${exp}`)).slice(0, 32);
	if (!safeEqual(expected, sig)) return null;
	try {
		return unb64(subject);
	} catch {
		return null;
	}
}

/**
 * A signature for a value that never expires (e.g. an unsubscribe link in
 * an email sent years ago). Rotating the install's signing key revokes all.
 */
export async function signValue(ctx: PluginContext, purpose: string, value: string): Promise<string> {
	return (await hmacSha256(await signingKey(ctx), `${purpose}:${value}`)).slice(0, 32);
}

export async function verifyValue(ctx: PluginContext, purpose: string, value: string, signature: unknown): Promise<boolean> {
	return typeof signature === "string" && safeEqual(await signValue(ctx, purpose, value), signature);
}
