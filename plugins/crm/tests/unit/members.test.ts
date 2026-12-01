import { describe, expect, it } from "vitest";

import { signPass, verifyPass } from "../../src/assertion";
import { BUDGET, PASS_KEY, asMember, keyed, measured, orgWithOwner, plugin, rows, setup, staff, submit } from "./helpers";
import { callRoute } from "@cherwell/emdash-testing";

const OWNER = "sam@hooky.example";

describe("member area", () => {
	it("lists the caller's organisations with a signed, expiring pass, within budget", async () => {
		const t = await setup({ passMinutes: 30 });
		const orgId = await orgWithOwner(t, "Hooky", OWNER, { entries: ["listing:one"] });
		await staff(t, "memberships/record", { memberId: orgId, plan: "gold", paid: true });
		const { result: me, calls } = await measured(t, () => asMember(t, "member/me", "SAM@hooky.example"));
		expect(calls).toBeLessThanOrEqual(BUDGET);
		expect(me).toMatchObject({ ok: true, known: true, person: { email: OWNER } });
		const org = me.orgs[0];
		expect(org).toMatchObject({ orgId, orgName: "Hooky", role: "owner", plans: { "": "gold" }, entries: ["listing:one"] });
		const pass = await verifyPass(org.pass, PASS_KEY);
		expect(pass).toMatchObject({ aud: "crm-member", sub: OWNER, org: orgId, notify: [OWNER] });
		// The pass lifetime is a setting.
		expect(pass!.exp - pass!.iat).toBe(30 * 60);
		expect(await asMember(t, "member/me", "stranger@nowhere.example")).toEqual({ ok: true, known: false, orgs: [] });
	});

	it("uses the organisation's own notify list, hides archived organisations and issues no pass without a key", async () => {
		const t = await setup({ passKey: "" });
		const a = await orgWithOwner(t, "A", OWNER, { notifyEmails: ["desk@a.example"] });
		const b = await orgWithOwner(t, "B", OWNER);
		await staff(t, "organisations/update", { id: b, status: "archived" });
		const me = await asMember(t, "member/me", OWNER);
		expect(me.orgs.map((o: any) => o.orgId)).toEqual([a]);
		expect(me.orgs[0].pass).toBeNull();
	});

	it("needs a signed-in user", async () => {
		const t = await setup();
		expect(await callRoute(t, plugin, "member/me", {}, {})).toEqual({ ok: false, error: "SIGN_IN_REQUIRED" });
	});

	it("keeps organisations apart: no reading, editing, inviting or messaging another's", async () => {
		const t = await setup();
		const mine = await orgWithOwner(t, "Mine", OWNER);
		const theirs = await orgWithOwner(t, "Theirs", "other@theirs.example");
		for (const [route, input] of [
			["member/org", { orgId: theirs }],
			["member/org/update", { orgId: theirs, phone: "1" }],
			["member/people/invite", { orgId: theirs, email: "x@x.example", role: "contact" }],
			["member/people/role", { orgId: theirs, personId: "per_x", role: "contact" }],
			["member/contact", { orgId: theirs, message: "hi" }],
		] as const) {
			expect(await asMember(t, route, OWNER, input)).toEqual({ ok: false, error: "FORBIDDEN" });
		}
		expect(await asMember(t, "member/org", "nobody@x.example", { orgId: mine })).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await asMember(t, "member/org", OWNER, {})).toMatchObject({ error: "INVALID_INPUT" });
	});

	// Bug: `member/me` hid archived organisations, but every other member route still let their former
	// members read and change them. An archived organisation is now closed to its members everywhere.
	it("closes an archived organisation to its members", async () => {
		const t = await setup();
		const orgId = await orgWithOwner(t, "Closed", OWNER);
		await staff(t, "organisations/update", { id: orgId, status: "archived" });
		expect(await asMember(t, "member/org", OWNER, { orgId })).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await asMember(t, "member/org/update", OWNER, { orgId, phone: "999" })).toEqual({ ok: false, error: "FORBIDDEN" });
	});

	it("shows an owner people, terms and only member-visible timeline entries, with staff names", async () => {
		const t = await setup();
		const orgId = await orgWithOwner(t, "Hooky", OWNER);
		await staff(t, "memberships/record", { memberId: orgId, plan: "silver" });
		await staff(t, "activities/add", { orgId, text: "Internal only" });
		await staff(t, "activities/add", { orgId, text: "Welcome aboard", visibleToMember: true });
		t.storage.activities!.rows.forEach((r: any) => {
			if (r.data.text === "Welcome aboard") r.data.byName = null;
		});
		const { result: view, calls } = await measured(t, () => asMember(t, "member/org", OWNER, { orgId }));
		expect(calls).toBeLessThanOrEqual(BUDGET);
		expect(view.you).toMatchObject({ role: "owner" });
		expect(view.people).toEqual([expect.objectContaining({ email: OWNER, role: "owner" })]);
		expect(view.memberships).toEqual([expect.objectContaining({ plan: "silver", status: "pending" })]);
		const texts = view.timeline.map((x: any) => x.text);
		expect(texts).toContain("Welcome aboard");
		expect(texts).not.toContain("Internal only");
		expect(view.timeline.find((x: any) => x.text === "Welcome aboard").by).toBe("The team");
		expect(JSON.stringify(view)).not.toContain("ed@example.com");
	});

	it("gives a contact a narrower view: no people, no terms, no notify list", async () => {
		const t = await setup();
		const orgId = await orgWithOwner(t, "Hooky", OWNER, { notifyEmails: ["desk@hooky.example"] });
		await asMember(t, "member/people/invite", OWNER, { orgId, email: "cara@hooky.example", role: "contact" });
		const view = await asMember(t, "member/org", "cara@hooky.example", { orgId });
		expect(view).toMatchObject({ people: [], memberships: [], organisation: { notifyEmails: [] }, you: { role: "contact" } });
		expect(await asMember(t, "member/org/update", "cara@hooky.example", { orgId, phone: "1" })).toEqual({ ok: false, error: "FORBIDDEN" });
	});

	it("lets an owner update contact details, logged on the timeline", async () => {
		const t = await setup();
		const orgId = await orgWithOwner(t, "Hooky", OWNER);
		expect(await asMember(t, "member/org/update", OWNER, { orgId, phone: "01608 000000", website: "https://new.example", notifyEmails: ["A@B.example"] })).toEqual({ ok: true });
		const org = (await staff(t, "organisations/get", { id: orgId })).organisation;
		expect(org).toMatchObject({ phone: "01608 000000", website: "https://new.example", notifyEmails: ["a@b.example"] });
		expect(rows<any>(t, "activities").some((a) => a.data.kind === "member" && a.data.text === "Contact details updated")).toBe(true);
		expect(await asMember(t, "member/org/update", OWNER, { orgId, website: "javascript:alert(1)" })).toMatchObject({ error: "INVALID_INPUT" });
	});

	it("invites colleagues up to the inviter's role, never twice, within a daily limit from settings", async () => {
		const t = await setup({ inviteLimit: 2, personFields: JSON.stringify([{ key: "badge", label: "Badge", type: "text", required: true }]) });
		const orgId = await orgWithOwner(t, "Hooky", OWNER);
		expect(await asMember(t, "member/people/invite", OWNER, { orgId, email: "Max@hooky.example", name: "Max", role: "manager", jobTitle: "GM" })).toEqual({ ok: true, email: "max@hooky.example" });
		// A manager can't invite an owner; unknown roles are refused.
		expect(await asMember(t, "member/people/invite", "max@hooky.example", { orgId, email: "o@x.example", role: "owner" })).toEqual({ ok: false, error: "ROLE_TOO_HIGH" });
		expect(await asMember(t, "member/people/invite", OWNER, { orgId, email: "o@x.example", role: "emperor" })).toEqual({ ok: false, error: "ROLE_UNKNOWN" });
		expect(await asMember(t, "member/people/invite", OWNER, { orgId, email: "max@hooky.example", role: "contact" })).toEqual({ ok: false, error: "RATE_LIMITED" });
		// The limit is per inviter: Max still has invitations left today.
		expect(await asMember(t, "member/people/invite", "max@hooky.example", { orgId, email: "max@hooky.example", role: "contact" })).toEqual({ ok: false, error: "ALREADY_MEMBER" });
		const billing = await asMember(t, "member/people/role", OWNER, { orgId, personId: "x", role: "billing" });
		expect(billing).toEqual({ ok: false, error: "NOT_FOUND" });
		const contact = await callRoute(t, plugin, "member/people/invite", { orgId, email: "nobody@x.example", role: "contact" }, { user: { id: "u", email: "cara@x.example", name: null } as never });
		expect(contact).toEqual({ ok: false, error: "FORBIDDEN" });
	});

	it("changes and removes roles without raising anyone above the caller or orphaning the organisation", async () => {
		const t = await setup();
		const orgId = await orgWithOwner(t, "Hooky", OWNER);
		await asMember(t, "member/people/invite", OWNER, { orgId, email: "max@hooky.example", role: "manager" });
		await asMember(t, "member/people/invite", OWNER, { orgId, email: "cara@hooky.example", role: "contact" });
		const people = Object.fromEntries(rows<any>(t, "people").map((p) => [p.data.email, p.id]));
		const owner = people[OWNER]!;
		const cara = people["cara@hooky.example"]!;
		expect(await asMember(t, "member/people/role", OWNER, { orgId, personId: owner, role: "manager" })).toEqual({ ok: false, error: "LAST_OWNER" });
		expect(await asMember(t, "member/people/role", OWNER, { orgId, personId: cara, role: "wizard" })).toEqual({ ok: false, error: "ROLE_UNKNOWN" });
		expect(await asMember(t, "member/people/role", OWNER, { orgId, personId: cara })).toEqual({ ok: false, error: "ROLE_UNKNOWN" });
		expect(await asMember(t, "member/people/role", OWNER, { orgId, personId: cara, role: "billing" })).toEqual({ ok: true });
		// A manager lacks people.manage by default.
		expect(await asMember(t, "member/people/role", "max@hooky.example", { orgId, personId: cara, role: "contact" })).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await asMember(t, "member/people/role", OWNER, { orgId, personId: cara, remove: true })).toEqual({ ok: true });
		expect(await asMember(t, "member/people/role", OWNER, { orgId, personId: cara, role: "contact" })).toEqual({ ok: false, error: "NOT_FOUND" });
		// A second owner can be demoted.
		await asMember(t, "member/people/invite", OWNER, { orgId, email: "co@hooky.example", role: "owner" });
		expect(await asMember(t, "member/people/role", OWNER, { orgId, personId: rows<any>(t, "people").find((p) => p.data.email === "co@hooky.example")!.id, role: "contact" })).toEqual({ ok: true });
		const texts = rows<any>(t, "activities").map((a) => a.data.text);
		expect(texts).toEqual(expect.arrayContaining(["A colleague's role changed to billing", "A colleague was removed"]));
	});

	it("refuses to let a manager change someone ranked above them, given roles where managers manage people", async () => {
		const t = await setup({ roles: JSON.stringify({ owner: ["*"], manager: ["people.manage", "people.invite"], contact: [] }) });
		const orgId = await orgWithOwner(t, "Hooky", OWNER);
		await asMember(t, "member/people/invite", OWNER, { orgId, email: "max@hooky.example", role: "manager" });
		const ownerId = rows<any>(t, "people").find((p) => p.data.email === OWNER)!.id;
		expect(await asMember(t, "member/people/role", "max@hooky.example", { orgId, personId: ownerId, role: "manager" })).toEqual({ ok: false, error: "ROLE_TOO_HIGH" });
		expect(await asMember(t, "member/people/role", "max@hooky.example", { orgId, personId: ownerId, role: "owner" })).toEqual({ ok: false, error: "ROLE_TOO_HIGH" });
	});

	it("messages the team on the timeline, with a daily limit from settings", async () => {
		const t = await setup({ contactLimit: 1 });
		const orgId = await orgWithOwner(t, "Hooky", OWNER);
		expect(await asMember(t, "member/contact", OWNER, { orgId, message: "Our hours changed" })).toEqual({ ok: true });
		expect(await asMember(t, "member/contact", OWNER, { orgId, message: "Again" })).toEqual({ ok: false, error: "RATE_LIMITED" });
		expect(rows<any>(t, "activities").find((a) => a.data.text === "Our hours changed")!.data).toMatchObject({ kind: "member", visibleToMember: true });
		expect(await asMember(t, "member/contact", OWNER, { orgId, message: "" })).toMatchObject({ error: "INVALID_INPUT" });
	});
});

