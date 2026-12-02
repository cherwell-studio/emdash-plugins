import { describe, expect, it } from "vitest";

import { CRM_KEY, fakeCrm } from "../../src/testing";

const URL_ = "https://example.com/_emdash/api/plugins/crm/service/";
const post = async (crm: ReturnType<typeof fakeCrm>, route: string, body?: unknown, key: string | null = CRM_KEY) => {
	const res = await crm.fetch(`${URL_}${route}`, { method: "POST", headers: key === null ? {} : { "x-crm-service-key": key }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
	return ((await res.json()) as { data: any }).data;
};

describe("fake CRM service", () => {
	it("checks the key, answers only its own routes, and can be down or refuse once", async () => {
		const crm = fakeCrm();
		expect(await post(crm, "config", {}, "wrong")).toEqual({ ok: false, error: "SERVICE_KEY" });
		expect(await post(crm, "config", {}, null)).toEqual({ ok: false, error: "SERVICE_KEY" });
		expect(await post(fakeCrm({ key: "" }), "config", {}, "")).toEqual({ ok: false, error: "SERVICE_KEY" });
		expect((await crm.fetch("https://example.com/other", {})).status).toBe(404);
		expect(await post(crm, "nonsense", undefined)).toEqual({ ok: false, error: "NOT_FOUND" });
		crm.refuseNext("config", "UNAVAILABLE");
		expect(await post(crm, "config")).toEqual({ ok: false, error: "UNAVAILABLE" });
		expect((await post(crm, "config")).ok).toBe(true);
		crm.down = true;
		await expect(crm.fetch(`${URL_}config`)).rejects.toThrow("CRM down");
		crm.down = false;
		expect(crm.routes()).toEqual(["config", "config", "nonsense", "config", "config"]);
		const broken = fakeCrm();
		broken.answer = () => {
			throw new Error("boom");
		};
		await expect(post(broken, "config")).rejects.toThrow("boom");
	});

	it("answers config with resolved permissions, from options or defaults", async () => {
		const crm = fakeCrm({ site: "https://other.example/", roles: { boss: ["*"], helper: ["x"] }, ownerRole: "boss", billingRole: "helper", notifyPermission: "x", contactRole: "helper" });
		const res = await (await crm.fetch("https://other.example/_emdash/api/plugins/crm/service/config", { headers: { "x-crm-service-key": CRM_KEY } })).json();
		expect(res.data).toMatchObject({ ok: true, order: ["boss", "helper"], ownerRole: "boss", billingRole: "helper", notifyPermission: "x", contactRole: "helper", timeZone: "UTC" });
		expect(res.data.roles.boss).toEqual(expect.arrayContaining(["people.manage", "x"]));
		expect(await post(fakeCrm(), "config")).toMatchObject({ ownerRole: "owner", billingRole: "billing", contactRole: "contact", notifyPermission: "notify" });
	});

	it("answers people with their current places, optionally with the organisations' details", async () => {
		const crm = fakeCrm();
		const a = crm.orgWithOwner("A", "Sam@A.example", { entries: ["listing:a"], plans: { "": "gold" }, notifyEmails: ["desk@a.example"] });
		const b = crm.orgWithOwner("B", "sam@a.example", { status: "archived" });
		const c = crm.addOrg({ name: "C" });
		crm.link(c, crm.addPerson("sam@a.example"), "contact", { ended: true });
		crm.links.push({ orgId: "gone", personId: crm.addPerson("sam@a.example"), role: "owner", jobTitle: null, primary: false, ended: false });
		const sam = await post(crm, "person", { email: "SAM@a.example" });
		expect(sam.person).toEqual({ id: crm.addPerson("sam@a.example"), name: "Sam", email: "sam@a.example" });
		expect(sam.links).toEqual([{ orgId: a, orgName: "A", orgStatus: "active", role: "owner", perms: expect.any(Array), jobTitle: null, primary: true }]);
		expect((await post(crm, "person", { email: "sam@a.example", withOrgs: true })).links[0]).toMatchObject({ entries: ["listing:a"], plans: { "": "gold" }, notifyEmails: ["desk@a.example"] });
		expect((await post(crm, "person", { id: sam.person.id })).person.name).toBe("Sam");
		expect(await post(crm, "person", { id: "per_x" })).toEqual({ ok: true, person: null, links: [] });
		expect(await post(crm, "person", {})).toEqual({ ok: true, person: null, links: [] });
		expect(crm.roleOf(b, "sam@a.example")).toBe("owner");
		expect(crm.roleOf(c, "sam@a.example")).toBeNull();
		expect(crm.roleOf(a, "nobody@a.example")).toBeNull();
		expect(crm.addPerson("new@a.example")).not.toBe(crm.addPerson("other@a.example"));
		expect([...crm.people.values()].find((p) => p.email === "new@a.example")!.name).toBe("new");
	});

	it("answers organisations, with people on request, entry owners and name searches", async () => {
		const crm = fakeCrm();
		const a = crm.orgWithOwner("Alpha", "sam@a.example", { entries: ["listing:a"] });
		crm.links.push({ orgId: a, personId: "per_missing", role: "contact", jobTitle: null, primary: false, ended: false });
		crm.addOrg({ id: "org_b", name: "Beta", status: "archived" });
		expect((await post(crm, "organisation", { id: a })).organisation).toMatchObject({ id: a, name: "Alpha", entries: ["listing:a"] });
		expect((await post(crm, "organisation", { id: a })).people).toBeUndefined();
		expect((await post(crm, "organisation", { id: a, people: true })).people).toEqual([
			{ personId: expect.any(String), name: "Sam", email: "sam@a.example", role: "owner", perms: expect.any(Array), jobTitle: null, primary: true },
			{ personId: "per_missing", name: "", email: "", role: "contact", perms: ["profile.update", "report.view"], jobTitle: null, primary: false },
		]);
		expect(await post(crm, "organisation", { id: "org_x" })).toEqual({ ok: true, organisation: null });
		expect(await post(crm, "entry-owner", { entry: "listing:a" })).toEqual({ ok: true, orgId: a, status: "active" });
		expect(await post(crm, "entry-owner", { entry: "listing:z" })).toEqual({ ok: true, orgId: null, status: null });
		expect(await post(crm, "entry-owner", { entry: "bad" })).toEqual({ ok: false, error: "INVALID_INPUT" });
		expect((await post(crm, "organisations", { q: "be" })).organisations).toEqual([{ id: "org_b", name: "Beta", status: "archived" }]);
		expect((await post(crm, "organisations", {})).organisations).toHaveLength(2);
	});

	it("answers the timeline newest first, members' lines by default, within a limit", async () => {
		const crm = fakeCrm();
		const a = crm.addOrg({ name: "A" });
		for (const [text, visibleToMember] of [
			["one", true],
			["staff only", false],
			["two", undefined],
			["three", true],
		] as const)
			expect(await post(crm, "activity", { orgId: a, kind: "note", text, by: "u1", ...(visibleToMember === undefined ? {} : { visibleToMember, byName: "Ed" }) })).toEqual({ ok: true });
		expect((await post(crm, "timeline", { orgId: a })).items.map((x: any) => x.text)).toEqual(["three", "one"]);
		expect((await post(crm, "timeline", { orgId: a, memberOnly: false, limit: 2 })).items).toEqual([
			{ kind: "note", text: "three", byName: "Ed", at: expect.any(String) },
			{ kind: "note", text: "two", byName: null, at: expect.any(String) },
		]);
		for (const limit of [0, 51, 1.5]) expect(await post(crm, "timeline", { orgId: a, limit })).toEqual({ ok: false, error: "INVALID_INPUT" });
		for (const bad of [{ kind: "shout" }, { text: 5 }, { text: "  " }, { text: "x".repeat(4001) }, { by: "x".repeat(81) }]) expect(await post(crm, "activity", { orgId: a, kind: "note", text: "t", by: null, ...bad })).toEqual({ ok: false, error: "INVALID_INPUT" });
		expect(await post(crm, "activity", { orgId: "org_x", kind: "note", text: "t", by: null })).toEqual({ ok: false, error: "NOT_FOUND" });
	});

	it("creates and updates organisations, refusing taken entries", async () => {
		const crm = fakeCrm();
		const a = crm.addOrg({ name: "A", entries: ["listing:a"] });
		expect(await post(crm, "organisation/create", { name: "B" })).toEqual({ ok: false, error: "INVALID_INPUT" });
		expect(await post(crm, "organisation/create", { name: "B", actor: "x".repeat(81) })).toEqual({ ok: false, error: "INVALID_INPUT" });
		expect(await post(crm, "organisation/create", { name: "B", entries: ["listing:a"], actor: "u" })).toEqual({ ok: false, error: "ENTRY_TAKEN" });
		const { id: b } = await post(crm, "organisation/create", { name: "B", actor: "u" });
		expect(crm.orgs.get(b)).toMatchObject({ name: "B", status: "prospect", entries: [] });
		expect(await post(crm, "organisation/update", { id: "org_x", actor: "u" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await post(crm, "organisation/update", { id: b, actor: "u", addEntries: ["listing:a"] })).toEqual({ ok: false, error: "ENTRY_TAKEN" });
		expect(await post(crm, "organisation/update", { id: b, actor: "u", website: "javascript:x" })).toEqual({ ok: false, error: "INVALID_INPUT" });
		expect(await post(crm, "organisation/update", { id: b, actor: "u", email: "", phone: "1", website: "", notifyEmails: ["A@B.example"], plans: { "": "gold" }, renewals: { "": "2027-10-27" }, addEntries: ["listing:b", "listing:b"], status: "active" })).toEqual({ ok: true, status: "active" });
		expect(crm.orgs.get(b)).toMatchObject({ email: null, phone: "1", website: null, notifyEmails: ["a@b.example"], plans: { "": "gold" }, renewals: { "": "2027-10-27" }, entries: ["listing:b", "listing:b"] });
		expect(await post(crm, "organisation/update", { id: b, actor: "u", website: "https://b.example", addEntries: ["listing:b"], status: "lapsed", statusFrom: ["prospect"] })).toEqual({ ok: true, status: "active" });
		expect(await post(crm, "organisation/update", { id: b, actor: "u", status: "lapsed", statusFrom: ["active"] })).toEqual({ ok: true, status: "lapsed" });
		expect(crm.orgs.get(a)!.entries).toEqual(["listing:a"]);
	});

	it("ensures people, and adds, changes and ends places as the CRM does", async () => {
		const crm = fakeCrm();
		const org = crm.addOrg({ name: "A" });
		const { id: sam, created } = await post(crm, "person/ensure", { email: "Sam@a.example", name: "Sam", actor: "u" });
		expect(created).toBe(true);
		expect(await post(crm, "person/ensure", { email: "sam@a.example", name: "Other", actor: "u" })).toEqual({ ok: true, id: sam, created: false });
		const { id: jo } = await post(crm, "person/ensure", { email: "jo@a.example", actor: "u" });
		expect(crm.people.get(jo)!.name).toBe("jo");
		const link = (body: Record<string, unknown>) => post(crm, "link", { orgId: org, actor: "u", ...body });
		expect(await link({ personId: sam, role: "wizard" })).toEqual({ ok: false, error: "ROLE_UNKNOWN" });
		expect(await link({ orgId: "org_x", personId: sam, role: "owner" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await link({ personId: sam, role: null })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await link({ personId: "per_x", role: "owner" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await link({ personId: sam, role: "owner", primary: "ifNone", jobTitle: "Boss" })).toEqual({ ok: true });
		expect(await link({ personId: jo, role: "owner", primary: "ifNone" })).toEqual({ ok: true });
		expect(crm.links.map((l) => [l.role, l.primary, l.jobTitle])).toEqual([
			["owner", true, "Boss"],
			["owner", false, null],
		]);
		expect(await link({ personId: jo, role: "contact", mode: "add" })).toEqual({ ok: false, error: "ALREADY_MEMBER" });
		expect(await link({ personId: jo, role: "owner" })).toEqual({ ok: true });
		expect(await link({ personId: jo, role: "contact" })).toEqual({ ok: true });
		expect(await link({ personId: sam, role: "manager" })).toEqual({ ok: false, error: "LAST_OWNER" });
		expect(await link({ personId: jo, role: null })).toEqual({ ok: true });
		expect(crm.roleOf(org, "jo@a.example")).toBeNull();
		expect(await link({ personId: jo, role: "contact" })).toEqual({ ok: true });
		expect(crm.links.at(-1)).toMatchObject({ role: "contact", primary: false });
		const max = crm.addPerson("max@a.example");
		expect(await link({ personId: max, role: "billing", primary: true })).toEqual({ ok: true });
		expect(crm.links.at(-1)).toMatchObject({ role: "billing", primary: true });
		// A place in a role the CRM no longer knows carries no permissions.
		crm.link(org, crm.addPerson("old@a.example"), "retired");
		expect((await post(crm, "organisation", { id: org, people: true })).people.at(-1)).toMatchObject({ role: "retired", perms: [] });
	});

	it("records audit lines and events, refusing the CRM's own event names", async () => {
		const crm = fakeCrm();
		expect(await post(crm, "record", { actor: "u", action: "claim.approve", target: "clm_1", event: "claims.claim.approved", data: { a: 1 } })).toEqual({ ok: true });
		expect(await post(crm, "record", { actor: "u", action: "Bad Action", target: "x" })).toEqual({ ok: false, error: "INVALID_INPUT" });
		expect(await post(crm, "record", { actor: "u", action: "x", target: "x", event: "crm.person.created" })).toEqual({ ok: false, error: "INVALID_INPUT" });
		expect(await post(crm, "record", { actor: "u", action: "x", target: "x", event: "noplugin" })).toEqual({ ok: false, error: "INVALID_INPUT" });
		expect(crm.records).toEqual([{ actor: "u", action: "claim.approve", target: "clm_1", event: "claims.claim.approved", data: { a: 1 } }]);
	});
});
