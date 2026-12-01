import { describe, expect, it } from "vitest";

import { budgeted } from "../src/budget";
import { migrate, schemaVersion } from "../src/migrate";
import { expectNoOverrun, kitContext } from "./helpers";

describe("migrate", () => {
	it("runs one step per call, waits for unfinished steps, and records the version", async () => {
		const t = kitContext();
		let calls = 0;
		const steps = [async () => true, async () => ++calls >= 2];
		expect(await schemaVersion(t.ctx)).toBe(0);
		expect(await migrate(t.ctx, steps)).toEqual({ version: 1, done: false });
		expect(await migrate(t.ctx, steps)).toEqual({ version: 1, done: false });
		expect(await migrate(t.ctx, steps)).toEqual({ version: 2, done: true });
		expect(await migrate(t.ctx, steps)).toEqual({ version: 2, done: true });
		expect(await schemaVersion(t.ctx)).toBe(2);
		expect(calls).toBe(2);
	});

	it("is done straight away with no migrations, or when the stored version is ahead", async () => {
		const t = kitContext();
		expect(await migrate(t.ctx, [])).toEqual({ version: 0, done: true });
		await t.kv.set("kit:schemaVersion", 5);
		expect(await migrate(t.ctx, [async () => true])).toEqual({ version: 5, done: true });
	});

	it("passes the context to each step and lets a failing step throw without moving the version", async () => {
		const t = kitContext();
		const ctx = budgeted(t.ctx, "activate");
		const seen: unknown[] = [];
		const steps = [
			async (c: typeof ctx) => {
				seen.push(c);
				throw new Error("boom");
			},
		];
		await expect(migrate(ctx, steps)).rejects.toThrow("boom");
		expect(seen[0]).toBe(ctx);
		expect(await schemaVersion(t.ctx)).toBe(0);
		expectNoOverrun(t);
	});
});
