import { describe, expect, it } from "vitest";

import { BUDGET, click, measured, orgWithOwner, page, runCron, setup, submit, terms, text } from "./helpers";

describe("importing terms", () => {
	it("queues a CSV, records terms in budgeted batches, and never restarts a year on a second import", async () => {
		const t = await setup({ scopes: "north,south" });
		const a = orgWithOwner(t, "Alpha");
		const b = orgWithOwner(t, "Bravo", "b@b.example");
		const csv = [
			"org_id,plan,scope,starts_on,paid,amount,invoice_ref",
			`${a},gold,north,2026-01-01,yes,120,INV-1`,
			`${b},silver,south,,no,,`,
			`${a},gold,south,2026-02-01,true,,`,
			`,gold,north,,,,`,
			`${a},platinum,north,,,,`,
			`${a},gold,north,2026-13-01,,,`,
			`${b},gold,north,,,-5,`,
			`org_none,gold,north,,,,`,
			`${b},gold,east,,,,`,
		].join("\n");
		const first = await submit(t, "import", { csv });
		expect(first.toast).toMatchObject({ type: "success", message: "9 rows queued; they're processed in the background." });
		for (let i = 0; i < 12; i++) {
			const { calls } = await measured(t, () => runCron(t, "minute"));
			expect(calls).toBeLessThanOrEqual(BUDGET);
		}
		expect(terms(t).map((m) => [m.memberId, m.scope, m.status]).sort()).toEqual([
			[a, "north", "active"],
			[a, "south", "active"],
			[b, "south", "pending"],
		]);
		expect(terms(t).find((m) => m.invoiceRef === "INV-1")).toMatchObject({ amountMinor: 12000, startsOn: "2026-01-01" });
		const shown = text(await page(t, "/import"));
		expect(shown).toContain("3 of 9 rows done, 6 skipped");
		expect(shown).toContain("Row 5: Give the CRM organisation");
		expect(shown).toContain("Row 6: Choose one of the plans in settings.");
		expect(shown).toContain("Row 10: Choose one of the scopes in settings.");
		await submit(t, "import", { csv: csv.split("\n").slice(0, 4).join("\n") });
		for (let i = 0; i < 4; i++) await runCron(t, "minute");
		expect(terms(t)).toHaveLength(3);
		expect(text(await page(t, "/import"))).toContain("3 of 3 rows done, 0 skipped");
	});

	it("keeps rows queued while the CRM can't be reached, and processes more on request", async () => {
		const t = await setup();
		const a = orgWithOwner(t, "Alpha");
		t.crm.down = true;
		await submit(t, "import", { csv: `org_id,plan\n${a},gold\n${a},silver` });
		await runCron(t, "minute");
		expect(terms(t)).toEqual([]);
		const shown = text(await page(t, "/import"));
		expect(shown).toContain("0 of 2 rows done, 0 skipped");
		expect(shown).toContain("import_work");
		t.crm.down = false;
		await click(t, "import_work");
		await click(t, "import_work");
		expect(terms(t)).toHaveLength(1);
		expect(text(await page(t, "/import"))).toContain("2 of 2 rows done");
		// Bookkeeping columns from a file are ignored, and an empty queue does nothing.
		await submit(t, "import", { csv: "org_id,plan,_step\n" });
		await runCron(t, "minute");
	});

	it("records an unexpected failure as INTERNAL", async () => {
		const t = await setup();
		const a = orgWithOwner(t, "Alpha");
		t.ctx.storage.memberships.put = async () => {
			throw new Error("disk full");
		};
		await submit(t, "import", { csv: `org_id,plan\n${a},gold` });
		expect(text(await page(t, "/import"))).toContain("Row 2: Something went wrong");
	});
});
