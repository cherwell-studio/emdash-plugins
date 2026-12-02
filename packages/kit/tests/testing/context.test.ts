import { describe, expect, it } from "vitest";

import { StorageQueryError, callRoute, createTestContext, matches, runHook } from "../../src/testing";

const decl = { items: { indexes: ["status", "rank", "name", ["status", "rank"]], uniqueIndexes: ["code"] } };
const setup = () => createTestContext({ storage: decl, settings: { a: 1 } });

describe("storage, as the host behaves", () => {
	it("refuses where and orderBy on fields that aren't indexed", async () => {
		const t = setup();
		await expect(t.ctx.storage.items.query({ where: { colour: "red" } })).rejects.toBeInstanceOf(StorageQueryError);
		await expect(t.ctx.storage.items.query({ orderBy: { colour: "asc" } })).rejects.toBeInstanceOf(StorageQueryError);
		await expect(t.ctx.storage.items.count({ colour: "red" })).rejects.toBeInstanceOf(StorageQueryError);
		// updateIf's guard is checked on one row by id, so the host allows any field there.
		await t.ctx.storage.items.put("x", { colour: "red" });
		expect(await t.ctx.storage.items.updateIf("x", { where: { colour: "red" }, set: { colour: "blue" } })).toMatchObject({ applied: true });
		expect(await t.ctx.storage.items.updateIf("x", { where: { colour: { in: [] } } })).toEqual({ applied: false });
	});

	it("matches equality, null, in, startsWith and ranges", () => {
		const doc = { status: "active", rank: 5, name: "Alpha", none: null };
		expect(matches(doc, { status: "active" })).toBe(true);
		expect(matches(doc, { status: "paused" })).toBe(false);
		expect(matches(doc, { none: null })).toBe(true);
		expect(matches(doc, { missing: null })).toBe(true);
		expect(matches(doc, { status: null })).toBe(false);
		expect(matches(doc, { missing: "x" })).toBe(false);
		expect(matches(doc, { rank: { in: [1, 5] } })).toBe(true);
		expect(matches(doc, { rank: { in: ["5"] } })).toBe(false);
		expect(matches(doc, { name: { startsWith: "Al" } })).toBe(true);
		expect(matches(doc, { rank: { startsWith: "5" } })).toBe(false);
		expect(matches(doc, { rank: { gt: 4, lte: 5 } })).toBe(true);
		expect(matches(doc, { rank: { gte: 6 } })).toBe(false);
		expect(matches(doc, { rank: { lt: 5 } })).toBe(false);
		expect(matches(doc, { missing: { gt: 0 } })).toBe(false);
		expect(matches({ at: "2026-01-02" }, { at: { gte: "2026-01-01", lt: "2026-02-01" } })).toBe(true);
	});

	it("orders by fields with nulls after values ascending, then by id, and pages with a cursor", async () => {
		const t = setup();
		const s = t.ctx.storage.items;
		await s.putMany([
			{ id: "c", data: { rank: 2 } },
			{ id: "a", data: { rank: 2 } },
			{ id: "b", data: { rank: 1 } },
			{ id: "d", data: { rank: null } },
		]);
		const asc = await s.query({ orderBy: { rank: "asc" } });
		expect(asc.items.map((i: { id: string }) => i.id)).toEqual(["b", "a", "c", "d"]);
		const desc = await s.query({ orderBy: { rank: "desc" } });
		expect(desc.items.map((i: { id: string }) => i.id)).toEqual(["d", "c", "a", "b"]);
		const p1 = await s.query({ orderBy: { rank: "asc" }, limit: 2 });
		expect(p1).toMatchObject({ hasMore: true, items: [{ id: "b" }, { id: "a" }] });
		const p2 = await s.query({ orderBy: { rank: "asc" }, limit: 2, cursor: p1.cursor });
		expect(p2.items.map((i: { id: string }) => i.id)).toEqual(["c", "d"]);
		expect(p2.hasMore).toBe(false);
		expect(p2.cursor).toBeUndefined();
	});

	it("keeps paging past a row deleted since the cursor was made", async () => {
		const t = setup();
		const s = t.ctx.storage.items;
		for (const [id, rank] of [["a", 1], ["b", 2], ["c", 3], ["d", 4]] as const) await s.put(id, { rank });
		const p1 = await s.query({ orderBy: { rank: "asc" }, limit: 2 });
		await s.delete("b");
		const p2 = await s.query({ orderBy: { rank: "asc" }, limit: 2, cursor: p1.cursor });
		expect(p2.items.map((i: { id: string }) => i.id)).toEqual(["c", "d"]);
	});

	it("orders by insertion without orderBy, clamps limit, and refuses mixed directions with a cursor", async () => {
		const t = setup();
		const s = t.ctx.storage.items;
		for (let i = 0; i < 120; i++) await s.put(`k${String(i).padStart(3, "0")}`, { rank: i % 3, name: `n${i}` });
		expect((await s.query()).items).toHaveLength(50);
		expect((await s.query({ limit: 500 })).items).toHaveLength(100);
		expect((await s.query({ limit: 0 })).items).toHaveLength(1);
		expect((await s.query({ limit: 3 })).items.map((i: { id: string }) => i.id)).toEqual(["k000", "k001", "k002"]);
		const first = await s.query({ orderBy: { rank: "asc", name: "asc" }, limit: 1 });
		await expect(s.query({ orderBy: { rank: "asc", name: "desc" }, cursor: first.cursor })).rejects.toBeInstanceOf(StorageQueryError);
		expect(await s.count({ rank: 0 })).toBe(40);
		expect(await s.count()).toBe(120);
	});

	it("enforces unique indexes", async () => {
		const t = setup();
		await t.ctx.storage.items.put("a", { code: "x" });
		await expect(t.ctx.storage.items.put("b", { code: "x" })).rejects.toThrow(/UNIQUE/);
		await t.ctx.storage.items.put("a", { code: "x", rank: 2 });
		await t.ctx.storage.items.put("c", {});
		await t.ctx.storage.items.put("d", {});
	});

	it("supports versioned writes and guarded updates", async () => {
		const t = setup();
		const s = t.ctx.storage.items;
		expect(await s.compareAndSet("a", null, { rank: 1 })).toMatchObject({ applied: true });
		expect(await s.compareAndSet("a", null, { rank: 2 })).toEqual({ applied: false });
		const v = await s.getVersioned("a");
		expect(await s.compareAndSet("a", v.revision, { rank: 3, status: "on" })).toMatchObject({ applied: true });
		expect(await s.compareAndSet("a", v.revision, { rank: 4 })).toEqual({ applied: false });
		expect(await s.updateIf("a", { where: { status: "off" }, set: { rank: 9 } })).toEqual({ applied: false });
		expect(await s.updateIf("a", { where: { status: "on" }, delta: { rank: { inc: 2 } } })).toEqual({ applied: true, data: { rank: 5, status: "on" } });
		expect(await s.updateIf("a", { where: {}, delta: { rank: { dec: 1 } } })).toMatchObject({ applied: true, data: { rank: 4 } });
		expect(await s.updateIf("a", { where: {}, delta: { name: { inc: 1 } } })).toMatchObject({ applied: true, data: { name: 1 } });
		await s.put("t", { rank: "text" });
		expect(await s.updateIf("t", { where: {}, delta: { rank: { inc: 1 } } })).toEqual({ applied: false });
		expect(await s.updateIf("missing", { where: {} })).toEqual({ applied: false });
		const v2 = await s.getVersioned("a");
		expect(await s.compareAndDelete("a", "nope")).toEqual({ applied: false });
		expect(await s.compareAndDelete("a", v2.revision)).toEqual({ applied: true });
		expect(await s.exists("a")).toBe(false);
		expect(await s.getVersioned("a")).toBeNull();
	});

	it("reads and deletes many, and returns copies, not references", async () => {
		const t = setup();
		const s = t.ctx.storage.items;
		await s.putMany([{ id: "a", data: { rank: 1 } }, { id: "b", data: { rank: 2 } }]);
		const got = await s.getMany(["a", "b", "z"]);
		expect([...got.keys()]).toEqual(["a", "b"]);
		got.get("a").rank = 99;
		expect(await s.get("a")).toEqual({ rank: 1 });
		expect(await s.deleteMany(["a", "z"])).toBe(1);
		expect(await s.delete("z")).toBe(false);
		expect(t.storage.items.all()).toEqual([{ id: "b", data: { rank: 2 } }]);
	});
});

