import { callRoute } from "@cherwell/emdash-testing";
import { describe, expect, it } from "vitest";

import { ADMIN, BUDGET, EDITOR, asMember, click, listing, measured, orgWithOwner, page, plugin, pub, rows, setup, staff, submit, text } from "./helpers";

const content = { listing: [listing("one")] };
const SAM = "sam@hooky.example";

async function withData() {
	const t = await setup({ personFields: JSON.stringify([{ key: "dietary", label: "Dietary", type: "text", personal: true }, { key: "badge", label: "Badge", type: "text" }]) }, { content });
	const a = await orgWithOwner(t, "A", "boss@a.example");
	await submit(t, `add_person:${a}`, { email: SAM, name: "Sam", role: "manager" });
	const b = await orgWithOwner(t, "B", SAM);
	await submit(t, `add_person:${b}`, { email: "co@b.example", role: "owner" });
	const samId = rows<any>(t, "people").find((p) => p.data.email === SAM)!.id;
	await staff(t, "people/update", { id: samId, email: SAM, custom: { dietary: "vegan", badge: "B-1" } });
	await staff(t, "memberships/record", { memberType: "person", memberId: samId, plan: "gold" });
	await staff(t, "tasks/create", { title: "Call Sam", dueOn: "2026-12-12", personId: samId });
	await asMember(t, "member/contact", SAM, { orgId: a, message: "Hello from Sam" });
	await pub(t, "claims/submit", { entry: "listing:one", name: "Sam", email: SAM });
	return { t, a, b, samId };
}

