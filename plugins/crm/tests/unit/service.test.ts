import { describe, expect, it } from "vitest";

import { ADMIN, BUDGET, measured, orgWithOwner, page, rows, service, setup, staff, submit, text } from "./helpers";
import { SIBLING_EVENTS, knownEvents } from "../../src/service";

const SAM = "sam@hooky.example";

/** An organisation with Sam as owner, and Sam's person id. */
async function withOrg(settings: Record<string, unknown> = {}) {
	const t = await setup(settings);
	const orgId = await orgWithOwner(t, "Hook Norton Brewery", SAM);
	const samId = rows<any>(t, "people").find((p) => p.data.email === SAM)!.id as string;
	return { t, orgId, samId };
}

describe("service key", () => {
	const routes = ["config", "person", "organisation", "organisations", "entry-owner", "timeline", "organisation/create", "organisation/update", "person/ensure", "link", "activity", "record"];

	it("refuses every service route without the key, with the wrong key, or when the CRM has none", async () => {
		const t = await setup();
		for (const r of routes) {
			expect(await service(t, r, {}, null)).toEqual({ ok: false, error: "SERVICE_KEY" });
			expect(await service(t, r, {}, "wrong-key")).toEqual({ ok: false, error: "SERVICE_KEY" });
		}
		// No Service key set: nobody gets in, not even with an empty header.
		const none = await setup({ serviceKey: "" });
		expect(await service(none, "config", {}, "")).toEqual({ ok: false, error: "SERVICE_KEY" });
		expect(await service(none, "config", {})).toEqual({ ok: false, error: "SERVICE_KEY" });
	});

	it("validates input after the key, with field codes", async () => {
		const t = await setup();
		const bad: Array<[string, unknown]> = [
			["person", { email: "not an email" }],
			["person", {}],
			["organisation", { id: "" }],
			["organisations", { q: 5 }],
			["entry-owner", { entry: "Not A Ref" }],
			["organisation/create", { name: "", actor: "system" }],
			["organisation/create", { name: "No actor" }],
			["organisation/update", { id: "org_x", actor: "system", website: "javascript:alert(1)" }],
			["organisation/update", { id: "org_x", actor: "system", status: "sideways" }],
			["person/ensure", { email: "nope", actor: "system" }],
			["link", { orgId: "org_x", personId: "per_x", actor: "system" }],
			["activity", { orgId: "org_x", kind: "gossip", text: "x", by: null }],
			["activity", { orgId: "org_x", kind: "note", text: " ", by: null }],
			["record", { actor: "system", action: "Bad Action", target: "x" }],
			["record", { actor: "system", action: "ok", target: "x", event: "noDots" }],
		];
		for (const [r, input] of bad) expect(await service(t, r, input), r).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(await service(t, "person", "not an object")).toMatchObject({ ok: false, error: "INVALID_INPUT" });
	});
});

