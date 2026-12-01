import { describe, expect, it } from "vitest";

import { json, list, loadSettings } from "../src/settings";
import { kitContext } from "./helpers";

const DEFAULTS = { plans: "standard", termMonths: 12, ratio: 0.5, enabled: false, auditDays: 365, extra: { a: 1 } as unknown };

describe("loadSettings", () => {
	it("reads every setting in one call and fills in defaults", async () => {
		const t = kitContext({ settings: { plans: "gold", termMonths: 6, enabled: true, unknown: "x" } });
		t.calls.reset();
		expect(await loadSettings(t.ctx, DEFAULTS)).toEqual({ ...DEFAULTS, plans: "gold", termMonths: 6, enabled: true });
		expect(t.calls.log).toEqual(["settings.list"]);
	});

	it("strips a settings: prefix from keys", async () => {
		const t = kitContext({ settings: { "settings:plans": "gold" } });
		expect((await loadSettings(t.ctx, DEFAULTS)).plans).toBe("gold");
	});

	it("coerces numeric strings, and keeps the default for blanks and non-numbers", async () => {
		const read = (v: unknown) => loadSettings(kitContext({ settings: { termMonths: v } }).ctx, DEFAULTS).then((s) => s.termMonths);
		expect(await read("6")).toBe(6);
		expect(await read(" 7 ")).toBe(7);
		expect(await read("1e2")).toBe(100);
		expect(await read(3)).toBe(3);
		for (const v of ["", "   ", "abc", "Infinity", true, false, [], [5], {}, null]) expect(await read(v), JSON.stringify(v)).toBe(12);
	});

	it("reads booleans as true, 1, \"true\", \"1\", \"on\" or \"yes\"; anything else is false", async () => {
		const read = (v: unknown) => loadSettings(kitContext({ settings: { enabled: v } }).ctx, DEFAULTS).then((s) => s.enabled);
		for (const v of [true, 1, "true", "TRUE", "1", "on", "yes", " yes "]) expect(await read(v), String(v)).toBe(true);
		for (const v of [false, 0, "false", "0", "off", "no", "nope", 2]) expect(await read(v), String(v)).toBe(false);
		const on = (v: unknown) => loadSettings(kitContext({ settings: { enabled: v } }).ctx, { enabled: true }).then((s) => s.enabled);
		expect(await on("")).toBe(true);
		expect(await on(null)).toBe(true);
	});

	it("turns numbers and booleans into strings for string settings, and leaves objects alone", async () => {
		const t = kitContext({ settings: { plans: 5, extra: { b: 2 } } });
		const s = await loadSettings(t.ctx, DEFAULTS);
		expect(s.plans).toBe("5");
		expect(s.extra).toEqual({ b: 2 });
		expect((await loadSettings(kitContext({ settings: { plans: false } }).ctx, DEFAULTS)).plans).toBe("false");
	});

	it("clamps numbers into optional bounds, and keeps the default for non-numbers", async () => {
		const read = (v: unknown, bounds?: Record<string, { min?: number; max?: number }>) => loadSettings(kitContext({ settings: { auditDays: v } }).ctx, DEFAULTS, bounds).then((s) => s.auditDays);
		const b = { auditDays: { min: 1, max: 3650 } };
		expect(await read(0, b)).toBe(1);
		expect(await read(-5, b)).toBe(1);
		expect(await read("99999", b)).toBe(3650);
		expect(await read(30, b)).toBe(30);
		expect(await read("abc", b)).toBe(365);
		expect(await read(99999, { auditDays: { min: 1 } })).toBe(99999);
		expect(await read(-1, { auditDays: { max: 10 } })).toBe(-1);
		expect(await read(-1, { auditDays: { min: Number.NaN, max: Number.NaN } })).toBe(-1);
		// No bounds, no clamping; bounds for other keys don't apply.
		expect(await read(-1)).toBe(-1);
		expect(await read(-1, { termMonths: { min: 1 } })).toBe(-1);
	});

	it("survives an undecodable setting by reading declared keys one by one", async () => {
		const t = kitContext({ settings: { plans: "gold", termMonths: "6", enabled: "on" } });
		t.ctx.settings.list = async () => {
			throw new Error("Encrypted plugin setting is not declared as a secret");
		};
		const realGet = t.ctx.settings.get;
		t.ctx.settings.get = async (k: string) => {
			if (k === "ratio") throw new Error("undecodable");
			return realGet(k);
		};
		expect(await loadSettings(t.ctx, { ...DEFAULTS, missing: "x" })).toEqual({ ...DEFAULTS, plans: "gold", termMonths: 6, enabled: true, missing: "x" });
		expect(t.logs).toContainEqual(expect.objectContaining({ level: "warn" }));
	});
});

describe("list", () => {
	it("splits on commas, trims, and drops blanks", () => {
		expect(list("a, b ,c")).toEqual(["a", "b", "c"]);
		expect(list(" , a,,")).toEqual(["a"]);
		expect(list(null)).toEqual([]);
		expect(list(undefined)).toEqual([]);
		expect(list(5)).toEqual(["5"]);
	});
});

describe("json", () => {
	it("parses a JSON setting or falls back", () => {
		expect(json('{"a":1}', {})).toEqual({ a: 1 });
		expect(json("[1,2]", [])).toEqual([1, 2]);
		expect(json("{bad", { d: 1 })).toEqual({ d: 1 });
		expect(json("   ", [])).toEqual([]);
		expect(json(null, "x")).toBe("x");
		expect(json({ a: 1 }, "x")).toBe("x");
	});
});