describe("members sign-in", () => {
	it("answers lookups only with the server key, and only for people in an organisation", async () => {
		const t = await setup();
		await orgWithOwner(t, "Hooky", OWNER);
		expect(await keyed(t, "people/known", { email: OWNER }, "wrong")).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await keyed(t, "people/known", { email: "SAM@hooky.example" })).toEqual({ ok: true, known: true, name: "Sam" });
		expect(await keyed(t, "people/known", { email: "nobody@x.example" })).toEqual({ ok: true, known: false, name: null });
		expect(await keyed(t, "people/known", { email: "not an email" })).toEqual({ ok: true, known: false, name: null });
		// No server key set: nobody gets in.
		const t2 = await setup({ serverKey: "" });
		expect(await keyed(t2, "people/known", { email: OWNER }, "")).toEqual({ ok: false, error: "FORBIDDEN" });
	});

	it("mails sign-in links only to known people, only to this site's hosts and only as web links", async () => {
		const t = await setup({ memberHosts: "members.example.org", signInMinutes: 30, senderName: "The Team", replyTo: "team@example.com" });
		await orgWithOwner(t, "Hooky", OWNER);
		t.sent.length = 0;
		expect(await keyed(t, "member/send-link", { email: OWNER, link: "https://example.com/_emdash/auth?token=abc" }, "nope")).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await keyed(t, "member/send-link", { email: OWNER, link: "https://evil.example/steal" })).toEqual({ ok: true });
		expect(await keyed(t, "member/send-link", { email: "nobody@x.example", link: "https://example.com/x" })).toEqual({ ok: true });
		expect(await keyed(t, "member/send-link", { email: "bad", link: "nope" })).toEqual({ ok: true });
		// Bug: the host check alone let a non-web link through, e.g. javascript://example.com/…
		expect(await keyed(t, "member/send-link", { email: OWNER, link: "javascript://example.com/%0aalert(1)" })).toEqual({ ok: true });
		expect(t.sent).toEqual([]);
		await keyed(t, "member/send-link", { email: OWNER, link: "https://members.example.org/auth?x=1", siteName: "Hooky Members" });
		expect(t.sent).toHaveLength(1);
		expect(t.sent[0]).toMatchObject({ to: OWNER, replyTo: "team@example.com", subject: "Sign in to Hooky Members" });
		expect(t.sent[0]!.text).toContain("within 30 minutes");
		expect(t.sent[0]!.text).toContain("The Team");
		await keyed(t, "member/send-link", { email: OWNER, link: "https://example.com/auth" });
		expect(t.sent[1]!.subject).toBe("Sign in to Example");
	});

	it("says one minute, not one minutes", async () => {
		const t = await setup({ signInMinutes: 1 });
		await orgWithOwner(t, "Hooky", OWNER);
		await keyed(t, "member/send-link", { email: OWNER, link: "https://example.com/auth" });
		expect(t.sent.at(-1)!.text).toContain("within 1 minute to");
	});
});