describe("kv, settings, email, http, content, cron", () => {
	it("kv supports versions, prefix lists and deletes", async () => {
		const t = setup();
		expect(await t.ctx.kv.get("x")).toBeNull();
		await t.ctx.kv.set("p:b", 2);
		await t.ctx.kv.set("p:a", 1);
		await t.ctx.kv.set("q", 3);
		expect(await t.ctx.kv.list("p:")).toEqual([{ key: "p:a", value: 1 }, { key: "p:b", value: 2 }]);
		expect(t.kv.keys("p:")).toEqual(["p:a", "p:b"]);
		expect(await t.ctx.kv.compareAndSet("new", null, 1)).toMatchObject({ applied: true });
		expect(await t.ctx.kv.compareAndSet("new", null, 2)).toEqual({ applied: false });
		const v = await t.ctx.kv.getVersioned("new");
		expect(await t.ctx.kv.compareAndSet("new", v.revision, 2)).toMatchObject({ applied: true });
		expect(await t.ctx.kv.compareAndDelete("new", v.revision)).toEqual({ applied: false });
		expect(await t.ctx.kv.getVersioned("gone")).toBeNull();
		const v2 = await t.ctx.kv.getVersioned("new");
		expect(await t.ctx.kv.compareAndDelete("new", v2.revision)).toEqual({ applied: true });
		expect(await t.ctx.kv.delete("q")).toBe(true);
	});

	it("settings, site, url, email, cron and content", async () => {
		const t = createTestContext({ settings: { a: 1 }, site: { url: "https://x.example" }, content: { posts: [{ id: "1", title: "One" }, { id: "2" }, { id: "3" }] }, publicUrls: { "posts:1": "https://x.example/one" } });
		expect(await t.ctx.settings.get("a")).toBe(1);
		expect(await t.ctx.settings.get("b")).toBeNull();
		await t.ctx.settings.set("b", 2);
		expect(await t.ctx.settings.list()).toEqual([{ key: "a", value: 1 }, { key: "b", value: 2 }]);
		expect(await t.ctx.settings.getVersioned("a")).toMatchObject({ value: 1 });
		expect(await t.ctx.settings.getVersioned("zz")).toBeNull();
		expect(await t.ctx.settings.delete("b")).toBe(true);
		expect(t.ctx.url("/p")).toBe("https://x.example/p");
		await t.ctx.email.send({ to: "a@example.com", subject: "Hi", text: "Hello" });
		expect(t.sent).toHaveLength(1);
		await t.ctx.cron.schedule("daily", { schedule: "@daily" });
		expect(await t.ctx.cron.list()).toEqual([{ name: "daily", schedule: "@daily" }]);
		await t.ctx.cron.cancel("daily");
		expect(t.cron.size).toBe(0);
		expect(await t.ctx.content.get("posts", "1")).toEqual({ id: "1", title: "One" });
		expect(await t.ctx.content.get("posts", "9")).toBeNull();
		expect(await t.ctx.content.get("nope", "1")).toBeNull();
		const p1 = await t.ctx.content.list("posts", { limit: 2 });
		expect(p1).toMatchObject({ hasMore: true, cursor: "2" });
		expect((await t.ctx.content.list("posts", { cursor: p1.cursor })).items).toEqual([{ id: "3" }]);
		expect((await t.ctx.content.list("nope")).items).toEqual([]);
		expect(await t.ctx.content.getPublicUrl("posts", "1")).toBe("https://x.example/one");
		expect(t.ctx.schema).toBeUndefined();
		const withSchema = createTestContext({ schema: true, content: { posts: [{ id: "1" }] } });
		expect((await withSchema.ctx.schema.listCollections()).map((c: { slug: string }) => c.slug)).toEqual(["posts"]);
		expect(await withSchema.ctx.schema.getCollection("posts")).toMatchObject({ slug: "posts", fields: [] });
		expect(await withSchema.ctx.schema.getCollection("nope")).toBeNull();
		expect(withSchema.calls.log).toEqual(["schema.listCollections", "schema.getCollection", "schema.getCollection"]);
		expect(await t.ctx.content.getPublicUrl("posts", "2")).toBeNull();
		t.ctx.log.warn("careful", { a: 1 });
		expect(t.logs).toEqual([{ level: "warn", message: "careful", data: { a: 1 } }]);
	});

	it("only has email and http when asked, and records requests", async () => {
		expect(createTestContext({ email: false }).ctx.email).toBeUndefined();
		expect(createTestContext().ctx.http).toBeUndefined();
		const t = createTestContext({ fetch: () => new Response("ok") });
		expect(await (await t.ctx.http.fetch("https://api.example/x")).text()).toBe("ok");
		expect(t.requests.map((r) => r.url)).toEqual(["https://api.example/x"]);
	});

	it("counts every host call", async () => {
		const t = setup();
		await t.ctx.storage.items.get("a");
		await t.ctx.kv.get("a");
		await t.ctx.settings.list();
		expect(t.calls.count).toBe(3);
		expect(t.calls.log).toEqual(["storage.items.get", "kv.get", "settings.list"]);
		t.calls.reset();
		expect(t.calls.count).toBe(0);
	});

	it("reads storage from a manifest", () => {
		const t = createTestContext({ dir: new URL("../../../../plugins/shortlinks", import.meta.url).pathname });
		expect(Object.keys(t.storage)).toContain("links");
		expect(t.ctx.plugin.id).toBe("shortlinks");
	});
});