describe("service reads", () => {
	it("config: roles with '*' expanded, rank order, the role settings and the time zone", async () => {
		const t = await setup({ timeZone: "Europe/London", billingRole: "accounts", roles: JSON.stringify({ boss: ["*"], accounts: ["billing.view"], staff: ["listing.update"] }), ownerRole: "boss", contactRole: "staff" });
		const res = await service(t, "config", { ignored: true });
		expect(res).toMatchObject({ ok: true, order: ["boss", "accounts", "staff"], ownerRole: "boss", billingRole: "accounts", contactRole: "staff", notifyPermission: "notify", timeZone: "Europe/London" });
		expect(res.roles.accounts).toEqual(["billing.view"]);
		expect(res.roles.boss).toEqual(expect.arrayContaining(["profile.update", "billing.view", "listing.update", "notify"]));
		expect(res.roles.boss).not.toContain("*");
		const defaults = await service(await setup(), "config");
		expect(defaults.order).toEqual(["owner", "manager", "billing", "contact"]);
	});

	it("person: by email or id, with current links in organisations that aren't archived", async () => {
		const { t, orgId, samId } = await withOrg();
		const other = await orgWithOwner(t, "Other Ltd", "boss@other.example");
		await submit(t, `add_person:${other}`, { email: SAM, role: "manager", jobTitle: "GM" });
		const gone = await orgWithOwner(t, "Gone Ltd", "boss@gone.example");
		await submit(t, `add_person:${gone}`, { email: SAM, role: "contact" });
		await staff(t, "organisations/update", { id: gone, status: "archived" });

		const { result: byEmail, calls } = await measured(t, () => service(t, "person", { email: "SAM@hooky.example" }));
		expect(calls).toBeLessThanOrEqual(BUDGET);
		expect(byEmail.person).toEqual({ id: samId, name: "Sam", email: SAM });
		expect(byEmail.links).toHaveLength(2);
		expect(byEmail.links.find((l: any) => l.orgId === orgId)).toMatchObject({ orgName: "Hook Norton Brewery", orgStatus: "prospect", role: "owner", primary: true, jobTitle: null });
		expect(byEmail.links.find((l: any) => l.orgId === orgId).perms).toContain("people.manage");
		expect(byEmail.links.find((l: any) => l.orgId === other)).toMatchObject({ role: "manager", jobTitle: "GM", primary: false });

		const byId = await service(t, "person", { id: samId });
		expect(byId.person.email).toBe(SAM);
		expect(byId.links).toHaveLength(2);
		expect(await service(t, "person", { email: "nobody@x.example" })).toEqual({ ok: true, person: null, links: [] });
		expect(await service(t, "person", { id: "per_missing" })).toEqual({ ok: true, person: null, links: [] });
	});

	it("organisation: one record with plans, optionally with its people and their permissions", async () => {
		const { t, orgId, samId } = await withOrg();
		await staff(t, "organisations/update", { id: orgId, entries: ["listing:one"], notifyEmails: ["bookings@hooky.example"] });
		const bare = await service(t, "organisation", { id: orgId });
		expect(bare.organisation).toEqual({ id: orgId, name: "Hook Norton Brewery", status: "prospect", email: "hello@hooky.example", phone: null, website: "https://hooky.example", address: null, entries: ["listing:one"], notifyEmails: ["bookings@hooky.example"], plans: {}, renewals: {} });
		expect(bare).not.toHaveProperty("people");
		const full = await service(t, "organisation", { id: orgId, people: true });
		expect(full.people).toEqual([{ personId: samId, name: "Sam", email: SAM, role: "owner", perms: expect.arrayContaining(["people.manage"]), jobTitle: null, primary: true }]);
		expect(await service(t, "organisation", { id: "org_missing", people: true })).toEqual({ ok: true, organisation: null });
		// A link to a person whose record has gone still lists, without a name.
		await t.storage.people!.delete(samId);
		expect((await service(t, "organisation", { id: orgId, people: true })).people[0]).toMatchObject({ personId: samId, name: "", email: "" });
	});

	it("entry-owner: which organisation runs an entry", async () => {
		const { t, orgId } = await withOrg();
		await staff(t, "organisations/update", { id: orgId, entries: ["listing:one"] });
		expect(await service(t, "entry-owner", { entry: "listing:one" })).toEqual({ ok: true, orgId, status: "prospect" });
		expect(await service(t, "entry-owner", { entry: "listing:two" })).toEqual({ ok: true, orgId: null, status: null });
		await staff(t, "organisations/update", { id: orgId, status: "archived" });
		expect(await service(t, "entry-owner", { entry: "listing:one" })).toEqual({ ok: true, orgId, status: "archived" });
		// An index entry whose organisation has gone answers as if nobody runs it.
		await t.storage.organisations!.delete(orgId);
		expect(await service(t, "entry-owner", { entry: "listing:one" })).toEqual({ ok: true, orgId: null, status: null });
	});

	it("person withOrgs: each organisation's entries, plans and notification addresses", async () => {
		const { t, orgId } = await withOrg();
		await staff(t, "organisations/update", { id: orgId, entries: ["listing:one"], notifyEmails: ["bookings@hooky.example"] });
		await service(t, "organisation/update", { id: orgId, plans: { "": "gold" }, renewals: { "": "2027-10-27" }, actor: "system" });
		const res = await service(t, "person", { email: SAM, withOrgs: true });
		expect(res.links[0]).toMatchObject({ orgId, entries: ["listing:one"], plans: { "": "gold" }, renewals: { "": "2027-10-27" }, notifyEmails: ["bookings@hooky.example"] });
		expect((await service(t, "organisation", { id: orgId })).organisation.renewals).toEqual({ "": "2027-10-27" });
		expect(await service(t, "organisation/update", { id: orgId, renewals: { "": "27/10/2027" }, actor: "system" })).toMatchObject({ ok: false });
		await t.storage.organisations!.put(orgId, { ...((await t.storage.organisations!.get(orgId)) as object), plans: undefined, renewals: undefined });
		expect((await service(t, "person", { email: SAM, withOrgs: true })).links[0]).toMatchObject({ plans: {}, renewals: {} });
		expect((await service(t, "person", { email: SAM })).links[0]).not.toHaveProperty("entries");
	});

	it("timeline: newest first, members' lines by default, everything on request, capped", async () => {
		const { t, orgId } = await withOrg();
		await service(t, "activity", { orgId, kind: "note", text: "Internal", by: "usr_1", byName: "Alex" });
		await service(t, "activity", { orgId, kind: "member", text: "Hello", by: "member:per_1", byName: "Sam", visibleToMember: true });
		await service(t, "activity", { orgId, kind: "system", text: "Joined", by: "system", visibleToMember: true });
		const shown = await service(t, "timeline", { orgId });
		expect(shown.items.map((i: any) => i.text)).toEqual(expect.arrayContaining(["Hello", "Joined"]));
		expect(shown.items.map((i: any) => i.text)).not.toContain("Internal");
		// Lines written in the same millisecond may come back in either order; each has exactly these fields.
		for (const item of shown.items) expect(Object.keys(item).sort()).toEqual(["at", "byName", "kind", "text"]);
		const all = await service(t, "timeline", { orgId, memberOnly: false, limit: 1 });
		expect(all.items).toHaveLength(1);
		expect((await service(t, "timeline", { orgId, memberOnly: false })).items.map((i: any) => i.text)).toContain("Internal");
		expect(await service(t, "timeline", { orgId: "org_missing" })).toEqual({ ok: true, items: [] });
	});

	it("organisations: name-prefix search for pickers, with a cursor", async () => {
		const t = await setup();
		for (let i = 0; i < 52; i++) await t.storage.organisations!.put(`org_${String(i).padStart(2, "0")}`, { name: `Org ${i}`, nameKey: `org ${String(i).padStart(2, "0")}`, status: "active", email: null, phone: null, website: null, address: null, tags: [], entries: [], notifyEmails: [], custom: {}, createdAt: "", updatedAt: "" });
		await staff(t, "organisations/create", { name: "Zeta" });
		const first = await service(t, "organisations", {});
		expect(first.organisations).toHaveLength(50);
		expect(first.organisations[0]).toEqual({ id: "org_00", name: "Org 0", status: "active" });
		expect(first.cursor).toBeTruthy();
		const next = await service(t, "organisations", { cursor: first.cursor });
		expect(next.organisations.map((o: any) => o.name)).toEqual(["Org 50", "Org 51", "Zeta"]);
		expect(next.cursor).toBeNull();
		expect((await service(t, "organisations", { q: " ZE " })).organisations.map((o: any) => o.name)).toEqual(["Zeta"]);
	});
});