describe("member pass", () => {
	const base = { aud: "crm-member" as const, v: 1 as const, sub: "a@b.example", org: "org_1", orgName: "A", role: "owner", perms: ["*"], plans: {}, entries: [], notify: [], iat: 1000, exp: 2000 };

	it("verifies a good pass and refuses a wrong key, a tampered body, expiry, the wrong audience and junk", async () => {
		const token = await signPass(base, "k1");
		expect(await verifyPass(token, "k1", 1_500_000)).toMatchObject({ sub: "a@b.example" });
		expect(await verifyPass(token, "k2", 1_500_000)).toBeNull();
		expect(await verifyPass(token, "k1", 2_000_001)).toBeNull();
		expect(await verifyPass(token, "", 1_500_000)).toBeNull();
		expect(await verifyPass(42 as never, "k1")).toBeNull();
		expect(await verifyPass("nodot", "k1")).toBeNull();
		expect(await verifyPass(`${token}x`.replace(/\.(.*)$/, ".AAAA"), "k1", 1_500_000)).toBeNull();
		const [, sig] = token.split(".");
		const forged = btoa(JSON.stringify({ ...base, role: "god" })).replace(/=+$/, "");
		expect(await verifyPass(`${forged}.${sig}`, "k1", 1_500_000)).toBeNull();
		expect(await verifyPass(await signPass({ ...base, aud: "other" as never }, "k1"), "k1", 1_500_000)).toBeNull();
		expect(await verifyPass(await signPass({ ...base, exp: "soon" as never }, "k1"), "k1", 1_500_000)).toBeNull();
		// A correctly signed body that isn't JSON.
		const body = btoa("not json").replace(/=+$/, "");
		const k = await crypto.subtle.importKey("raw", new TextEncoder().encode("k1"), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
		const raw = new Uint8Array(await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(body)));
		const s = btoa(String.fromCharCode(...raw)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
		expect(await verifyPass(`${body}.${s}`, "k1")).toBeNull();
		expect(await verifyPass(token, "k1")).toBeNull();
	});
});

it("the admin adds people as the contact role from settings when none is chosen", async () => {
	const t = await setup({ roles: JSON.stringify({ owner: ["*"], member: ["profile.update"] }), contactRole: "member" });
	const { id } = await staff(t, "organisations/create", { name: "Org" });
	await submit(t, `add_person:${id}`, { email: "x@y.example" });
	expect(rows<any>(t, "links")[0]!.data.role).toBe("member");
});