describe("calling routes and hooks", () => {
	const plugin = {
		routes: {
			bare: async (r: any) => ({ got: r.input, user: r.user?.id }),
			configured: { public: true, handler: async (r: any, ctx: any) => ({ method: r.request.method, site: ctx.site.url, h: r.request.headers.x }) },
		},
		hooks: { "plugin:activate": async (_e: unknown, ctx: any) => ctx.kv.set("on", true), "content:afterSave": { handler: async (e: any) => e.id } },
	};
	it("passes input, request and user like the host", async () => {
		const t = setup();
		expect(await callRoute(t, plugin, "bare", { a: 1 }, { user: { id: "u1" } })).toEqual({ got: { a: 1 }, user: "u1" });
		expect(await callRoute(t, plugin, "configured", {}, { method: "GET", headers: { x: "y" } })).toEqual({ method: "GET", site: "https://example.com", h: "y" });
		await expect(callRoute(t, plugin, "missing")).rejects.toThrow(/No route/);
	});
	it("runs hooks in either form", async () => {
		const t = setup();
		await runHook(t, plugin, "plugin:activate");
		expect(await t.ctx.kv.get("on")).toBe(true);
		expect(await runHook(t, plugin, "content:afterSave", { id: "e1" })).toBe("e1");
		await expect(runHook(t, plugin, "nope")).rejects.toThrow(/No hook/);
	});
});
