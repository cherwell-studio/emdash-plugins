import { createTestContext } from "@cherwell/emdash-kit/testing";
import { describe, expect, it, vi } from "vitest";

import { DEFAULT_BUDGET, budgetOf, budgeted, guard, setBudget } from "../src/budget";
import { kitContext, settle } from "./helpers";

describe("budgeted", () => {
	it("counts host calls across storage collections and kv, and records the first overrun", async () => {
		const t = createTestContext({ storage: { things: {} } });
		const ctx = budgeted(t.ctx, "test", 3) as any;
		await ctx.kv.get("a");
		await ctx.storage.things.get("x");
		expect(budgetOf(ctx).remaining()).toBe(1);
		expect(budgetOf(ctx).fits(1)).toBe(false);
		await ctx.kv.get("b");
		await ctx.kv.get("c");
		await settle();
		expect(await t.kv.get("kit:over:test")).toMatchObject({ used: 4 });
		expect(t.logs).toContainEqual(expect.objectContaining({ level: "warn", message: "Call budget exceeded" }));
	});

	it("records an overrun once, however far over it goes", async () => {
		const t = kitContext();
		const ctx = budgeted(t.ctx, "loop", 2) as any;
		for (let i = 0; i < 6; i++) await ctx.kv.get(`k${i}`);
		await settle();
		const sets = t.calls.log.filter((c) => c === "kv.set");
		expect(sets).toHaveLength(1);
		expect(t.logs.filter((l) => l.message === "Call budget exceeded")).toHaveLength(1);
		expect(budgetOf(ctx).used).toBe(6);
	});

	it("survives a failing overrun write", async () => {
		const t = kitContext();
		t.ctx.kv.set = vi.fn(async () => {
			throw new Error("kv down");
		});
		const ctx = budgeted(t.ctx, "x", 0) as any;
		await expect(ctx.kv.get("a")).resolves.toBeNull();
		await settle();
	});

	it("wraps every host area but passes everything else through untouched", async () => {
		const t = kitContext({ fetch: () => new Response("ok") });
		const ctx = budgeted(t.ctx, "areas") as any;
		await ctx.settings.get("a");
		await ctx.http.fetch("https://example.com");
		await ctx.email.send({ to: "a@example.com", subject: "s", text: "t" });
		await ctx.content.get("posts", "1");
		await ctx.cron.list();
		expect(budgetOf(ctx).used).toBe(5);
		// Not host areas: same objects, not counted.
		expect(ctx.log).toBe(t.ctx.log);
		expect(ctx.site).toBe(t.ctx.site);
		ctx.log.info("hi");
		expect(ctx.url("/x")).toBe("https://example.com/x");
		expect(budgetOf(ctx).used).toBe(5);
	});

	it("counts methods on nested storage collections, and leaves deeper objects and plain values alone", async () => {
		const t = kitContext();
		const ctx = budgeted(t.ctx, "nested") as any;
		await ctx.storage.audit.put("a", { at: "2026-01-01" });
		await ctx.storage.audit.query({ limit: 1 });
		expect(ctx.storage.audit.name).toBe("audit");
		expect(ctx.storage.audit.rows).toBe(t.storage.audit!.rows);
		expect(budgetOf(ctx).used).toBe(2);
	});

	it("doesn't count symbols or Object.prototype methods, and binds them to the real object", async () => {
		const real = new Map([["a", 1]]);
		const area = Object.assign(real, { lookup: async (k: string) => real.get(k) });
		const ctx = budgeted({ kv: area, log: console } as any, "sym") as any;
		expect([...ctx.kv]).toEqual([["a", 1]]);
		expect(ctx.kv.size).toBe(1);
		expect(Object.prototype.toString.call(ctx.kv)).toBe("[object Map]");
		// biome-ignore lint/suspicious/noPrototypeBuiltins: the point is calling an Object.prototype method through the budget proxy.
		expect(ctx.kv.hasOwnProperty("lookup")).toBe(true);
		expect(String(ctx.kv[Symbol.toStringTag])).toBe("Map");
		expect(budgetOf(ctx).used).toBe(0);
		expect(await ctx.kv.lookup("a")).toBe(1);
		expect(budgetOf(ctx).used).toBe(1);
	});

	it("runs getters against the real object, so private fields work", async () => {
		class Area {
			#n = 3;
			get n() {
				return this.#n;
			}
			async get() {
				return this.#n;
			}
		}
		const ctx = budgeted({ kv: new Area(), log: console } as any, "private") as any;
		expect(ctx.kv.n).toBe(3);
		expect(await ctx.kv.get()).toBe(3);
	});

	it("returns frozen properties as they are rather than break the Proxy invariant", async () => {
		const inner = Object.freeze({ get: async () => 1 });
		const storage = Object.freeze({ things: inner });
		const ctx = budgeted({ storage, kv: { set: async () => {} }, log: console } as any, "frozen") as any;
		expect(ctx.storage.things).toBe(inner);
		expect(await ctx.storage.things.get()).toBe(1);
	});

	it("skips host areas the context doesn't have", () => {
		const t = createTestContext({ email: false });
		const ctx = budgeted(t.ctx, "none") as any;
		expect(ctx.email).toBeUndefined();
		expect(ctx.http).toBeUndefined();
	});
});

