/**
 * A member pass: a short-lived, signed statement from the CRM of who the
 * caller is in one organisation. Other plugins can't read CRM storage, so a
 * portal plugin that shares the key verifies this instead of asking.
 *
 *   base64url(JSON payload) + "." + base64url(HMAC-SHA256(payload, key))
 *
 * Web Crypto only, so it runs in a sandbox isolate.
 */

export interface MemberPass {
	/** Always "crm-member": a pass made for one purpose can't be replayed for another. */
	aud: "crm-member";
	/** Format version. */
	v: 1;
	/** Caller's email, as EmDash authenticated it. */
	sub: string;
	org: string;
	orgName: string;
	role: string;
	perms: string[];
	/** Active plan per scope ("" when scopes aren't used). */
	plans: Record<string, string>;
	/** Content entries the organisation runs, as "collection:id". */
	entries: string[];
	/** Who gets notifications for those entries (e.g. enquiries). */
	notify: string[];
	/** Issued and expiry times, seconds since epoch. */
	iat: number;
	exp: number;
}

const enc = new TextEncoder();

function b64url(bytes: Uint8Array): string {
	let s = "";
	for (const b of bytes) s += String.fromCharCode(b);
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromB64url(s: string): Uint8Array {
	const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
	return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function hmac(key: string, data: string): Promise<Uint8Array> {
	const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
	return new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(data)));
}

export async function signPass(pass: MemberPass, key: string): Promise<string> {
	const body = b64url(enc.encode(JSON.stringify(pass)));
	return `${body}.${b64url(await hmac(key, body))}`;
}

/** The pass, or null when the signature, shape or expiry is wrong. */
export async function verifyPass(token: string, key: string, now = Date.now()): Promise<MemberPass | null> {
	if (!key || typeof token !== "string") return null;
	const [body, sig] = token.split(".");
	if (!body || !sig) return null;
	const expected = await hmac(key, body);
	const given = fromB64url(sig);
	if (given.length !== expected.length) return null;
	let diff = 0;
	for (let i = 0; i < given.length; i++) diff |= given[i]! ^ expected[i]!;
	if (diff !== 0) return null;
	try {
		const pass = JSON.parse(new TextDecoder().decode(fromB64url(body))) as MemberPass;
		if (pass.aud !== "crm-member" || typeof pass.exp !== "number" || pass.exp * 1000 < now) return null;
		return pass;
	} catch {
		return null;
	}
}
