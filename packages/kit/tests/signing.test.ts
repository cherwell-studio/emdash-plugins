import { afterEach, describe, expect, it, vi } from "vitest";

import { budgeted } from "../src/budget";
import { signLink, signValue, verifyLink, verifyValue } from "../src/signing";
import { kitContext } from "./helpers";

const T0 = Date.UTC(2026, 5, 1, 12, 0, 0);
afterEach(() => vi.useRealTimers());

describe("signed links", () => {
	it("round-trips a subject for its purpose until it expires", async () => {
		vi.useFakeTimers({ now: T0, toFake: ["Date"] });
		const t = kitContext();
		const link = await signLink(budgeted(t.ctx, "a"), "privacy", "Sam@Example.com", 600);
		expect(link).toMatch(/^privacy\.[A-Za-z0-9_-]+\.\d+\.[0-9a-f]{32}$/);
		expect(link.split(".")[2]).toBe(String(T0 / 1000 + 600));
		expect(await verifyLink(budgeted(t.ctx, "b"), "privacy", link)).toBe("Sam@Example.com");
		vi.setSystemTime(T0 + 600_000);
		expect(await verifyLink(budgeted(t.ctx, "c"), "privacy", link)).toBe("Sam@Example.com");
		vi.setSystemTime(T0 + 601_000);
		expect(await verifyLink(budgeted(t.ctx, "d"), "privacy", link)).toBeNull();
	});

	it("uses a 10-minute default lifetime and handles non-ASCII subjects", async () => {
		vi.useFakeTimers({ now: T0, toFake: ["Date"] });
		const t = kitContext();
		const link = await signLink(t.ctx, "export", "Zoë — café ☕");
		expect(link.split(".")[2]).toBe(String(T0 / 1000 + 600));
		expect(await verifyLink(t.ctx, "export", link)).toBe("Zoë — café ☕");
	});

	it("refuses another purpose, tampering, and junk", async () => {
		const t = kitContext();
		const link = await signLink(t.ctx, "privacy", "sam@example.com");
		const [p, s, e, sig] = link.split(".") as [string, string, string, string];
		expect(await verifyLink(t.ctx, "export", link)).toBeNull();
		expect(await verifyLink(t.ctx, "export", `export.${s}.${e}.${sig}`)).toBeNull();
		expect(await verifyLink(t.ctx, "privacy", `${p}.${btoa("eve@example.com").replace(/=+$/, "")}.${e}.${sig}`)).toBeNull();
		expect(await verifyLink(t.ctx, "privacy", `${p}.${s}.${Number(e) + 9999}.${sig}`)).toBeNull();
		const flipped = `${sig.slice(0, -1)}${sig.endsWith("0") ? "1" : "0"}`;
		expect(await verifyLink(t.ctx, "privacy", `${p}.${s}.${e}.${flipped}`)).toBeNull();
		expect(await verifyLink(t.ctx, "privacy", `${p}.${s}.${e}`)).toBeNull();
		expect(await verifyLink(t.ctx, "privacy", `${p}.${s}.${e}.${sig}.extra`)).toBeNull();
		expect(await verifyLink(t.ctx, "privacy", `${p}.${s}.abc.${sig}`)).toBeNull();
		expect(await verifyLink(t.ctx, "privacy", `${p}.${s}..${sig}`)).toBeNull();
		for (const v of [undefined, null, 42, {}, ""]) expect(await verifyLink(t.ctx, "privacy", v)).toBeNull();
	});

	it("works for a purpose with dots in it", async () => {
		const t = kitContext();
		const link = await signLink(t.ctx, "export.csv", "subscribers");
		expect(await verifyLink(t.ctx, "export.csv", link)).toBe("subscribers");
		expect(await verifyLink(t.ctx, "csv", link)).toBeNull();
		expect(await verifyLink(t.ctx, "export", link)).toBeNull();
	});

	it("returns null for a correctly signed subject that isn't base64", async () => {
		const t = kitContext();
		const { hmacSha256 } = await import("../src/crypto");
		const key = (await t.kv.get<string>("kit:signingKey")) ?? (await signLink(t.ctx, "x", "y"), await t.kv.get<string>("kit:signingKey"));
		const exp = Math.floor(Date.now() / 1000) + 60;
		const body = `p.%%%.${exp}`;
		const forged = `${body}.${(await hmacSha256(key!, body)).slice(0, 32)}`;
		expect(await verifyLink(t.ctx, "p", forged)).toBeNull();
	});

	it("rejects links signed by another install", async () => {
		const a = kitContext();
		const b = kitContext();
		const link = await signLink(a.ctx, "privacy", "x");
		expect(await verifyLink(b.ctx, "privacy", link)).toBeNull();
	});
});

describe("the signing key", () => {
	it("is created once, kept in KV, and read once per invocation", async () => {
		const t = kitContext();
		const ctx = budgeted(t.ctx, "batch");
		t.calls.reset();
		for (let i = 0; i < 5; i++) await signLink(ctx, "unsub", `u${i}`);
		expect(t.calls.log).toEqual(["kv.get", "kv.compareAndSet"]);
		const key = await t.kv.get<string>("kit:signingKey");
		expect(key).toMatch(/^[A-Za-z0-9_-]{43}$/);
		t.calls.reset();
		await signLink(budgeted(t.ctx, "next"), "unsub", "u");
		expect(t.calls.log).toEqual(["kv.get"]);
	});

	it("uses the winner's key when two invocations race to create it", async () => {
		const t = kitContext();
		const realGet = t.kv.get.bind(t.kv);
		let first = true;
		// Both invocations read "no key" before either writes.
		t.ctx.kv.get = async (k: string) => {
			if (k === "kit:signingKey" && first) {
				first = false;
				const a = budgeted(t.ctx, "a");
				await signLink(a, "p", "s");
				return null;
			}
			return realGet(k);
		};
		const linkB = await signLink(budgeted(t.ctx, "b"), "p", "s");
		t.ctx.kv.get = realGet;
		const stored = await t.kv.get<string>("kit:signingKey");
		expect(t.kv.rows.get("kit:signingKey")!.revision).toBe(1);
		expect(await verifyLink(budgeted(t.ctx, "c"), "p", linkB)).toBe("s");
		expect(stored).toBeTruthy();
	});
});

describe("signed values", () => {
	it("verifies its own signature for the same purpose and value only", async () => {
		const t = kitContext();
		const sig = await signValue(t.ctx, "unsub", "sub_1");
		expect(sig).toMatch(/^[0-9a-f]{32}$/);
		expect(await verifyValue(t.ctx, "unsub", "sub_1", sig)).toBe(true);
		expect(await verifyValue(t.ctx, "unsub", "sub_2", sig)).toBe(false);
		expect(await verifyValue(t.ctx, "other", "sub_1", sig)).toBe(false);
		expect(await verifyValue(t.ctx, "unsub", "sub_1", sig.toUpperCase())).toBe(false);
		expect(await verifyValue(t.ctx, "unsub", "sub_1", undefined)).toBe(false);
		expect(await verifyValue(t.ctx, "unsub", "sub_1", 123)).toBe(false);
	});

	it("signs with its own key when it lost the race but the winner's key has gone", async () => {
		const t = kitContext();
		t.ctx.kv.get = async () => null;
		t.ctx.kv.compareAndSet = async () => ({ applied: false });
		const link = await signLink(budgeted(t.ctx, "a"), "p", "s");
		expect(link).toBeTruthy();
		expect(t.kv.keys()).toEqual([]);
	});
});
