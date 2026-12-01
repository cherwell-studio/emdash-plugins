import { afterEach, describe, expect, it, vi } from "vitest";

import { actorOf, audit, auditFor, diff, pruneAudit, recentAudit } from "../src/audit";
import { budgeted } from "../src/budget";
import { expectNoOverrun, kitContext } from "./helpers";

const T0 = Date.UTC(2026, 5, 1, 12, 0, 0);
afterEach(() => vi.useRealTimers());

describe("actorOf", () => {
	it("is the user's id, or a fallback for calls without one", () => {
		expect(actorOf({ user: { id: "user_1" } })).toBe("user_1");
		expect(actorOf({})).toBe("api");
		expect(actorOf({}, "public")).toBe("public");
	});
});

describe("diff", () => {
	it("keeps only the fields that changed, ignoring updatedAt", () => {
		expect(diff({ a: 1, b: { x: 1 }, c: "same", updatedAt: "t1" }, { a: 2, b: { x: 1 }, c: "same", d: true, updatedAt: "t2" })).toEqual({
			before: { a: 1, d: undefined },
			after: { a: 2, d: true },
		});
	});

	it("passes whole records through when either side is missing", () => {
		expect(diff(null, { a: 1 })).toEqual({ before: null, after: { a: 1 } });
		expect(diff({ a: 1 }, undefined)).toEqual({ before: { a: 1 }, after: null });
		expect(diff(undefined, null)).toEqual({ before: null, after: null });
	});
});

describe("audit", () => {
	it("writes one entry per call, with nulls for missing before/after", async () => {
		vi.useFakeTimers({ now: T0, toFake: ["Date"] });
		const t = kitContext();
		t.calls.reset();
		await audit(t.ctx, "user_1", "org.update", "org_1", { name: "A" }, { name: "B" });
		await audit(t.ctx, "system", "org.delete", "org_2");
		expect(t.calls.count).toBe(2);
		const rows = t.storage.audit!.all();
		expect(rows.map((r) => r.id).every((id) => /^aud_[0-9a-f]{20}$/.test(id))).toBe(true);
		expect(rows.map((r) => r.data)).toEqual([
			{ at: new Date(T0).toISOString(), actor: "user_1", action: "org.update", target: "org_1", before: { name: "A" }, after: { name: "B" } },
			{ at: new Date(T0).toISOString(), actor: "system", action: "org.delete", target: "org_2", before: null, after: null },
		]);
	});

	it("is a no-op for a plugin without an audit collection", async () => {
		const t = kitContext({ storage: {} });
		await audit(t.ctx, "a", "b", "c");
		expect(await auditFor(t.ctx, "c")).toEqual({ items: [], cursor: undefined, hasMore: false });
		expect(await recentAudit(t.ctx)).toEqual({ items: [], cursor: undefined, hasMore: false });
		expect(await pruneAudit(t.ctx, 30)).toBe(0);
		expect(t.calls.count).toBe(0);
	});
});

describe("reading the trail", () => {
	async function seeded() {
		const t = kitContext();
		for (let i = 0; i < 7; i++) {
			vi.useFakeTimers({ now: T0 + i * 1000, toFake: ["Date"] });
			await audit(t.ctx, "u", `act${i}`, i % 2 ? "odd" : "even");
		}
		return t;
	}

	it("pages the whole trail newest first", async () => {
		const t = await seeded();
		const first = await recentAudit(t.ctx, 3);
		expect(first.items.map((i) => i.action)).toEqual(["act6", "act5", "act4"]);
		expect(first.hasMore).toBe(true);
		const second = await recentAudit(t.ctx, 3, first.cursor);
		expect(second.items.map((i) => i.action)).toEqual(["act3", "act2", "act1"]);
		const third = await recentAudit(t.ctx, 3, second.cursor);
		expect(third).toMatchObject({ hasMore: false, cursor: undefined });
		expect(third.items.map((i) => i.action)).toEqual(["act0"]);
		expect((await recentAudit(t.ctx)).items).toHaveLength(7);
	});

	it("pages one record's history newest first", async () => {
		const t = await seeded();
		const odd = await auditFor(t.ctx, "odd", 2);
		expect(odd.items.map((i) => i.action)).toEqual(["act5", "act3"]);
		const rest = await auditFor(t.ctx, "odd", 2, odd.cursor);
		expect(rest.items.map((i) => i.action)).toEqual(["act1"]);
		expect((await auditFor(t.ctx, "even")).items).toHaveLength(4);
	});
});

describe("pruneAudit", () => {
	async function aged(n: number, daysOld: number, t = kitContext()) {
		for (let i = 0; i < n; i++) await t.storage.audit!.put(`aud_${daysOld}_${i}`, { at: new Date(T0 - daysOld * 86_400_000 - i).toISOString(), actor: "u", action: "a", target: "x", before: null, after: null });
		return t;
	}

	it("deletes entries older than the retention, one batch per call by default", async () => {
		vi.useFakeTimers({ now: T0, toFake: ["Date"] });
		const t = await aged(150, 400);
		await aged(5, 10, t);
		t.calls.reset();
		expect(await pruneAudit(t.ctx, 365)).toBe(100);
		expect(t.calls.count).toBe(2);
		expect(await pruneAudit(t.ctx, 365)).toBe(50);
		expect(await pruneAudit(t.ctx, 365)).toBe(0);
		expect(t.storage.audit!.all()).toHaveLength(5);
	});

	it("keeps everything for 0, negative or non-number retention", async () => {
		vi.useFakeTimers({ now: T0, toFake: ["Date"] });
		const t = await aged(3, 4000);
		for (const days of [0, -1, Number.NaN]) expect(await pruneAudit(t.ctx, days)).toBe(0);
		expect(t.storage.audit!.all()).toHaveLength(3);
	});

	it("takes a batch size and more rounds, and stops rounds when the budget runs low", async () => {
		vi.useFakeTimers({ now: T0, toFake: ["Date"] });
		const t = await aged(25, 400);
		expect(await pruneAudit(t.ctx, 365, 10)).toBe(10);
		expect(await pruneAudit(budgeted(t.ctx, "prune"), 365, 5, 2)).toBe(10);
		// A budget of 6: round one (2 calls) leaves 4, round two needs 2 + 1 spare, round three doesn't fit.
		expect(await pruneAudit(budgeted(t.ctx, "tight", 6), 365, 1, 10)).toBe(2);
		expect(await pruneAudit(t.ctx, 365, 1000, 3)).toBe(3);
		expect(t.storage.audit!.all()).toHaveLength(0);
		expectNoOverrun(t);
	});

	it("falls back to a batch of 100 for a junk batch size", async () => {
		vi.useFakeTimers({ now: T0, toFake: ["Date"] });
		const t = await aged(3, 400);
		expect(await pruneAudit(t.ctx, 365, Number.NaN)).toBe(3);
	});
});