describe("service writes", () => {
	it("organisation/create: made on someone's behalf, so required custom fields may be empty", async () => {
		const t = await setup({ orgFields: JSON.stringify([{ key: "sector", label: "Sector", type: "text", required: true }]) });
		const res = await service(t, "organisation/create", { name: "The Bell", entries: ["listing:bell"], actor: "member:per_1" });
		expect(res).toEqual({ ok: true, id: expect.stringMatching(/^org_/) });
		expect(rows<any>(t, "organisations")[0]!.data).toMatchObject({ name: "The Bell", entries: ["listing:bell"], status: "prospect" });
		expect(await t.kv.get("entry:listing:bell")).toBe(res.id);
		expect(rows<any>(t, "audit").find((a) => a.data.action === "organisation.create")!.data.actor).toBe("member:per_1");
		expect(await service(t, "organisation/create", { name: "Rival", entries: ["listing:bell"], actor: "system" })).toEqual({ ok: false, error: "ENTRY_TAKEN" });
		expect((await service(t, "organisation/create", { name: "No entries", actor: "system" })).ok).toBe(true);
	});

	it("organisation/update: details, plans and added entries, audited as the actor", async () => {
		const { t, orgId } = await withOrg();
		await staff(t, "organisations/update", { id: orgId, entries: ["listing:a"] });
		const res = await service(t, "organisation/update", { id: orgId, actor: "member:per_9", email: "New@Hooky.example", phone: "01608 000000", website: "", notifyEmails: ["a@hooky.example"], addEntries: ["listing:a", "listing:b"], plans: { north: "gold" } });
		expect(res).toEqual({ ok: true, status: "prospect" });
		const org = rows<any>(t, "organisations").find((o) => o.id === orgId)!.data;
		expect(org).toMatchObject({ email: "new@hooky.example", phone: "01608 000000", website: null, notifyEmails: ["a@hooky.example"], entries: ["listing:a", "listing:b"], plans: { north: "gold" } });
		expect(await t.kv.get("entry:listing:b")).toBe(orgId);
		const audit = rows<any>(t, "audit").filter((a) => a.data.action === "organisation.update").at(-1)!.data;
		expect(audit).toMatchObject({ actor: "member:per_9", after: { plans: { north: "gold" } } });
		// Plans are replaced, not merged.
		await service(t, "organisation/update", { id: orgId, actor: "system", plans: { south: "silver" } });
		expect((await service(t, "organisation", { id: orgId })).organisation.plans).toEqual({ south: "silver" });
		await service(t, "organisation/update", { id: orgId, actor: "system", plans: {} });
		expect((await service(t, "organisation", { id: orgId })).organisation.plans).toEqual({});
	});

	it("organisation/update: refuses an entry another organisation runs, and unknown organisations", async () => {
		const { t, orgId } = await withOrg();
		const other = await staff(t, "organisations/create", { name: "Other", entries: ["listing:taken"] });
		expect(await service(t, "organisation/update", { id: orgId, actor: "system", addEntries: ["listing:taken"] })).toEqual({ ok: false, error: "ENTRY_TAKEN" });
		expect(rows<any>(t, "organisations").find((o) => o.id === orgId)!.data.entries).toEqual([]);
		expect(await t.kv.get("entry:listing:taken")).toBe(other.id);
		expect(await service(t, "organisation/update", { id: "org_missing", actor: "system", phone: "1" })).toEqual({ ok: false, error: "NOT_FOUND" });
	});

	it("organisation/update: status always, or only from the statuses given", async () => {
		const { t, orgId } = await withOrg();
		expect(await service(t, "organisation/update", { id: orgId, actor: "system", status: "lapsed", statusFrom: ["active"] })).toEqual({ ok: true, status: "prospect" });
		expect(await service(t, "organisation/update", { id: orgId, actor: "system", status: "active", statusFrom: ["prospect", "lapsed"] })).toEqual({ ok: true, status: "active" });
		expect(await service(t, "organisation/update", { id: orgId, actor: "system", status: "lapsed" })).toEqual({ ok: true, status: "lapsed" });
		// Archiving through the service sends the archived event.
		await submit(t, "kit:webhook_add", { url: "https://hooks.example.net/crm", events: "crm.organisation.*" }, ADMIN);
		await service(t, "organisation/update", { id: orgId, actor: "system", status: "archived" });
		expect(rows<any>(t, "deliveries").map((d) => d.data.event)).toEqual(["crm.organisation.archived"]);
	});

	it("organisation/update: nothing to change writes nothing", async () => {
		const { t, orgId } = await withOrg();
		await staff(t, "organisations/update", { id: orgId, entries: ["listing:a"] });
		const audits = rows(t, "audit").length;
		const { result, calls } = await measured(t, () => service(t, "organisation/update", { id: orgId, actor: "system", addEntries: ["listing:a"] }));
		expect(result).toEqual({ ok: true, status: "prospect" });
		expect(await service(t, "organisation/update", { id: orgId, actor: "system", status: "active", statusFrom: ["lapsed"] })).toEqual({ ok: true, status: "prospect" });
		expect(await service(t, "organisation/update", { id: orgId, actor: "system" })).toEqual({ ok: true, status: "prospect" });
		expect(rows(t, "audit")).toHaveLength(audits);
		expect(calls).toBeLessThanOrEqual(4);
	});

	it("person/ensure: finds by email or adds, never changing someone who exists", async () => {
		const t = await setup({ personFields: JSON.stringify([{ key: "age", label: "Age", type: "number", required: true }]) });
		const made = await service(t, "person/ensure", { email: "Jo@Example.org", name: "Jo", actor: "system" });
		expect(made).toEqual({ ok: true, id: expect.stringMatching(/^per_/), created: true });
		expect(rows<any>(t, "people")[0]!.data).toMatchObject({ email: "jo@example.org", name: "Jo" });
		expect(await service(t, "person/ensure", { email: "jo@example.org", name: "Renamed", actor: "system" })).toEqual({ ok: true, id: made.id, created: false });
		expect(rows<any>(t, "people")[0]!.data.name).toBe("Jo");
		// No name: the email stands in.
		const bare = await service(t, "person/ensure", { email: "x@example.org", actor: "system" });
		expect(rows<any>(t, "people").find((p) => p.id === bare.id)!.data.name).toBe("x@example.org");
	});

	it("activity: a line on an organisation's timeline, for existing organisations only", async () => {
		const { t, orgId } = await withOrg();
		expect(await service(t, "activity", { orgId, kind: "system", text: "Membership paid", by: null })).toEqual({ ok: true });
		expect(await service(t, "activity", { orgId, kind: "member", text: "New hours", by: "member:per_1", byName: "Sam", visibleToMember: true })).toEqual({ ok: true });
		const log = rows<any>(t, "activities").map((a) => a.data);
		expect(log.find((a) => a.text === "Membership paid")).toMatchObject({ kind: "system", by: null, byName: null, visibleToMember: false, orgId });
		expect(log.find((a) => a.text === "New hours")).toMatchObject({ kind: "member", by: "member:per_1", byName: "Sam", visibleToMember: true });
		expect(await service(t, "activity", { orgId: "org_missing", kind: "note", text: "x", by: null })).toEqual({ ok: false, error: "NOT_FOUND" });
	});
});

