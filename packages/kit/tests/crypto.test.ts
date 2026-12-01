import { createHash, createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import { hex, hmacSha256, id, safeEqual, sha256, token } from "../src/crypto";

describe("hashing", () => {
	it("matches Node's SHA-256 and HMAC-SHA256", async () => {
		expect(await sha256("a")).toBe(createHash("sha256").update("a").digest("hex"));
		expect(await sha256("Zoë ☕")).toBe(createHash("sha256").update("Zoë ☕").digest("hex"));
		expect(await hmacSha256("key", "data")).toBe(createHmac("sha256", "key").update("data").digest("hex"));
	});

	it("hex-encodes bytes with leading zeros", () => {
		expect(hex(new Uint8Array([0, 1, 15, 16, 255]))).toBe("00010f10ff");
		expect(hex(new Uint8Array([171, 205]).buffer)).toBe("abcd");
		expect(hex(new Uint8Array())).toBe("");
	});
});

describe("safeEqual", () => {
	it("is true only for identical strings", () => {
		expect(safeEqual("abc", "abc")).toBe(true);
		expect(safeEqual("", "")).toBe(true);
		expect(safeEqual("abc", "abd")).toBe(false);
		expect(safeEqual("abc", "ABC")).toBe(false);
		expect(safeEqual("café", "cafe")).toBe(false);
		expect(safeEqual("☕", "☕")).toBe(true);
	});

	it("refuses different lengths, including prefixes and repeats that would match when wrapped", () => {
		expect(safeEqual("abc", "abcd")).toBe(false);
		expect(safeEqual("abcd", "abc")).toBe(false);
		expect(safeEqual("ab", "abab")).toBe(false);
		expect(safeEqual("", "a")).toBe(false);
		expect(safeEqual("a", "")).toBe(false);
	});

	it("refuses anything that isn't a string", () => {
		expect(safeEqual(undefined, "x")).toBe(false);
		expect(safeEqual("x", null)).toBe(false);
		expect(safeEqual(null, null)).toBe(false);
		expect(safeEqual(1 as never, 1 as never)).toBe(false);
	});
});

describe("token and id", () => {
	it("makes URL-safe random tokens of the given entropy", () => {
		expect(token()).toMatch(/^[A-Za-z0-9_-]{32}$/);
		expect(token(32)).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(token(1)).toMatch(/^[A-Za-z0-9_-]{2}$/);
		const many = new Set(Array.from({ length: 200 }, () => token(8)));
		expect(many.size).toBe(200);
		// Enough draws to see the URL-safe replacements (+ and /) in use.
		expect(Array.from({ length: 200 }, () => token(48)).join("")).toMatch(/[-_]/);
	});

	it("makes prefixed ids with 20 hex characters", () => {
		expect(id("aud")).toMatch(/^aud_[0-9a-f]{20}$/);
		expect(id("x")).not.toBe(id("x"));
	});
});
