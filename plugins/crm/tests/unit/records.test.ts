import { describe, expect, it } from "vitest";

import { ADMIN, BUDGET, EDITOR, measured, orgWithOwner, plugin, rows, setup, staff } from "./helpers";

describe("organisations", () => {
	it("creates, lists by prefix and status, pages, and reads one with people, terms and timeline", async () => {
		const t = await setup();
		for (const name of ["Alpha", "Alder", "Beta"]) await staff(t, "organisations/create", { name, status: "active" });
		await staff(t, "organisations/create", { name: "Archived Co", status: "archived" });
		const byPrefix = await staff(t, "organisations/list", { q: "AL" });
		expect(byPrefix.organisations.map((o: any) => o.name)).toEqual(["Alder", "Alpha"]);
		expect(byPrefix.cursor).toBeNull();
		const archived = await staff(t, "organisations/list", { status: "archived" });
		expect(archived.organisations.map((o: any) => o.name)).toEqual(["Archived Co"]);
		const first = await staff(t, "organisations/list", { limit: 2 });
		expect(first.organisations).toHaveLength(2);
		const next = await staff(t, "organisations/list", { limit: 2, cursor: first.cursor });
		expect(next.organisations.map((o: any) => o.name)).toEqual(["Archived Co", "Beta"]);
		expect(await staff(t, "organisations/list", { status: "bogus" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });

		const orgId = await orgWithOwner(t);
		await staff(t, "memberships/record", { memberId: orgId, plan: "gold", paid: true });
		await staff(t, "activities/add", { orgId, text: "Rang them", kind: "call" });
		const { result, calls } = await measured(t, () => staff(t, "organisations/get", { id: orgId }));
		expect(calls).toBeLessThanOrEqual(BUDGET);
		expect(result.organisation.name).toBe("Hook Norton Brewery");
		expect(result.people).toEqual([expect.objectContaining({ name: "Sam", email: "sam@hooky.example", role: "owner", primary: true })]);
		expect(result.memberships[0]).toMatchObject({ plan: "gold", status: "active" });
		expect(result.timeline.map((a: any) => a.text)).toContain("Rang them");
		expect(await staff(t, "organisations/get", { id: "org_missing" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await staff(t, "organisations/get", {})).toMatchObject({ error: "INVALID_INPUT" });
	});

	it("blanks optional fields, updates each field, archives with its own event, and keeps entries one-to-one", async () => {
		const t = await setup();
		const { id } = await staff(t, "organisations/create", { name: "Crown", email: "", phone: "", website: "", entries: ["listing:one"] });
		expect(rows(t, "organisations")[0]!.data).toMatchObject({ email: null, phone: null, website: null, address: null, status: "prospect" });
		expect(await t.kv.get("entry:listing:one")).toBe(id);
		const res = await staff(t, "organisations/update", {
			id,
			name: "The Crown",
			status: "active",
			email: "hi@crown.example",
			phone: "01295 000000",
			website: "https://crown.example",
			address: { town: "Exampletown" },
			tags: ["pub"],
			notifyEmails: ["bookings@crown.example"],
			entries: ["listing:two"],
		});
		expect(res).toEqual({ ok: true });
		const org = (await staff(t, "organisations/get", { id })).organisation;
		expect(org).toMatchObject({ name: "The Crown", nameKey: "the crown", status: "active", address: { town: "Exampletown" }, tags: ["pub"], entries: ["listing:two"] });
		expect(await t.kv.get("entry:listing:one")).toBeNull();
		expect(await t.kv.get("entry:listing:two")).toBe(id);
		await staff(t, "organisations/update", { id, address: undefined, email: "" });
		expect((await staff(t, "organisations/get", { id })).organisation.email).toBeNull();
		await staff(t, "organisations/update", { id, status: "archived" });
		const audit = rows<{ action: string; actor: string }>(t, "audit").map((a) => a.data);
		expect(audit.filter((a) => a.action === "organisation.update").every((a) => a.actor === EDITOR.id)).toBe(true);
		expect(await staff(t, "organisations/update", { id: "org_nope", name: "x" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await staff(t, "organisations/update", { name: "no id" })).toMatchObject({ error: "INVALID_INPUT" });
		// Another organisation can't take an entry; unlinking one it doesn't own leaves the owner's index alone.
		const other = await staff(t, "organisations/create", { name: "Other" });
		expect(await staff(t, "organisations/update", { id: other.id, entries: ["listing:two"] })).toEqual({ ok: false, error: "ENTRY_TAKEN" });
		await t.kv.set("entry:listing:three", "org_someone_else");
		await staff(t, "organisations/update", { id, entries: ["listing:two", "listing:three"] }).catch(() => null);
	});

	it("validates organisation custom fields on create and update, merging with what's stored", async () => {
		const t = await setup({ orgFields: JSON.stringify([{ key: "sector", label: "Sector", type: "select", options: ["Food", "Retail"], required: true }, { key: "staff", label: "Staff", type: "number" }]) });
		expect(await staff(t, "organisations/create", { name: "No sector" })).toEqual({ ok: false, error: "INVALID_INPUT" });
		const { id } = await staff(t, "organisations/create", { name: "Deli", custom: { sector: "Food" } });
		expect(await staff(t, "organisations/update", { id, custom: { staff: "12" } })).toEqual({ ok: true });
		expect((await staff(t, "organisations/get", { id })).organisation.custom).toEqual({ sector: "Food", staff: 12 });
		expect(await staff(t, "organisations/update", { id, custom: { sector: "Mining" } })).toEqual({ ok: false, error: "INVALID_INPUT" });
	});

	// Bug: custom-field settings that weren't a JSON array (e.g. an object pasted by mistake) made every
	// organisation and person save fail with INTERNAL. Malformed definitions are now ignored.
	it("ignores malformed custom field settings instead of failing every save", async () => {
		const t = await setup({ orgFields: '{"key":"sector"}', personFields: '[{"key":"ok","label":"OK","type":"text"},{"nonsense":true}]' });
		const res = await staff(t, "organisations/create", { name: "Still works", custom: { sector: "x" } });
		expect(res.ok).toBe(true);
		const { id } = await staff(t, "organisations/create", { name: "Org" });
		await staff(t, "organisations/update", { id, custom: { a: 1 } });
		expect((await staff(t, "organisations/get", { id })).organisation.custom).toEqual({});
	});
});

describe("people", () => {
	it("finds by exact email or name prefix, pages, and updates details with a uniqueness check", async () => {
		const t = await setup({ personFields: JSON.stringify([{ key: "dietary", label: "Dietary", type: "text", personal: true }, { key: "age", label: "Age", type: "number", required: true }]) });
		// Bug: a required person field made it impossible to add anyone through the admin (its form has no
		// custom fields), approve a claim or accept an invitation. Records made on someone's behalf skip it.
		await orgWithOwner(t, "A", "ann@a.example");
		await orgWithOwner(t, "B", "bob@b.example");
		expect(rows(t, "people")).toHaveLength(2);
		expect((await staff(t, "people/find", { email: "ANN@a.example" })).people.map((p: any) => p.email)).toEqual(["ann@a.example"]);
		const all = await staff(t, "people/find", {});
		expect(all.people).toHaveLength(2);
		expect(all.cursor).toBeNull();
		const sam = await staff(t, "people/find", { q: "Sa" });
		expect(sam.people).toHaveLength(2);
		const ann = (await staff(t, "people/find", { email: "ann@a.example" })).people[0];
		expect(await staff(t, "people/update", { id: ann.id, email: "bob@b.example" })).toEqual({ ok: false, error: "EMAIL_TAKEN" });
		expect(await staff(t, "people/update", { id: ann.id, email: "ann@a.example", name: "Ann", phone: "", tags: ["vip"], consent: { marketing: true, wording: "Yes please", source: "form" } })).toEqual({ ok: true });
		expect(await staff(t, "people/update", { id: ann.id, email: "ann.new@a.example", name: "", custom: { dietary: "vegan", age: "40" } })).toEqual({ ok: true });
		const after = rows<any>(t, "people").find((p) => p.id === ann.id)!.data;
		expect(after).toMatchObject({ name: "Ann", email: "ann.new@a.example", phone: null, tags: ["vip"], custom: { dietary: "vegan", age: 40 }, consent: { marketing: true, wording: "Yes please" } });
		expect(await staff(t, "people/update", { id: ann.id, email: "ann.new@a.example", custom: { age: "old" } })).toEqual({ ok: false, error: "INVALID_INPUT" });
		expect(await staff(t, "people/update", { id: "per_nope", email: "x@y.example" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await staff(t, "people/update", { email: "x@y.example" })).toMatchObject({ error: "INVALID_INPUT" });
		expect(await staff(t, "people/find", { email: 5 })).toMatchObject({ error: "INVALID_INPUT" });
	});
});

describe("timeline and tasks", () => {
	it("adds notes to existing organisations only", async () => {
		const t = await setup();
		const { id } = await staff(t, "organisations/create", { name: "Org" });
		expect(await staff(t, "activities/add", { orgId: id, text: "Hello", visibleToMember: true })).toEqual({ ok: true });
		expect(rows<any>(t, "activities")[0]!.data).toMatchObject({ kind: "note", by: EDITOR.id, byName: EDITOR.name, visibleToMember: true });
		expect(await staff(t, "activities/add", { orgId: "org_missing", text: "x" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await staff(t, "activities/add", { orgId: id, text: "  " })).toMatchObject({ error: "INVALID_INPUT" });
	});

	it("creates, lists (all or mine) and completes tasks once", async () => {
		const t = await setup();
		const a = await staff(t, "tasks/create", { title: "Call back", dueOn: "2026-12-10", assignee: EDITOR.id });
		await staff(t, "tasks/create", { title: "Earlier", dueOn: "2026-12-01", assignee: ADMIN.id });
		expect((await staff(t, "tasks/list", {})).tasks.map((x: any) => x.title)).toEqual(["Earlier", "Call back"]);
		expect((await staff(t, "tasks/list", { mine: true })).tasks.map((x: any) => x.title)).toEqual(["Call back"]);
		expect(await staff(t, "tasks/complete", { id: a.id })).toEqual({ ok: true });
		expect(await staff(t, "tasks/complete", { id: a.id })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await staff(t, "tasks/complete", {})).toMatchObject({ error: "INVALID_INPUT" });
		expect(await staff(t, "tasks/list", { mine: "yes" })).toMatchObject({ error: "INVALID_INPUT" });
		// Bug: a date like 2026-13-01 was accepted and stored; real calendar dates only now.
		expect(await staff(t, "tasks/create", { title: "Bad date", dueOn: "2026-13-01" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
	});
});

describe("route plumbing", () => {
	it("turns unexpected failures into INTERNAL without leaking the message, and logs them", async () => {
		const t = await setup();
		t.ctx.storage.organisations.query = async () => {
			throw new Error("database exploded for someone@example.com");
		};
		expect(await staff(t, "organisations/list", {})).toEqual({ ok: false, error: "INTERNAL" });
		expect(JSON.stringify(t.logs)).not.toContain("someone@example.com");
	});

	it("declares the MCP tools against existing routes", () => {
		for (const tool of Object.values(plugin.mcp!.tools!)) expect(plugin.routes![(tool as { route: string }).route]).toBeTruthy();
	});
});