describe("service link modes", () => {
	it("add mode refuses an existing place, and ifNone makes primary only without one", async () => {
		const { t, orgId, samId } = await withOrg();
		expect(await service(t, "link", { orgId, personId: samId, role: "manager", mode: "add", actor: "system" })).toEqual({ ok: false, error: "ALREADY_MEMBER" });
		const jo = await service(t, "person/ensure", { email: "jo@hooky.example", actor: "system" });
		expect(await service(t, "link", { orgId, personId: jo.id, role: "contact", primary: "ifNone", mode: "add", actor: "system" })).toEqual({ ok: true });
		expect(rows<any>(t, "links").find((l) => l.data.personId === jo.id)!.data.primary).toBe(false);
		const empty = await service(t, "organisation/create", { name: "Empty Ltd", actor: "system" });
		expect(await service(t, "link", { orgId: empty.id, personId: jo.id, role: "owner", primary: "ifNone", actor: "system" })).toEqual({ ok: true });
		expect(rows<any>(t, "links").find((l) => l.data.orgId === empty.id)!.data.primary).toBe(true);
	});
});

describe("service link", () => {
	it("adds a person in a role, with a job title and primary flag", async () => {
		const { t, orgId } = await withOrg();
		const jo = await service(t, "person/ensure", { email: "jo@hooky.example", name: "Jo", actor: "system" });
		expect(await service(t, "link", { orgId, personId: jo.id, role: "manager", jobTitle: "GM", primary: true, actor: "member:per_1" })).toEqual({ ok: true });
		expect(rows<any>(t, "links").find((l) => l.data.personId === jo.id)!.data).toMatchObject({ orgId, role: "manager", jobTitle: "GM", primary: true, until: null });
		expect(rows<any>(t, "audit").find((a) => a.data.action === "link.create" && a.data.target.endsWith(jo.id))!.data.actor).toBe("member:per_1");
		const max = await service(t, "person/ensure", { email: "max@hooky.example", actor: "system" });
		await service(t, "link", { orgId, personId: max.id, role: "contact", actor: "system" });
		expect(rows<any>(t, "links").find((l) => l.data.personId === max.id)!.data).toMatchObject({ jobTitle: null, primary: false });
	});

	it("changes a role, leaves the same role alone, and ends a place; a person can be added back", async () => {
		const { t, orgId } = await withOrg();
		const jo = await service(t, "person/ensure", { email: "jo@hooky.example", actor: "system" });
		await service(t, "link", { orgId, personId: jo.id, role: "contact", actor: "system" });
		expect(await service(t, "link", { orgId, personId: jo.id, role: "manager", actor: "system" })).toEqual({ ok: true });
		const link = () => rows<any>(t, "links").find((l) => l.data.personId === jo.id)!.data;
		expect(link().role).toBe("manager");
		const audits = rows(t, "audit").length;
		expect(await service(t, "link", { orgId, personId: jo.id, role: "manager", actor: "system" })).toEqual({ ok: true });
		expect(rows(t, "audit")).toHaveLength(audits);
		expect(await service(t, "link", { orgId, personId: jo.id, role: null, actor: "system" })).toEqual({ ok: true });
		expect(link().until).toBeTruthy();
		expect((await service(t, "person", { id: jo.id })).links).toEqual([]);
		// Ending a place that's already ended finds nothing to end.
		expect(await service(t, "link", { orgId, personId: jo.id, role: null, actor: "system" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await service(t, "link", { orgId, personId: jo.id, role: "contact", actor: "system" })).toEqual({ ok: true });
		expect(link()).toMatchObject({ role: "contact", until: null });
		expect(rows<any>(t, "links").filter((l) => l.data.personId === jo.id)).toHaveLength(1);
	});

	it("never ends or demotes the last owner, but lets one of two owners go", async () => {
		const { t, orgId, samId } = await withOrg();
		expect(await service(t, "link", { orgId, personId: samId, role: "manager", actor: "system" })).toEqual({ ok: false, error: "LAST_OWNER" });
		expect(await service(t, "link", { orgId, personId: samId, role: null, actor: "system" })).toEqual({ ok: false, error: "LAST_OWNER" });
		const jo = await service(t, "person/ensure", { email: "jo@hooky.example", actor: "system" });
		await service(t, "link", { orgId, personId: jo.id, role: "owner", actor: "system" });
		expect(await service(t, "link", { orgId, personId: samId, role: "manager", actor: "system" })).toEqual({ ok: true });
		expect(await service(t, "link", { orgId, personId: jo.id, role: null, actor: "system" })).toEqual({ ok: false, error: "LAST_OWNER" });
	});

	it("refuses unknown roles, organisations and people", async () => {
		const { t, orgId, samId } = await withOrg();
		expect(await service(t, "link", { orgId, personId: samId, role: "wizard", actor: "system" })).toEqual({ ok: false, error: "ROLE_UNKNOWN" });
		expect(await service(t, "link", { orgId: "org_missing", personId: samId, role: "contact", actor: "system" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await service(t, "link", { orgId, personId: "per_missing", role: "contact", actor: "system" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await service(t, "link", { orgId, personId: "per_missing", role: null, actor: "system" })).toEqual({ ok: false, error: "NOT_FOUND" });
	});
});

describe("service record", () => {
	it("writes the CRM's audit trail and queues the event for the CRM's webhooks", async () => {
		const t = await setup();
		await t.storage.webhooks!.put("whe_1", { url: "https://hooks.example.net/crm", events: ["memberships.*"], active: true, description: null, createdAt: "" });
		const { result, calls } = await measured(t, () => service(t, "record", { actor: "user_editor", action: "membership.term.pay", target: "trm_1", before: { status: "pending" }, after: { status: "active" }, event: "memberships.term.activated", data: { id: "trm_1" } }));
		expect(result).toEqual({ ok: true });
		expect(calls).toBeLessThanOrEqual(BUDGET);
		expect(rows<any>(t, "audit").at(-1)!.data).toMatchObject({ actor: "user_editor", action: "membership.term.pay", target: "trm_1", before: { status: "pending" }, after: { status: "active" } });
		const [delivery] = rows<any>(t, "deliveries");
		expect(delivery!.data).toMatchObject({ event: "memberships.term.activated", url: "https://hooks.example.net/crm", status: "pending" });
		expect(JSON.parse(delivery!.data.body).data).toEqual({ id: "trm_1" });
		// Without an event, or with no data: audit only, or an empty payload.
		await service(t, "record", { actor: "system", action: "claim.approve", target: "clm_1" });
		expect(rows(t, "deliveries")).toHaveLength(1);
		await service(t, "record", { actor: "system", action: "x", target: "y", event: "memberships.term.lapsed" });
		expect(JSON.parse(rows<any>(t, "deliveries").at(-1)!.data.body).data).toEqual({});
	});

	it("refuses events in the CRM's own namespace", async () => {
		const t = await setup();
		expect(await service(t, "record", { actor: "system", action: "x", target: "y", event: "crm.organisation.created" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(rows(t, "audit")).toHaveLength(0);
	});

	it("remembers new event names, so the webhook screen accepts them", async () => {
		const t = await setup();
		expect(await knownEvents(t.ctx)).toEqual(SIBLING_EVENTS);
		// Before any arrive, an administrator can't subscribe to an event nobody has sent.
		expect((await submit(t, "kit:webhook_add", { url: "https://hooks.example.net/c", events: "claims.claim.approved" }, ADMIN)).toast).toMatchObject({ type: "error" });
		// Memberships' events are offered from the start.
		expect((await submit(t, "kit:webhook_add", { url: "https://hooks.example.net/m", events: "memberships.term.created" }, ADMIN)).toast).toMatchObject({ type: "success" });

		await service(t, "record", { actor: "system", action: "claim.approve", target: "clm_1", event: "claims.claim.approved" });
		await service(t, "record", { actor: "system", action: "claim.approve", target: "clm_2", event: "claims.claim.approved" });
		await service(t, "record", { actor: "system", action: "term.create", target: "trm_1", event: "memberships.term.created" });
		expect(await t.kv.get("service:events")).toEqual(["claims.claim.approved"]);
		expect(await knownEvents(t.ctx)).toEqual([...SIBLING_EVENTS, "claims.claim.approved"]);
		expect(text(await page(t, "/webhooks", ADMIN))).toContain("claims.claim.approved");
		expect((await submit(t, "kit:webhook_add", { url: "https://hooks.example.net/c", events: "claims.*" }, ADMIN)).toast).toMatchObject({ type: "success" });
		await service(t, "record", { actor: "system", action: "claim.approve", target: "clm_3", event: "claims.claim.approved" });
		expect(rows<any>(t, "deliveries").map((d) => d.data.event)).toEqual(["memberships.term.created", "claims.claim.approved"]);
	});

	it("keeps at most 50 remembered names", async () => {
		const t = await setup();
		await t.kv.set("service:events", Array.from({ length: 50 }, (_, i) => `other.event_${i}`));
		await service(t, "record", { actor: "system", action: "x", target: "y", event: "other.one_more" });
		expect(await t.kv.get<string[]>("service:events")).toHaveLength(50);
		expect(await knownEvents(t.ctx)).not.toContain("other.one_more");
	});
});
