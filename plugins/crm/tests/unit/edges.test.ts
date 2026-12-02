import { callRoute } from "@cherwell/emdash-kit/testing";
import { describe, expect, it } from "vitest";

import { enqueue, progress, work } from "../../src/importer";
import { DEFAULT_ROLES, isDay, permsFor, roles, settings } from "../../src/model";
import { admin, click, listing, orgWithOwner, page, plugin, rows, service, setup, staff, submit, text } from "./helpers";

const org = (name: string, extra: Record<string, unknown> = {}) => ({ name, nameKey: name.toLowerCase(), status: "active", email: null, phone: null, website: null, address: null, tags: [], entries: [], notifyEmails: [], custom: {}, createdAt: "", updatedAt: "", ...extra });

describe("admin edge cases", () => {
	it("offers no organisation to open when a tag filter matches nothing", async () => {
		const t = await setup();
		await t.storage.organisations!.put("org_a", org("Alpha"));
		const view = await submit(t, "filter", { tag: "nothing" });
		expect(view.blocks.find((b: any) => b.type === "table").rows).toEqual([]);
		expect(text(view)).not.toContain("open_org");
	});

	it("names entries without a title by slug or id, and shows one it can't read as missing", async () => {
		const content = { listing: [{ id: "slugged", slug: "the-slug", status: "published", data: {} }, { id: "bare", slug: null, status: "draft", data: {} }, listing("broken")] };
		const t = await setup({}, { content });
		await t.storage.organisations!.put("org_a", org("Alpha", { entries: ["listing:slugged", "listing:bare", "listing:broken"] }));
		const get = t.ctx.content!.get.bind(t.ctx.content);
		t.ctx.content!.get = (async (c: string, id: string) => {
			if (id === "broken") throw new Error("host down");
			return get(c, id);
		}) as typeof get;
		const s = text(await submit(t, "open_org", { orgId: "org_a" }));
		for (const want of ["the-slug (published)", "bare (draft)", "listing:broken"]) expect(s).toContain(want);
	});

	it("shows a link whose person no longer exists, and a note with no author", async () => {
		const t = await setup();
		await t.storage.organisations!.put("org_a", org("Alpha"));
		await t.storage.links!.put("lnk_1", { key: "org_a:per_gone", orgId: "org_a", personId: "per_gone", role: "owner", jobTitle: null, primary: false, since: "2026-01-01", until: null });
		await service(t, "activity", { orgId: "org_a", kind: "system", text: "Automatic note", by: null });
		const view = await submit(t, "open_org", { orgId: "org_a" });
		const s = text(view);
		expect(s).toContain('"label":"per_gone"');
		expect(s).toContain('{"name":"","email":"","role":"owner","job":""}');
		expect(s).toContain('"text":"Automatic note","by":""');
	});

	it("lists a task whose organisation is gone without a name", async () => {
		const t = await setup();
		await t.storage.tasks!.put("tsk_1", { title: "Orphan", orgId: "org_gone", personId: null, assignee: null, dueOn: "2099-01-01", done: false, createdAt: "", doneAt: null });
		const table = (await page(t, "/tasks")).blocks.find((b: any) => b.type === "table");
		expect(table.rows).toEqual([{ task: "Orphan", org: "", due: "2099-01-01" }]);
	});

	it("treats a form submitted without values as empty", async () => {
		const t = await setup();
		await t.storage.organisations!.put("org_a", org("Alpha"));
		const view = await admin(t, { type: "form_submit", action_id: "filter" });
		expect(view.blocks.find((b: any) => b.type === "table").rows).toHaveLength(1);
	});

	it("logs the page when loading one fails unexpectedly", async () => {
		const t = await setup();
		t.ctx.storage.tasks.query = async () => {
			throw new Error("boom");
		};
		const res = await page(t, "/tasks");
		expect(res.toast).toMatchObject({ type: "error" });
		expect(t.logs.find((l) => l.level === "error")).toMatchObject({ data: { action: "/tasks" } });
	});

	it("goes back to the import screen when queueing an import fails", async () => {
		const t = await setup();
		const set = t.ctx.kv.set.bind(t.ctx.kv);
		t.ctx.kv.set = (async (key: string, value: unknown) => {
			if (key === "import:queue") throw new Error("kv down");
			return set(key, value);
		}) as typeof set;
		const res = await submit(t, "import", { csv: "name\nA" });
		expect(res.toast).toMatchObject({ type: "error" });
		expect(text(res)).toContain('"action_id":"import"');
	});

	it("takes the actor's name and role as absent when the host gives none", async () => {
		const t = await setup();
		// No role: not an administrator, so data requests are refused.
		expect(text(await admin(t, { type: "page_load", page: "/privacy" }, { id: "user_x" }))).toContain("Only administrators");
	});
});

