import { describe, expect, it } from "vitest";

import { ADMIN, BUDGET, click, listing, measured, orgWithOwner, page, pub, rows, setup, staff, submit, text } from "./helpers";
import { enqueue } from "../../src/importer";
import { addMonths, today } from "../../src/model";

const content = { listing: [listing("one", { website: "https://hooky.example" }), listing("gone", {}, "draft")] };

describe("admin pages", () => {
	it("renders every page for an empty install within budget", async () => {
		const t = await setup();
		for (const p of ["/organisations", "/renewals", "/claims", "/tasks", "/import", "/privacy", "/webhooks", "/audit", "widget:overview", "/unknown"]) {
			const { result, calls } = await measured(t, () => page(t, p, ADMIN));
			expect(calls).toBeLessThanOrEqual(BUDGET);
			expect(result.blocks.length).toBeGreaterThan(0);
		}
		expect(text(await page(t, "/organisations"))).toContain("No organisations yet");
	});

	it("lists, filters by name, status and tag, pages and opens organisations", async () => {
		const t = await setup();
		for (let i = 0; i < 52; i++) await t.storage.organisations!.put(`org_${String(i).padStart(2, "0")}`, { name: `Org ${i}`, nameKey: `org ${String(i).padStart(2, "0")}`, status: i % 2 ? "active" : "lapsed", email: null, phone: null, website: null, address: i === 0 ? { town: "Exampletown" } : null, tags: i === 3 ? ["pub"] : [], entries: [], notifyEmails: [], custom: {}, createdAt: "", updatedAt: "" });
		const first = await page(t, "/organisations");
		const table = first.blocks.find((b: any) => b.type === "table");
		expect(table.rows).toHaveLength(50);
		expect(table.rows[0]).toMatchObject({ name: "Org 0", town: "Exampletown" });
		expect(table.next_cursor).toBeTruthy();
		const next = await click(t, "orgs_page", undefined);
		expect(next.blocks.length).toBeGreaterThan(0);
		const second = await admin2(t, table.next_cursor);
		expect(second.blocks.find((b: any) => b.type === "table").rows.map((r: any) => r.name)).toEqual(["Org 50", "Org 51"]);
		const tagged = await submit(t, "filter", { q: "ORG 0", status: "active", tag: "pub" });
		expect(tagged.blocks.find((b: any) => b.type === "table").rows.map((r: any) => r.name)).toEqual(["Org 3"]);
		expect(text(await submit(t, "filter", { status: "nonsense" }))).toContain("Org 0");
		expect(text(await submit(t, "open_org", { orgId: "org_07" }))).toContain("Org 7");
		// Bug: views were returned un-awaited inside the admin's try, so a missing record escaped as a failed
		// request (INTERNAL) instead of an error message on the page.
		const missing = await submit(t, "open_org", { orgId: "org_missing" });
		expect(missing.toast).toMatchObject({ type: "error", message: "That record no longer exists." });
		expect(text(await click(t, "back"))).toContain("Organisations");
		expect(text(await click(t, "something_else"))).toContain("Organisations");
		expect(text(await submit(t, "something_else"))).toContain("Organisations");
	});

	it("adds, edits, archives and restores an organisation", async () => {
		const t = await setup({ orgFields: JSON.stringify([{ key: "sector", label: "Sector", type: "text" }]) });
		const bad = await submit(t, "add_org", { name: "" });
		expect(bad.toast).toMatchObject({ type: "error", message: "Check the highlighted fields." });
		const added = await submit(t, "add_org", { name: "Crown", email: "hi@crown.example", town: "Exampletown", country: "gb", tags: "pub, food", cf_sector: "Food" });
		expect(added.toast).toMatchObject({ type: "success" });
		const id = rows(t, "organisations")[0]!.id;
		expect(rows<any>(t, "organisations")[0]!.data).toMatchObject({ address: { town: "Exampletown", country: "GB" }, tags: ["pub", "food"], custom: { sector: "Food" } });
		const saved = await submit(t, `save_org:${id}`, { name: "The Crown", status: "active", notifyEmails: "A@crown.example, b@crown.example" });
		expect(saved.toast).toMatchObject({ type: "success" });
		expect(rows<any>(t, "organisations")[0]!.data).toMatchObject({ name: "The Crown", status: "active", notifyEmails: ["a@crown.example", "b@crown.example"] });
		expect((await submit(t, `save_org:${id}`, { name: "X", notifyEmails: "not-an-email" })).toast).toMatchObject({ type: "error" });
		const archived = await click(t, "archive", id);
		expect(rows<any>(t, "organisations")[0]!.data.status).toBe("archived");
		expect(text(archived)).toContain("restore");
		await click(t, "restore", id);
		expect(rows<any>(t, "organisations")[0]!.data.status).toBe("prospect");
	});

	it("shows a full organisation, with entries, people, terms, timeline and tasks", async () => {
		const t = await setup({ scopes: "north,south" }, { content });
		const orgId = await orgWithOwner(t, "Hooky", "sam@hooky.example", { entries: ["listing:one", "listing:gone", "listing:nothere"] });
		await staff(t, "memberships/record", { memberId: orgId, plan: "gold", scope: "north", amount: 99, paid: true });
		await staff(t, "memberships/record", { memberId: orgId, plan: "gold", scope: "south" });
		await submit(t, `note:${orgId}`, { kind: "call", text: "Spoke to Sam", visible: true });
		await submit(t, `note:${orgId}`, { kind: "weird", text: "Odd kind" });
		await submit(t, `note:${orgId}`, { text: "" });
		await submit(t, `task:${orgId}`, { title: "Chase invoice", dueOn: "2026-12-24" });
		const { result: view, calls } = await measured(t, () => submit(t, "open_org", { orgId }));
		expect(calls).toBeLessThanOrEqual(BUDGET);
		const s = text(view);
		for (const want of ["Listing one (published)", "Listing gone (draft)", "listing:nothere", "Sam ★", "£99.00", "Spoke to Sam", "Chase invoice", "north", "mark_paid", "cancel_term", "unlink_entry", "archive"]) expect(s).toContain(want);
		expect(rows<any>(t, "activities").find((a) => a.data.text === "Odd kind")!.data.kind).toBe("note");
		expect(rows<any>(t, "activities").filter((a) => a.data.text === "")).toEqual([]);
	});

	it("manages people and roles from the organisation page", async () => {
		const t = await setup();
		const orgId = await orgWithOwner(t);
		expect((await submit(t, `add_person:${orgId}`, { email: "not an email" })).toast).toMatchObject({ type: "error" });
		await submit(t, `add_person:${orgId}`, { email: "Max@Hooky.example", name: "Max", jobTitle: "GM", role: "manager" });
		expect((await submit(t, `add_person:${orgId}`, { email: "max@hooky.example" })).toast).toMatchObject({ type: "error", message: "They're already in this organisation. Change their role instead." });
		const links = rows<any>(t, "links");
		const owner = links.find((l) => l.data.role === "owner")!;
		const max = links.find((l) => l.data.role === "manager")!;
		expect((await submit(t, `role:${orgId}`, { linkId: owner.id, role: "manager" })).toast).toMatchObject({ type: "error", message: "Every organisation needs at least one owner." });
		expect((await submit(t, `role:${orgId}`, { linkId: max.id, role: "owner" })).toast).toMatchObject({ type: "success" });
		expect((await submit(t, `role:${orgId}`, { linkId: owner.id, role: "__remove" })).toast).toMatchObject({ type: "success" });
		expect(rows<any>(t, "links").find((l) => l.id === owner.id)!.data.until).toBeTruthy();
		expect((await submit(t, `role:${orgId}`, { linkId: "lnk_missing", role: "contact" })).toast).toMatchObject({ type: "error" });
	});

	it("records, pays and cancels terms from the organisation page and the renewals page", async () => {
		const t = await setup();
		const orgId = await orgWithOwner(t);
		expect((await submit(t, `term:${orgId}`, { plan: "", startsOn: "" })).toast).toMatchObject({ type: "error" });
		expect((await submit(t, `term:${orgId}`, { plan: "gold", startsOn: "2026-01-01", amount: "120", invoiceRef: "INV-9" })).toast).toMatchObject({ type: "success", message: "Membership recorded" });
		const term = rows<any>(t, "memberships")[0]!;
		expect(term.data).toMatchObject({ amountMinor: 12000, invoiceRef: "INV-9", status: "pending" });
		expect((await click(t, "mark_paid", term.id)).toast).toMatchObject({ type: "success" });
		expect((await click(t, "mark_paid", term.id)).toast).toMatchObject({ type: "error", message: "Only a term awaiting payment can be marked paid." });
		expect((await click(t, "cancel_term", term.id)).toast).toMatchObject({ type: "success" });
		expect((await click(t, "cancel_term", term.id)).toast).toMatchObject({ type: "error" });
		// A person's term goes back to the renewals page.
		const personId = rows<any>(t, "people")[0]!.id;
		const { id } = await staff(t, "memberships/record", { memberType: "person", memberId: personId, plan: "bronze", startsOn: "2026-01-01" });
		expect(text(await click(t, "mark_paid", id))).toContain("Renewals");
		expect(text(await click(t, "cancel_term", id))).toContain("Renewals");
		const soon = await staff(t, "memberships/record", { memberType: "person", memberId: personId, plan: "bronze", startsOn: addMonths(today(), -11), paid: true });
		expect(soon.ok).toBe(true);
		expect(text(await page(t, "/renewals"))).toContain('"member":"Sam"');
		expect((await click(t, "run_renewals")).toast).toMatchObject({ type: "success" });
		expect(text(await page(t, "/renewals"))).toContain("Last checked");
	});

	it("links and unlinks entries, refusing malformed refs and taken entries", async () => {
		const t = await setup();
		const orgId = await orgWithOwner(t);
		await submit(t, `link_entry:${orgId}`, { ref: "listing:one" });
		await submit(t, `link_entry:${orgId}`, { ref: "listing:one" });
		expect(rows<any>(t, "organisations")[0]!.data.entries).toEqual(["listing:one"]);
		expect((await submit(t, `link_entry:${orgId}`, { ref: "Not A Ref" })).toast).toMatchObject({ type: "error" });
		expect((await submit(t, "link_entry:org_missing", { ref: "listing:x" })).toast).toMatchObject({ type: "error" });
		const other = await staff(t, "organisations/create", { name: "Other" });
		expect((await submit(t, `link_entry:${other.id}`, { ref: "listing:one" })).toast).toMatchObject({ type: "error", message: "Another organisation already runs that entry." });
		await click(t, "unlink_entry", `${orgId}|listing:one`);
		expect(rows<any>(t, "organisations").find((o) => o.id === orgId)!.data.entries).toEqual([]);
		expect((await click(t, "unlink_entry", "org_missing|listing:x")).toast).toMatchObject({ type: "error" });
	});

	it("adds and completes tasks from the tasks page and the organisation page", async () => {
		const t = await setup({ timeZone: "Europe/London" });
		const orgId = await orgWithOwner(t);
		expect((await submit(t, "task:", { title: "" })).toast).toMatchObject({ type: "error" });
		expect((await submit(t, "task:", { title: "Bad date", dueOn: "2026-02-30" })).toast).toMatchObject({ type: "error" });
		expect((await submit(t, "task:", { title: "Overdue", dueOn: "2020-01-01" })).toast).toMatchObject({ type: "success" });
		await submit(t, "task:", { title: "Default date" });
		await submit(t, `task:${orgId}`, { title: "Org task", dueOn: "2030-01-01" });
		const tasksPage = text(await page(t, "/tasks"));
		expect(tasksPage).toContain("2020-01-01 !");
		expect(tasksPage).toContain("Hook Norton Brewery");
		const tasks = rows<any>(t, "tasks");
		expect(text(await click(t, "task_done", tasks.find((x) => x.data.title === "Overdue")!.id))).toContain("Tasks");
		expect(text(await click(t, "task_done", tasks.find((x) => x.data.title === "Org task")!.id))).toContain("Hook Norton Brewery");
		expect((await click(t, "task_done", "tsk_missing")).toast).toMatchObject({ type: "error" });
		expect(text(await page(t, "widget:overview"))).toContain("Tasks due");
	});

	it("decides claims from the claims page", async () => {
		const t = await setup({}, { content });
		await pub(t, "claims/submit", { entry: "listing:one", name: "Sam", email: "sam@hooky.example", jobTitle: "Owner" });
		const token = new URL(t.sent.at(-1)!.text.match(/https?:\/\/\S+/)![0]).searchParams.get("t")!;
		await pub(t, "claims/confirm", { t: token });
		const claimsPage = text(await page(t, "/claims"));
		expect(claimsPage).toContain("Sam <sam@hooky.example>, Owner");
		expect(claimsPage).toContain("decide_claim");
		const id = rows(t, "claims")[0]!.id;
		// Bug: the admin passed any decision through, so a bogus value set the claim's status to nothing.
		expect((await submit(t, "decide_claim", { claimId: id, decision: "bogus" })).toast).toMatchObject({ type: "error" });
		expect(rows<any>(t, "claims")[0]!.data.status).toBe("verified");
		expect((await submit(t, "decide_claim", { claimId: id, decision: "reject" })).toast).toMatchObject({ type: "error", message: "Give a reason when rejecting." });
		expect((await submit(t, "decide_claim", { claimId: id })).toast).toMatchObject({ type: "success" });
		expect(rows<any>(t, "claims")[0]!.data.status).toBe("approved");
	});

	it("continues an import from the admin", async () => {
		const t = await setup();
		await enqueue(t.ctx, "name\nA\nB", "u");
		expect(text(await page(t, "/import"))).toContain("import_work");
		await click(t, "import_work");
		expect(rows(t, "organisations")).toHaveLength(2);
	});

	it("adds webhooks through the kit screens, as an administrator", async () => {
		const t = await setup();
		// Webhooks send the CRM's data elsewhere: administrators only. Editors get a read-only screen.
		expect(text(await page(t, "/webhooks"))).toContain("Only administrators can add, remove or retry webhooks.");
		expect((await submit(t, "kit:webhook_add", { url: "https://hooks.example.net/crm", events: "*" })).toast).toMatchObject({ type: "error" });
		const added = await submit(t, "kit:webhook_add", { url: "https://hooks.example.net/crm", events: "crm.organisation.*" }, ADMIN);
		expect(added.toast).toMatchObject({ type: "success" });
		await staff(t, "organisations/create", { name: "Hooked" });
		expect(rows<any>(t, "deliveries")[0]!.data.event).toBe("crm.organisation.created");
	});

	it("shows a generic error and logs when something unexpected fails", async () => {
		const t = await setup();
		t.ctx.storage.organisations.put = async () => {
			throw new Error("boom");
		};
		const res = await submit(t, "add_org", { name: "X" });
		expect(res.toast).toMatchObject({ type: "error" });
		expect(t.logs.some((l) => l.level === "error")).toBe(true);
	});
});

const admin2 = (t: Parameters<typeof click>[0], cursor: string) => import("./helpers").then((h) => h.admin(t, { type: "block_action", action_id: "orgs_page", value: { cursor } }));
