import { describe, expect, it } from "vitest";

import { clear, enqueue, progress, work } from "../../src/importer";
import { settings } from "../../src/links";
import { cron, overruns, setup, submit } from "./helpers";

type Queue = { rows: unknown[]; done: number; skipped: number; total: number; errors: string[]; actor: string | null };

describe("CSV import", () => {
	it("maps every column, including quoted fields, a BOM and CRLF line ends", async () => {
		const t = await setup();
		const csv = '﻿Target,Code,Title,Campaign,Scope,UTM Source,utm-medium,utm_campaign,expires\r\n"https://example.org/a?x=1,2",Spring,"Spring, ""fair""",fairs,South,leaflet,print,spring26,2099-05-01\r\n';
		expect(await enqueue(t.ctx, csv, "user_admin")).toBe(1);
		await work(t.ctx, await settings(t.ctx));
		expect(t.storage.links!.all()[0]!.data).toMatchObject({
			code: "spring",
			scope: "south",
			target: "https://example.org/a?x=1,2",
			title: 'Spring, "fair"',
			campaign: "fairs",
			utm: { source: "leaflet", medium: "print", campaign: "spring26" },
			expiresAt: "2099-05-01T23:59:59Z",
			createdBy: "user_admin",
		});
	});

	it("skips duplicates, bad rows and reserved codes with a reason, and lets one code exist per scope", async () => {
		const t = await setup({ reservedCodes: "admin" });
		await submit(t, "create", { target: "https://example.org/x", code: "taken" });
		const csv = ["target,code,scope,expires", "https://example.org/1,taken,,", "https://example.org/2,taken,south,", "https://example.org/3,dupe,,", "https://example.org/4,dupe,,", "javascript:alert(1),js,,", "https://example.org/5,ok,,someday", "https://example.org/6,admin,,", ",,,"].join("\n");
		await submit(t, "import", { csv });
		for (let i = 0; i < 5; i++) await cron(t, "minute");
		const q = (await progress(t.ctx)) as Queue;
		expect(q).toMatchObject({ done: 2, skipped: 5, total: 7 });
		expect(q.errors).toEqual(["taken: CODE_TAKEN", "dupe: CODE_TAKEN", "js: TARGET_INVALID", "ok: INVALID_INPUT", "admin: CODE_RESERVED"]);
		expect(t.storage.links!.all().map((l) => l.id).sort()).toEqual(["sl___dupe", "sl___taken", "sl_south_taken"]);
	});

	it("labels an error row by its target when it has no code, and keeps at most 20 errors", async () => {
		const t = await setup({ callBudget: 1000 });
		await enqueue(t.ctx, `target\n${Array.from({ length: 25 }, (_, i) => `bad-${i}`).join("\n")}\n`, null);
		await cron(t, "minute");
		const q = (await progress(t.ctx)) as Queue;
		expect(q.skipped).toBe(25);
		expect(q.errors).toHaveLength(20);
		expect(q.errors[0]).toBe("bad-0: TARGET_INVALID");
	});

	it("records INTERNAL for unexpected failures and carries on", async () => {
		const t = await setup();
		await enqueue(t.ctx, "target,code\nhttps://example.org/1,one\nhttps://example.org/2,two\n", null);
		const original = t.ctx.storage.links.compareAndSet;
		let calls = 0;
		t.ctx.storage.links.compareAndSet = async (...args: unknown[]) => {
			if (calls++ === 0) throw new Error("db");
			return original.apply(t.ctx.storage.links, args);
		};
		await work(t.ctx, await settings(t.ctx));
		expect(((await progress(t.ctx)) as Queue).errors).toEqual(["one: INTERNAL"]);
		expect(t.storage.links!.all().map((l) => l.id)).toEqual(["sl___two"]);
	});

	it("adds to a queue still running, and starts afresh once one has finished", async () => {
		const t = await setup();
		await enqueue(t.ctx, "target,code\nhttps://example.org/1,a-1\n", "first");
		await enqueue(t.ctx, "target,code\nhttps://example.org/2,a-2\n", "second");
		expect(await progress(t.ctx)).toMatchObject({ total: 2, actor: "first" });
		await work(t.ctx, await settings(t.ctx));
		await enqueue(t.ctx, "target,code\nhttps://example.org/3,a-3\n", "second");
		expect(await progress(t.ctx)).toMatchObject({ total: 1, done: 0, actor: "second" });
		expect(await enqueue(t.ctx, "", null)).toBe(0);
	});

	it("does nothing without a queue, and clears one", async () => {
		const t = await setup();
		expect(await work(t.ctx, await settings(t.ctx))).toEqual({ processed: 0, left: 0 });
		await enqueue(t.ctx, "target\nhttps://example.org/1\n", null);
		await clear(t.ctx);
		expect(await progress(t.ctx)).toBeNull();
	});

	it("imports entry targets with webhooks on a cold endpoint cache without going over the call budget", async () => {
		const posts = Array.from({ length: 40 }, (_, i) => ({ id: `p${i}`, slug: `p${i}`, data: { title: `Post ${i}` } }));
		const t = await setup({}, { content: { posts }, fetch: () => new Response("ok") });
		await submit(t, "kit:webhook_add", { url: "https://hooks.example.net/in", events: "*" });
		await t.kv.set("import:queue", { rows: posts.map((p) => ({ target: `posts:${p.id}` })), done: 0, skipped: 0, total: 40, actor: null, errors: [] });
		for (let i = 0; i < 60 && t.storage.links!.all().length < 40; i++) {
			await t.kv.delete("kit:wh:endpoints");
			await cron(t, "minute");
		}
		expect(t.storage.links!.all()).toHaveLength(40);
		expect(overruns(t)).toEqual([]);
	});
});