describe("budgetOf", () => {
	it("is unlimited outside a budgeted context", () => {
		const b = budgetOf(kitContext().ctx);
		expect(b.used).toBe(0);
		expect(b.limit).toBe(Number.MAX_SAFE_INTEGER);
		expect(b.fits(1000)).toBe(true);
	});

	it("keeps one call spare, tracks calls made after it was read, and works destructured", async () => {
		const ctx = budgeted(kitContext().ctx, "live", 5) as any;
		const { remaining, fits, limit } = budgetOf(ctx);
		expect(limit).toBe(5);
		expect(fits(4)).toBe(true);
		expect(fits(5)).toBe(false);
		await ctx.kv.get("a");
		expect(remaining()).toBe(4);
		expect(fits(4)).toBe(false);
		expect(DEFAULT_BUDGET).toBe(28);
	});
});

describe("setBudget", () => {
	it("raises or lowers the limit within 10–10,000, and ignores nonsense", () => {
		const ctx = budgeted(kitContext().ctx, "set");
		setBudget(ctx, 50.7);
		expect(budgetOf(ctx).limit).toBe(50);
		setBudget(ctx, 9);
		expect(budgetOf(ctx).limit).toBe(50);
		setBudget(ctx, Number.NaN);
		setBudget(ctx, Number.POSITIVE_INFINITY);
		expect(budgetOf(ctx).limit).toBe(50);
		setBudget(ctx, 1e9);
		expect(budgetOf(ctx).limit).toBe(10_000);
		setBudget(ctx, 10);
		expect(budgetOf(ctx).limit).toBe(10);
	});

	it("does nothing to an unbudgeted context", () => {
		const ctx = kitContext().ctx;
		setBudget(ctx, 100);
		expect(budgetOf(ctx).limit).toBe(Number.MAX_SAFE_INTEGER);
	});
});

describe("guard", () => {
	it("hands the handler a budgeted context as its last argument, with the other arguments intact", async () => {
		const t = kitContext();
		const handler = guard<[{ a: number }], { input: { a: number }; used: number; limit: number }>("route", async (input, ctx) => {
			await ctx.kv.get("x");
			return { input, used: budgetOf(ctx).used, limit: budgetOf(ctx).limit };
		});
		expect(await handler({ a: 1 }, t.ctx)).toEqual({ input: { a: 1 }, used: 1, limit: DEFAULT_BUDGET });
		const tight = guard<[], number>("tight", async (ctx) => budgetOf(ctx).limit, 12);
		expect(await tight(t.ctx)).toBe(12);
	});
});