describe("subject access and erasure", () => {
	it("exports everything about a person within budget", async () => {
		const { t, samId } = await withData();
		const { result, calls } = await measured(t, () => staff(t, "privacy/export", { email: "Sam@Hooky.example" }, ADMIN));
		expect(calls).toBeLessThanOrEqual(BUDGET);
		const d = result.data;
		expect(d.person).toMatchObject({ id: samId, email: SAM, custom: { dietary: "vegan", badge: "B-1" } });
		expect(d.organisations.map((o: any) => o.organisation).sort()).toEqual(["A", "B"]);
		expect(d.memberships).toHaveLength(1);
		expect(d.claims).toEqual([expect.objectContaining({ entry: "Listing one", status: "pending" })]);
		expect(d.tasks).toEqual([{ title: "Call Sam", dueOn: "2026-12-12", done: false }]);
		expect(d.messages.map((m: any) => m.text)).toEqual(["Hello from Sam"]);
		expect(d.fieldsMarkedPersonal).toEqual(["dietary"]);
	});

	it("exports claims alone for someone who only claimed, and refuses unknown addresses", async () => {
		const t = await setup({}, { content });
		await pub(t, "claims/submit", { entry: "listing:one", name: "Only", email: "only@claims.example" });
		const res = await staff(t, "privacy/export", { email: "only@claims.example" }, ADMIN);
		expect(res.data).toMatchObject({ person: null, organisations: [], claims: [expect.anything()] });
		expect(await staff(t, "privacy/export", { email: "none@x.example" }, ADMIN)).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await staff(t, "privacy/export", { email: "nope" }, ADMIN)).toMatchObject({ error: "INVALID_INPUT" });
		expect(await staff(t, "privacy/erase", { email: "none@x.example" }, ADMIN)).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await staff(t, "privacy/erase", { email: "only@claims.example" }, ADMIN)).toEqual({ ok: true, personId: null, claimsDeleted: 1 });
		expect(await staff(t, "privacy/erase", { email: "" }, ADMIN)).toMatchObject({ error: "INVALID_INPUT" });
	});

	it("is for administrators only, even if the host let an editor through", async () => {
		const { t } = await withData();
		expect(await staff(t, "privacy/export", { email: SAM }, EDITOR)).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await staff(t, "privacy/erase", { email: SAM }, EDITOR)).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await callRoute(t, plugin, "privacy/erase", { email: SAM }, {})).toEqual({ ok: false, error: "FORBIDDEN" });
	});

	it("erases: anonymises, ends links, deletes own messages and claims, keeps personal fields out", async () => {
		const { t, samId } = await withData();
		expect(await staff(t, "privacy/erase", { email: SAM }, ADMIN)).toEqual({ ok: true, personId: samId, claimsDeleted: 1 });
		const p = rows<any>(t, "people").find((x) => x.id === samId)!.data;
		expect(p).toMatchObject({ name: "Erased person", email: `erased+${samId}@invalid`, phone: null, consent: null, custom: { badge: "B-1" } });
		expect(rows<any>(t, "links").filter((l) => l.data.personId === samId).every((l) => l.data.until && !l.data.primary)).toBe(true);
		expect(rows<any>(t, "activities").some((a) => a.data.text === "Hello from Sam")).toBe(false);
		expect(rows(t, "claims")).toEqual([]);
		expect(rows<any>(t, "audit").some((a) => a.data.action === "person.erase" && a.data.actor === ADMIN.id)).toBe(true);
	});

	it("refuses to erase an organisation's last owner", async () => {
		const t = await setup();
		await orgWithOwner(t, "Solo", SAM);
		expect(await staff(t, "privacy/erase", { email: SAM }, ADMIN)).toEqual({ ok: false, error: "LAST_OWNER" });
	});

	it("downloads through a short-lived signed link from the Data requests screen", async () => {
		const { t } = await withData();
		const view = await submit(t, "privacy_find", { email: SAM }, ADMIN);
		const url = text(view).match(/https:\/\/example\.com\/_emdash\/api\/plugins\/crm\/privacy\/download\?t=([^"\\]+)/)!;
		const token = decodeURIComponent(url[1]!);
		const res = (await pub(t, "privacy/download", { t: token })) as { status: number; headers: Record<string, string>; body: { value: string } } & Record<string, unknown>;
		expect(JSON.stringify(res)).toContain("Hello from Sam");
		expect(JSON.stringify(res)).toContain("attachment");
		const bad = await pub(t, "privacy/download", { t: "privacy.x.1.y" });
		expect(JSON.stringify(bad)).toContain("Link expired");
		expect(JSON.stringify(await pub(t, "privacy/download", null))).toContain("Link expired");
	});

	// Bug: the Data requests admin screen runs through the admin route, which editors can use, so an editor
	// could look anyone up, download their data and erase them, although the privacy routes are admin-only.
	it("keeps the Data requests screen and its actions to administrators", async () => {
		const { t, samId } = await withData();
		expect(text(await page(t, "/privacy", EDITOR))).toContain("Only administrators can handle data requests.");
		const find = await submit(t, "privacy_find", { email: SAM }, EDITOR);
		expect(find.toast).toMatchObject({ type: "error", message: "You don't have permission to do that." });
		expect(text(find)).not.toContain("privacy/download");
		const erase = await click(t, "privacy_erase", SAM, EDITOR);
		expect(erase.toast).toMatchObject({ type: "error" });
		expect(rows<any>(t, "people").find((p) => p.id === samId)!.data.email).toBe(SAM);

		expect(text(await page(t, "/privacy", ADMIN))).toContain("Find what the CRM holds");
		expect(text(await submit(t, "privacy_find", { email: "nobody@x.example" }, ADMIN))).toContain("Nobody with that email.");
		const claimOnly = await setup({}, { content });
		await pub(claimOnly, "claims/submit", { entry: "listing:one", name: "C", email: "c@c.example" });
		expect(text(await submit(claimOnly, "privacy_find", { email: "c@c.example" }, ADMIN))).toContain("privacy/download");
		const erased = await click(t, "privacy_erase", SAM, ADMIN);
		expect(erased.toast).toMatchObject({ type: "success" });
		const lastOwner = await setup();
		await orgWithOwner(lastOwner, "Solo", SAM);
		expect((await click(lastOwner, "privacy_erase", SAM, ADMIN)).toast).toMatchObject({ type: "error", message: "Every organisation needs at least one owner." });
	});
});
