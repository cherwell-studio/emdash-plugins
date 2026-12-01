import { describe, expect, it } from "vitest";
import { z } from "zod";

import { budgetOf, budgeted } from "../src/budget";
import { safeEqual, sha256, token } from "../src/crypto";
import { parseCsv, toCsv } from "../src/csv";
import { erasePersonal, fieldDefs, fieldInputs, fromForm, validateFields } from "../src/fields";
import { isHuman } from "../src/guard";
import { money, translator } from "../src/i18n";
import { migrate } from "../src/migrate";
import { loadSettings } from "../src/settings";
import { parse } from "../src/result";
import { sign } from "../src/webhooks";

function fakeCtx() {
	const kv = new Map<string, unknown>();
	return {
		kv: {
			get: async (k: string) => kv.get(k) ?? null,
			set: async (k: string, v: unknown) => void kv.set(k, v),
			delete: async (k: string) => kv.delete(k),
			list: async () => [...kv].map(([key, value]) => ({ key, value })),
		},
		storage: { things: { get: async () => null, put: async () => {} } },
		log: { warn: () => {}, info: () => {}, error: () => {} },
		site: { url: "https://example.com", name: "Example", locale: "en" },
		_kv: kv,
	} as never;
}

describe("call budget", () => {
	it("counts host calls across storage collections and kv, and records the first overrun", async () => {
		const raw = fakeCtx() as any;
		const ctx = budgeted(raw, "test", 3) as any;
		await ctx.kv.get("a");
		await ctx.storage.things.get("x");
		expect(budgetOf(ctx).remaining()).toBe(1);
		expect(budgetOf(ctx).fits(1)).toBe(false);
		await ctx.kv.get("b");
		await ctx.kv.get("c");
		await new Promise((r) => setTimeout(r, 0));
		expect(raw._kv.get("kit:over:test")).toMatchObject({ used: 4 });
	});
});

describe("csv", () => {
	it("round-trips quotes, commas and newlines, strips a BOM, and defuses formulas", () => {
		const rows = [{ name: 'The "Crown", Bloxham', note: "line one\nline two", danger: "=HYPERLINK(1)" }];
		const out = toCsv(["name", "note", "danger"], rows);
		expect(out).toContain("'=HYPERLINK(1)");
		expect(parseCsv(`﻿${out}`)).toEqual([{ ...rows[0], danger: "'=HYPERLINK(1)" }]);
	});
});

describe("i18n", () => {
	it("falls back from region to language to English, and fills placeholders", () => {
		const t = translator({ en: { hi: "Hello {name}", bye: "Bye" }, fr: { hi: "Bonjour {name}" } }, "fr-CA");
		expect(t("hi", { name: "Sam" })).toBe("Bonjour Sam");
		expect(t("bye")).toBe("Bye");
		expect(t("missing")).toBe("missing");
		expect(money(1234, "GBP")).toBe("£12.34");
		const p = translator({ en: { clicks: "{n} click|{n} clicks" } }, "en-GB");
		expect([p("clicks", { n: 1 }), p("clicks", { n: 0 }), p("clicks", { n: 3 })]).toEqual(["1 click", "0 clicks", "3 clicks"]);
	});
});

describe("custom fields", () => {
	const defs = fieldDefs(
		JSON.stringify([
			{ key: "vat", label: "VAT number", type: "text", required: true },
			{ key: "sector", label: "Sector", type: "select", options: ["Retail", "Food"] },
			{ key: "tags", label: "Tags", type: "multiselect", options: ["a", "b"] },
			{ key: "dob", label: "Birthday", type: "date", personal: true },
			{ key: "bad key", label: "x", type: "text" },
		]),
	);

	it("drops invalid definitions and validates values by type", () => {
		expect(defs.map((d) => d.key)).toEqual(["vat", "sector", "tags", "dob"]);
		expect(validateFields(defs, { sector: "Toys", tags: "a, b", dob: "1990-02-30x" })).toEqual({
			values: { tags: ["a", "b"] },
			errors: { vat: "required", sector: "invalid", dob: "invalid" },
		});
	});

	it("builds form inputs, reads them back, and erases personal ones", () => {
		expect(fieldInputs(defs).map((b) => b.type)).toEqual(["text_input", "select", "checkbox", "date_input"]);
		expect(fromForm({ cf_vat: "GB1", name: "x" })).toEqual({ vat: "GB1" });
		expect(erasePersonal(defs, { vat: "GB1", dob: "1990-01-01" })).toEqual({ vat: "GB1" });
	});
});

describe("crypto and guards", () => {
	it("compares in constant time without an early length exit", async () => {
		expect(safeEqual("abc", "abc")).toBe(true);
		expect(safeEqual("abc", "abd")).toBe(false);
		expect(safeEqual("abc", "abcd")).toBe(false);
		expect(safeEqual("", "")).toBe(true);
		expect(safeEqual(undefined, "x")).toBe(false);
		expect(await sha256("a")).toHaveLength(64);
		expect(token()).toMatch(/^[A-Za-z0-9_-]{32}$/);
	});

	it("signs webhooks as t=…,v1=hmac", async () => {
		expect(await sign("s3cret", '{"a":1}', 1700000000)).toMatch(/^t=1700000000,v1=[0-9a-f]{64}$/);
	});

	it("tells people from bots, previews and prefetches", () => {
		const meta = (ua: string | null) => ({ ip: "1.2.3.4", userAgent: ua, referer: null, geo: null });
		expect(isHuman(meta("Mozilla/5.0 (Macintosh) Safari/605"))).toBe(true);
		expect(isHuman(meta("Slackbot-LinkExpanding 1.0"))).toBe(false);
		expect(isHuman(meta(null))).toBe(false);
		expect(isHuman(meta("Mozilla/5.0 Chrome/130"), { "sec-purpose": "prefetch;prerender" })).toBe(false);
	});

	it("returns field-level codes for invalid input", () => {
		expect(parse(z.object({ email: z.string().email() }), { email: "x" })).toEqual({ ok: false, error: "INVALID_INPUT", fields: { email: "invalid_format" } });
	});
});

describe("migrations", () => {
	it("runs one step per call, waits for unfinished steps, and records the version", async () => {
		const ctx = fakeCtx() as any;
		let calls = 0;
		const steps = [async () => true, async () => ++calls >= 2];
		expect(await migrate(ctx, steps)).toEqual({ version: 1, done: false });
		expect(await migrate(ctx, steps)).toEqual({ version: 1, done: false });
		expect(await migrate(ctx, steps)).toEqual({ version: 2, done: true });
		expect(await migrate(ctx, steps)).toEqual({ version: 2, done: true });
	});
});

describe("settings", () => {
	it("survives an undecodable setting by reading declared keys one by one", async () => {
		const store: Record<string, unknown> = { plans: "gold", termMonths: "6" };
		const ctx = {
			settings: {
				list: async () => {
					throw new Error("Encrypted plugin setting is not declared as a secret");
				},
				get: async (k: string) => store[k] ?? null,
			},
			log: { warn: () => {} },
		} as never;
		expect(await loadSettings(ctx, { plans: "standard", termMonths: 12, missing: "x" })).toEqual({ plans: "gold", termMonths: 6, missing: "x" });
	});
});
