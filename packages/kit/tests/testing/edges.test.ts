import { describe, expect, it } from "vitest";

import { createTestContext, matches, parseJsonc } from "../../src/testing";

describe("parseJsonc", () => {
	it("drops block comments as well as line comments and trailing commas", () => {
		expect(parseJsonc('{ /* a "quoted" note */ "a": "x/*y*/", // line\n "b": [1, 2,], }')).toEqual({ a: "x/*y*/", b: [1, 2] });
	});
});

describe("matches, at the edges", () => {
	it("reads a dotted path through a non-object as null", () => {
		expect(matches({ a: "text" }, { "a.b": null })).toBe(true);
		expect(matches({ a: { b: 1 } }, { "a.b": 1 })).toBe(true);
	});

	it("fails a gt or lte bound that the value is outside", () => {
		expect(matches({ rank: 5 }, { rank: { gt: 5 } })).toBe(false);
		expect(matches({ rank: 5 }, { rank: { lte: 4 } })).toBe(false);
		expect(matches({ name: "b" }, { name: { gt: "a", lte: "c" } })).toBe(true);
	});
});

describe("storage, at the edges", () => {
	it("enforces a compound unique index and ignores rows where all its fields are null", async () => {
		const t = createTestContext({ storage: { items: { uniqueIndexes: [["site", "slug"]] } } });
		const s = t.ctx.storage.items;
		await s.put("a", { site: "x", slug: "home" });
		await s.put("b", { site: "y", slug: "home" });
		await s.put("c", {});
		await s.put("d", {});
		await expect(s.put("e", { site: "x", slug: "home" })).rejects.toThrow("UNIQUE constraint failed: items.site+slug");
	});

	it("orders by booleans and strings, with nulls and ties broken by id in the query's direction", async () => {
		const t = createTestContext({ storage: { items: { indexes: ["flag", "name"] } } });
		const s = t.ctx.storage.items;
		await s.putMany([
			{ id: "a", data: { flag: true, name: "beta" } },
			{ id: "b", data: { flag: false, name: "alpha" } },
			{ id: "c", data: { flag: true, name: null } },
			{ id: "d", data: { flag: true, name: null } },
			{ id: "e", data: { flag: true, name: "beta" } },
		]);
		const ids = async (orderBy: Record<string, "asc" | "desc">) => (await s.query({ orderBy })).items.map((i: { id: string }) => i.id);
		expect(await ids({ flag: "asc" })).toEqual(["b", "a", "c", "d", "e"]);
		expect(await ids({ name: "asc" })).toEqual(["b", "a", "e", "c", "d"]);
		expect(await ids({ name: "desc" })).toEqual(["d", "c", "e", "a", "b"]);
	});

	it("orders rows written at the same moment by id when there's no orderBy", async () => {
		const t = createTestContext({ storage: { items: {} }, now: () => 0 });
		const s = t.ctx.storage.items;
		for (const id of ["b", "c", "a"]) await s.put(id, { id });
		expect((await s.query()).items.map((i: { id: string }) => i.id)).toEqual(["a", "b", "c"]);
	});

	it("ends the page when a cursor's deleted row sorted last, and refuses a cursor it can't read", async () => {
		const t = createTestContext({ storage: { items: { indexes: ["rank"] } } });
		const s = t.ctx.storage.items;
		await s.putMany([
			{ id: "a", data: { rank: 1 } },
			{ id: "b", data: { rank: 2 } },
			{ id: "c", data: { rank: 3 } },
		]);
		const p1 = await s.query({ orderBy: { rank: "asc" }, limit: 2 });
		expect(p1.hasMore).toBe(true);
		await s.deleteMany(["b", "c"]);
		expect(await s.query({ orderBy: { rank: "asc" }, limit: 2, cursor: p1.cursor })).toEqual({ items: [], hasMore: false, cursor: undefined });
		await expect(s.query({ cursor: "not a cursor" })).rejects.toThrow("Invalid cursor: not a cursor");
	});

	it("refuses a delta that would leave the safe integer range", async () => {
		const t = createTestContext({ storage: { items: {} } });
		const s = t.ctx.storage.items;
		await s.put("x", { n: Number.MAX_SAFE_INTEGER });
		expect(await s.updateIf("x", { where: {}, delta: { n: { inc: 1 } } })).toEqual({ applied: false });
		expect(await s.updateIf("x", { where: {}, delta: { n: { dec: 1 } } })).toMatchObject({ applied: true, data: { n: Number.MAX_SAFE_INTEGER - 1 } });
	});
});

describe("kv, at the edges", () => {
	it("keeps an undefined value and lists keys in order whatever order they were written", async () => {
		const t = createTestContext();
		await t.ctx.kv.set("b", undefined);
		await t.ctx.kv.set("a", 1);
		await t.ctx.kv.set("c", 2);
		expect(await t.ctx.kv.get("b")).toBeUndefined();
		expect((await t.ctx.kv.list()).map((r: { key: string }) => r.key)).toEqual(["a", "b", "c"]);
	});
});
