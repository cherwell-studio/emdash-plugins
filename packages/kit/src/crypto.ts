/** Web Crypto helpers that run in a sandbox isolate. */

const enc = new TextEncoder();

export const hex = (bytes: ArrayBuffer | Uint8Array) =>
	[...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function sha256(text: string): Promise<string> {
	return hex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}

export async function hmacSha256(key: string, data: string): Promise<string> {
	const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	return hex(await crypto.subtle.sign("HMAC", k, enc.encode(data)));
}

/** Constant-time comparison that doesn't leak length through an early return. */
export function safeEqual(a: string | null | undefined, b: string | null | undefined): boolean {
	if (typeof a !== "string" || typeof b !== "string") return false;
	const len = Math.max(a.length, b.length, 1);
	let diff = a.length ^ b.length;
	for (let i = 0; i < len; i++) diff |= (a.charCodeAt(i % (a.length || 1)) || 0) ^ (b.charCodeAt(i % (b.length || 1)) || 0);
	return diff === 0;
}

/** URL-safe random token with `bytes` of entropy. */
export function token(bytes = 24): string {
	const b = crypto.getRandomValues(new Uint8Array(bytes));
	let s = "";
	for (const x of b) s += String.fromCharCode(x);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export const id = (prefix: string) => `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
