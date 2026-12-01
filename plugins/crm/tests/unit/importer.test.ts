import { describe, expect, it } from "vitest";

import { enqueue, progress, work } from "../../src/importer";
import { settings } from "../../src/model";
import { BUDGET, measured, page, rows, runCron, setup, staff, submit } from "./helpers";

const HEAD = "name,email,status,phone,website,line1,town,postcode,country,tags,entry,plan,scope,starts_on,paid,contact_name,contact_email,contact_role,contact_job_title,custom_sector";

describe("CSV import", () => {
	it("imports in budgeted batches, matches by email, and never restarts a year on re-import", async () => {
		const t = await setup({ orgFields: JSON.stringify([{ key: "sector", label: "Sector", type: "text" }]) });
		const lines = Array.from({ length: 6 }, (_, i) => `Org ${i},org${i}@x.example,active,0123,https://o${i}.example,1 High St,Exampletown,EX1 1AA,GB,pub; food,listing:e${i},gold,,2026-01-01,yes,Contact ${i},c${i}@x.example,billing,Manager,Food`);
		const csv = [HEAD, ...lines].join("\n");
		const first = await submit(t, "import", { csv });
		expect(first.toast).toMatchObject({ type: "success" });
		for (let i = 0; i < 20 && ((await progress(t.ctx))?.rows.length ?? 0) > 0; i++) {
			const { calls } = await measured(t, () => runCron(t, "minute"));
			expect(calls).toBeLessThanOrEqual(BUDGET);
		}
		const q = await progress(t.ctx);
		expect(q).toMatchObject({ total: 6, done: 6, skipped: 0, errors: [] });
		expect(rows(t, "organisations")).toHaveLength(6);
		const org = rows<any>(t, "organisations").find((o) => o.data.name === "Org 0")!.data;
		expect(org).toMatchObject({ status: "active", tags: ["pub", "food"], entries: ["listing:e0"], address: { line1: "1 High St", town: "Exampletown", postcode: "EX1 1AA", country: "GB" }, custom: { sector: "Food" } });
		expect(rows<any>(t, "links").every((l) => l.data.role === "billing" && l.data.primary)).toBe(true);
		expect(rows<any>(t, "memberships").every((m) => m.data.status === "active" && m.data.startsOn === "2026-01-01")).toBe(true);

		// Again, with a changed phone number: same organisations, same terms.
		await enqueue(t.ctx, csv.replace(/,0123,/g, ",0999,"), "user_editor");
		for (let i = 0; i < 20 && ((await progress(t.ctx))?.rows.length ?? 0) > 0; i++) await runCron(t, "minute");
		expect(rows(t, "organisations")).toHaveLength(6);
		expect(rows(t, "memberships")).toHaveLength(6);
		expect(rows<any>(t, "organisations").every((o) => o.data.phone === "0999")).toBe(true);
		expect(rows(t, "links")).toHaveLength(6);
	});

	it("matches by id, adds a new entry to an existing organisation, and reports bad rows by line", async () => {
		const t = await setup({ callBudget: 500 });
		const { id } = await staff(t, "organisations/create", { name: "Existing", entries: ["listing:a"] });
		const csv = [
			"id,name,entry,plan,contact_email,contact_role,status",
			`${id},Existing Renamed,listing:b,,,,`,
			",,,,,,",
			"v,,,,,,",
			"x,Bad Status,,,,,sideways",
			"y,Bad Plan,,platinum,,,",
			"z,Bad Contact,,,not-an-email,,",
			"w,Unknown Role,,,u@x.example,wizard,",
		].join("\n");
		await submit(t, "import", { csv });
		// The minute cron finishes the queue in one run: the call budget setting is high.
		await runCron(t, "minute");
		const q = (await progress(t.ctx))!;
		expect(q.rows).toEqual([]);
		expect(q.errors).toEqual(["Row 3: NAME_REQUIRED", "Row 4: INVALID_INPUT", "Row 5: PLAN_UNKNOWN", "Row 6: INVALID_INPUT"]);
		expect(q).toMatchObject({ total: 6, skipped: 4, done: 2 });
		// Bug: a contact email that isn't an address created a person anyway; the row is now refused.
		expect(rows<any>(t, "people").map((p) => p.data.email)).toEqual(["u@x.example"]);
		const existing = rows<any>(t, "organisations").find((o) => o.id === id)!.data;
		expect(existing).toMatchObject({ name: "Existing Renamed", entries: ["listing:a", "listing:b"] });
		expect(rows<any>(t, "links").find((l) => l.data.role === "contact")).toBeTruthy();
		const view = JSON.stringify(await page(t, "/import"));
		expect(view).toContain("Choose one of the plans in settings.");
		expect(view).toContain("100%");
	});

	// Bug: CSV columns named like the queue's own bookkeeping (_step, _orgId, _line) were trusted. A column
	// "_step" with an unknown value stopped the queue for good; "_orgId" could point a row at any organisation.
	it("ignores columns that start with an underscore", async () => {
		const t = await setup();
		const { id: victim } = await staff(t, "organisations/create", { name: "Victim" });
		await enqueue(t.ctx, `name,_step,_orgId,plan\nFirst,bogus,${victim},gold\nSecond,,,`, "user_editor");
		const s = await settings(t.ctx);
		for (let i = 0; i < 5; i++) await work(t.ctx, s);
		const q = (await progress(t.ctx))!;
		expect(q.rows).toEqual([]);
		expect(q.done).toBe(2);
		expect(rows<any>(t, "memberships").every((m) => m.data.memberId !== victim)).toBe(true);
		expect(rows(t, "organisations")).toHaveLength(3);
	});

	it("appends to a running queue, continues from the admin, and does nothing when empty", async () => {
		const t = await setup();
		const s = await settings(t.ctx);
		expect(await work(t.ctx, s)).toEqual({ processed: 0, left: 0 });
		await enqueue(t.ctx, "name\nA\nB", "u1");
		await enqueue(t.ctx, "name\nC", "u2");
		expect((await progress(t.ctx))!).toMatchObject({ total: 3, actor: "u1" });
		const view = await submit(t, "import", { csv: "" });
		expect(view.toast).toMatchObject({ type: "success" });
		expect(rows(t, "organisations")).toHaveLength(3);
	});

	it("uses the contact role from settings when a row has none", async () => {
		const t = await setup({ roles: JSON.stringify({ owner: ["*"], member: [] }), contactRole: "member" });
		await enqueue(t.ctx, "name,contact_email\nA,a@a.example", "u1");
		await work(t.ctx, await settings(t.ctx));
		await work(t.ctx, await settings(t.ctx));
		expect(rows<any>(t, "links")[0]!.data.role).toBe("member");
	});
});