describe("route edge cases", () => {
	it("records a call without a user as the API", async () => {
		const t = await setup();
		const made = await callRoute(t, plugin, "organisations/create", { name: "From the API" });
		expect(made.ok).toBe(true);
		expect(rows<any>(t, "audit").find((a) => a.data.action === "organisation.create")!.data.actor).toBe("api");
	});

	it("refuses an invalid new organisation or task", async () => {
		const t = await setup();
		expect(await staff(t, "organisations/create", { name: "" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(await staff(t, "tasks/create", { title: "Soon", dueOn: "soon" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
	});

	it("pages people and tasks", async () => {
		const t = await setup();
		for (let i = 0; i < 51; i++) {
			const n = String(i).padStart(2, "0");
			await t.storage.people!.put(`per_${n}`, { name: `P ${n}`, nameKey: `p ${n}`, email: `p${n}@x.example`, phone: null, tags: [], consent: null, custom: {}, createdAt: "", updatedAt: "" });
			await t.storage.tasks!.put(`tsk_${n}`, { title: `T ${n}`, orgId: null, personId: null, assignee: null, dueOn: `2030-01-${String((i % 28) + 1).padStart(2, "0")}`, done: false, createdAt: "", doneAt: null });
		}
		const people = await staff(t, "people/find", {});
		expect(people.people).toHaveLength(50);
		expect((await staff(t, "people/find", { cursor: people.cursor })).people).toHaveLength(1);
		const tasks = await staff(t, "tasks/list", {});
		expect(tasks.tasks).toHaveLength(50);
		expect((await staff(t, "tasks/list", { cursor: tasks.cursor })).tasks).toHaveLength(1);
	});

	it("adds a note for a user without a name", async () => {
		const t = await setup();
		await t.storage.organisations!.put("org_a", org("Alpha"));
		expect(await staff(t, "activities/add", { orgId: "org_a", text: "Hello" }, { id: "user_x" })).toEqual({ ok: true });
		expect(rows<any>(t, "activities")[0]!.data).toMatchObject({ by: "user_x", byName: null });
	});

	it("refuses to add a person when the new row can't be written", async () => {
		const t = await setup();
		t.ctx.storage.people.compareAndSet = async () => ({ applied: false }) as never;
		expect(await service(t, "person/ensure", { email: "a@x.example", actor: "system" })).toEqual({ ok: false, error: "CONFLICT" });
	});

	it("exports a person linked to an organisation that's gone, by the organisation's id", async () => {
		const t = await setup();
		await t.storage.people!.put("per_1", { name: "Pat", nameKey: "pat", email: "pat@x.example", phone: null, tags: [], consent: null, custom: {}, createdAt: "", updatedAt: "" });
		await t.storage.links!.put("lnk_1", { key: "org_gone:per_1", orgId: "org_gone", personId: "per_1", role: "contact", jobTitle: null, primary: false, since: "2026-01-01", until: null });
		const res = await staff(t, "privacy/export", { email: "pat@x.example" }, { id: "user_admin", role: 50 });
		expect(res.data.organisations).toEqual([{ organisation: "org_gone", role: "contact", jobTitle: null, since: "2026-01-01", until: null }]);
	});

	it("leaves another organisation's entry index alone when an entry is unlinked", async () => {
		const t = await setup();
		const orgId = await orgWithOwner(t);
		await submit(t, `link_entry:${orgId}`, { ref: "listing:one" });
		// The index has since moved on (e.g. restored from elsewhere): unlinking here mustn't drop it.
		await t.kv.set("entry:listing:one", "org_other");
		await click(t, "unlink_entry", `${orgId}|listing:one`);
		expect(await t.kv.get("entry:listing:one")).toBe("org_other");
	});
});

describe("import edge cases", () => {
	it("keeps only the address parts a row gives", async () => {
		const t = await setup();
		await enqueue(t.ctx, "name,line1,town\nA,,Exampletown\nB,1 High St,", "u");
		await work(t.ctx, await settings(t.ctx));
		await work(t.ctx, await settings(t.ctx));
		expect(rows<any>(t, "organisations").map((o) => o.data.address)).toEqual([{ town: "Exampletown" }, { line1: "1 High St" }]);
	});

	it("keeps the first 30 errors, and reports unexpected failures as INTERNAL", async () => {
		const t = await setup({ callBudget: 500 });
		await enqueue(t.ctx, ["name,phone", ...Array.from({ length: 31 }, () => ",0123")].join("\n"), "u");
		await work(t.ctx, await settings(t.ctx));
		const q = (await progress(t.ctx))!;
		expect(q.skipped).toBe(31);
		expect(q.errors).toHaveLength(30);

		const u = await setup();
		u.ctx.storage.organisations.put = async () => {
			throw new Error("boom");
		};
		await enqueue(u.ctx, "name\nA", "u");
		await work(u.ctx, await settings(u.ctx));
		expect((await progress(u.ctx))!.errors).toEqual(["Row 2: INTERNAL"]);
	});
});

describe("settings edge cases", () => {
	it("replaces an unknown time zone with UTC", async () => {
		const t = await setup({ timeZone: "Mars/Olympus" });
		expect((await settings(t.ctx)).timeZone).toBe("UTC");
	});

	it("falls back to the default roles when the roles JSON is the wrong shape", async () => {
		const t = await setup();
		const s = await settings(t.ctx);
		for (const bad of ["null", "[]", "{}", "5", '{"owner":"all"}', '{"owner":[1]}']) expect(roles({ ...s, roles: bad })).toBe(DEFAULT_ROLES);
		expect(permsFor(s, "nobody")).toEqual([]);
		expect(isDay("2026-1-1")).toBe(false);
	});
});
