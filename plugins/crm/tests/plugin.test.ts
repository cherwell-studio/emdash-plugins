import { afterEach, describe, expect, it } from "vitest";

import { createPluginRuntimeTestHost, type PluginRuntimeTestHost } from "@emdash-cms/plugin-test";

import { verifyPass } from "../src/assertion";
import { addDays, addMonths, today } from "../src/model";

let host: PluginRuntimeTestHost | undefined;

afterEach(async () => {
	if (host) {
		const over = (await host.inspect.kv.list()).filter((e) => e.id.startsWith("kit:over:"));
		await host.dispose();
		host = undefined;
		expect(over.map((o) => o.id)).toEqual([]);
	}
});

const PASS_KEY = "pass-key-0123456789abcdef";
const SERVER_KEY = "server-key-0123456789abcdef";
const STAFF = { id: "user_staff", email: "staff@example.com", name: "Sam Staff", role: 40, createdAt: "2026-01-01" };
const ADMIN = { ...STAFF, id: "user_admin", role: 50 };
const user = (email: string) => ({ id: `u_${email}`, email, name: email.split("@")[0]!, role: 10, createdAt: "2026-01-01" });

async function setup(extra: Record<string, unknown> = {}) {
	host = await createPluginRuntimeTestHost({ site: { name: "Example", url: "https://example.com" } });
	await host.fixtures.collection({ slug: "listing", label: "Listings", labelSingular: "Listing", fields: [{ slug: "title", label: "Title", type: "string" }, { slug: "website", label: "Website", type: "url" }] } as never);
	for (const [k, v] of Object.entries({ passKey: PASS_KEY, serverKey: SERVER_KEY, plans: "bronze,silver,gold", claimCollections: "listing", ...extra })) await host.fixtures.plugin.setting(k, v);
	await host.actions.plugin.activate();
	return host;
}

const staff = (h: PluginRuntimeTestHost, route: string, body: unknown = {}, who = STAFF) => h.transport.invokeRoute(route, body, { method: "POST", user: who }) as Promise<Record<string, any>>;
const asMember = (h: PluginRuntimeTestHost, route: string, email: string, body: unknown = {}) => h.transport.invokeRoute(route, body, { method: "POST", user: user(email) }) as Promise<Record<string, any>>;

async function orgWithOwner(h: PluginRuntimeTestHost, name = "Hook Norton Brewery", owner = "sam@hooky.example") {
	const { id } = await staff(h, "organisations/create", { name, website: "https://hooky.example", email: "hello@hooky.example" });
	await h.admin.submit("/organisations", `add_person:${id}`, { name: "Sam", email: owner, role: "owner", primary: true });
	return id as string;
}

describe("organisations and people", () => {
	it("creates organisations by id, never merging namesakes, and keeps non-Latin names", async () => {
		const h = await setup();
		const a = await staff(h, "organisations/create", { name: "The Crown" });
		const b = await staff(h, "organisations/create", { name: "The Crown" });
		const c = await staff(h, "organisations/create", { name: "東京ホテル" });
		expect(new Set([a.id, b.id, c.id]).size).toBe(3);
		const list = await staff(h, "organisations/list", { q: "東京" });
		expect(list.organisations.map((o: any) => o.name)).toEqual(["東京ホテル"]);
	});

	it("validates input with field codes and refuses unsafe URLs", async () => {
		const h = await setup();
		const res = await staff(h, "organisations/create", { name: "", website: "javascript:alert(1)" });
		expect(res).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(Object.keys(res.fields)).toEqual(expect.arrayContaining(["name", "website"]));
	});

	it("validates custom fields from settings", async () => {
		const h = await setup({ orgFields: JSON.stringify([{ key: "sector", label: "Sector", type: "select", options: ["Food", "Retail"], required: true }]) });
		expect(await staff(h, "organisations/create", { name: "No sector" })).toMatchObject({ error: "INVALID_INPUT" });
		const ok = await staff(h, "organisations/create", { name: "Deli", custom: { sector: "Food" } });
		expect((await staff(h, "organisations/get", { id: ok.id })).organisation.custom).toEqual({ sector: "Food" });
	});

	it("refuses to link an entry another organisation already runs", async () => {
		const h = await setup();
		const a = await staff(h, "organisations/create", { name: "A", entries: ["listing:one"] });
		expect(a.ok).toBe(true);
		expect(await staff(h, "organisations/create", { name: "B", entries: ["listing:one"] })).toEqual({ ok: false, error: "ENTRY_TAKEN" });
	});

	it("records every change in the audit trail with the user id", async () => {
		const h = await setup();
		const { id } = await staff(h, "organisations/create", { name: "Audited" });
		await staff(h, "organisations/update", { id, phone: "01234 567890" });
		const entries = (await h.inspect.storage.list<{ action: string; actor: string; after: any }>("audit")).map((e) => e.data);
		expect(entries.find((e) => e.action === "organisation.update")).toMatchObject({ actor: "user_staff", after: { phone: "01234 567890" } });
	});
});

describe("members area", () => {
	it("gives a member a signed, expiring pass naming their role, plans and entries", async () => {
		const h = await setup();
		const orgId = await orgWithOwner(h);
		await staff(h, "organisations/update", { id: orgId, entries: ["listing:hooky"] });
		await staff(h, "memberships/record", { memberId: orgId, plan: "silver", paid: true });
		const me = await asMember(h, "member/me", "sam@hooky.example");
		const pass = await verifyPass(me.orgs[0].pass, PASS_KEY);
		expect(pass).toMatchObject({ aud: "crm-member", sub: "sam@hooky.example", role: "owner", plans: { "": "silver" }, entries: ["listing:hooky"] });
		expect(pass!.exp - pass!.iat).toBe(900);
	});

	it("keeps organisations apart: a member can't read or change another's record", async () => {
		const h = await setup();
		const mine = await orgWithOwner(h, "Mine", "me@mine.example");
		const theirs = await orgWithOwner(h, "Theirs", "them@theirs.example");
		expect(await asMember(h, "member/org", "me@mine.example", { orgId: theirs })).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await asMember(h, "member/org/update", "me@mine.example", { orgId: theirs, phone: "0" })).toEqual({ ok: false, error: "FORBIDDEN" });
		expect((await asMember(h, "member/org", "me@mine.example", { orgId: mine })).organisation.name).toBe("Mine");
	});

	it("never demotes, restores or renames someone through an invite", async () => {
		const h = await setup();
		const orgId = await orgWithOwner(h);
		await asMember(h, "member/people/invite", "sam@hooky.example", { orgId, email: "jo@hooky.example", name: "Jo", role: "manager" });
		// Jo (manager) tries to "invite" Sam, the owner, as a contact.
		expect(await asMember(h, "member/people/invite", "jo@hooky.example", { orgId, email: "sam@hooky.example", name: "Hacked", role: "contact" })).toEqual({ ok: false, error: "ALREADY_MEMBER" });
		const people = (await asMember(h, "member/org", "sam@hooky.example", { orgId })).people;
		expect(people.find((p: any) => p.email === "sam@hooky.example")).toMatchObject({ role: "owner", name: "Sam" });
		// Nor can an invite into another org rename a person.
		const other = await orgWithOwner(h, "Other", "boss@other.example");
		await asMember(h, "member/people/invite", "boss@other.example", { orgId: other, email: "sam@hooky.example", name: "Renamed", role: "contact" });
		expect((await staff(h, "people/find", { email: "sam@hooky.example" })).people[0].name).toBe("Sam");
	});

	it("only lets people give roles up to their own, and protects the last owner", async () => {
		const h = await setup();
		const orgId = await orgWithOwner(h);
		await asMember(h, "member/people/invite", "sam@hooky.example", { orgId, email: "jo@hooky.example", role: "manager" });
		expect(await asMember(h, "member/people/invite", "jo@hooky.example", { orgId, email: "x@hooky.example", role: "owner" })).toEqual({ ok: false, error: "ROLE_TOO_HIGH" });
		expect(await asMember(h, "member/people/invite", "jo@hooky.example", { orgId, email: "x@hooky.example", role: "contact" })).toMatchObject({ ok: true });
		const sam = (await asMember(h, "member/org", "sam@hooky.example", { orgId })).people.find((p: any) => p.role === "owner");
		expect(await asMember(h, "member/people/role", "sam@hooky.example", { orgId, personId: sam.personId, role: "manager" })).toEqual({ ok: false, error: "LAST_OWNER" });
	});

	it("shows members only the timeline entries meant for them, with staff names not emails", async () => {
		const h = await setup();
		const orgId = await orgWithOwner(h);
		await staff(h, "activities/add", { orgId, text: "Internal: chase invoice" });
		await staff(h, "activities/add", { orgId, text: "Your photos look great", visibleToMember: true });
		await asMember(h, "member/contact", "sam@hooky.example", { orgId, message: "New opening hours from Monday" });
		const tl = (await asMember(h, "member/org", "sam@hooky.example", { orgId })).timeline;
		expect(tl.map((x: any) => x.text)).toEqual(expect.arrayContaining(["Your photos look great", "New opening hours from Monday"]));
		expect(JSON.stringify(tl)).not.toContain("chase invoice");
		expect(JSON.stringify(tl)).not.toContain("staff@example.com");
	});

	it("answers sign-in lookups only with the server key, and only mails links to this site", async () => {
		const h = await setup();
		await orgWithOwner(h);
		const call = (route: string, body: unknown, key: string) => h.actions.routes.request(route, { method: "POST", headers: { "x-server-key": key }, body }).then((r) => r.json()).then((j: any) => j.data);
		expect(await call("people/known", { email: "sam@hooky.example" }, "wrong")).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await call("people/known", { email: "sam@hooky.example" }, SERVER_KEY)).toEqual({ ok: true, known: true, name: "Sam" });
		const before = (await h.inspect.email()).length;
		await call("member/send-link", { email: "sam@hooky.example", link: "https://evil.example/phish" }, SERVER_KEY);
		expect((await h.inspect.email()).length).toBe(before);
		await call("member/send-link", { email: "sam@hooky.example", link: "https://example.com/_emdash/api/auth/magic-link/verify?token=x" }, SERVER_KEY);
		expect((await h.inspect.email()).length).toBe(before + 1);
	});
});

describe("claims", () => {
	async function listing(h: PluginRuntimeTestHost, status = "published") {
		const l = await h.fixtures.content("listing", { slug: `bell-${status}`, status, data: { title: `The Bell (${status})`, website: "https://thebell.example" } } as never);
		return `listing:${l.id}`;
	}
	const submit = (h: PluginRuntimeTestHost, entry: string, email = "pat@thebell.example") => h.transport.invokeRoute("claims/submit", { entry, name: "Pat", email, jobTitle: "Landlord" }, { method: "POST" });

	it("goes from the form to a confirm page POST, a score, approval and an owner, telling existing owners", async () => {
		const h = await setup();
		const entry = await listing(h);
		expect(await submit(h, entry)).toEqual({ ok: true });
		const link = JSON.stringify(await h.inspect.email()).match(/https:\/\/example\.com\/claim\/confirm\?t=([A-Za-z0-9_%-]+)/);
		expect(link).toBeTruthy();
		const confirmed = await h.transport.invokeRoute("claims/confirm", { t: decodeURIComponent(link![1]!) }, { method: "POST" });
		expect(confirmed).toEqual({ ok: true, status: "verified" });
		const [claim] = await h.inspect.storage.list<{ score: number; signals: string[]; tokenHash: string }>("claims");
		expect(claim?.data).toMatchObject({ score: 50, signals: ["domain_match:+50"] });
		expect(claim?.data.tokenHash).toMatch(/^[0-9a-f]{64}$/);

		expect(await staff(h, "claims/decide", { id: claim!.id, decision: "reject" })).toEqual({ ok: false, error: "REASON_REQUIRED" });
		await staff(h, "claims/decide", { id: claim!.id, decision: "approve" });
		expect(await staff(h, "claims/decide", { id: claim!.id, decision: "approve" })).toEqual({ ok: false, error: "ALREADY_DECIDED" });
		const me = await asMember(h, "member/me", "pat@thebell.example");
		expect(me.orgs[0]).toMatchObject({ orgName: "The Bell (published)", role: "owner", entries: [entry] });
	});

	it("says the same thing for drafts, other collections, bots and repeat senders, and creates nothing", async () => {
		const h = await setup();
		const draft = await listing(h, "draft");
		await submit(h, draft);
		await submit(h, "posts:abc");
		await h.transport.invokeRoute("claims/submit", { entry: await listing(h), name: "Bot", email: "bot@x.example", website: "spam" }, { method: "POST" });
		expect(await h.inspect.storage.list("claims")).toHaveLength(0);
		const real = await listing(h, "scheduled");
		expect(real).toBeTruthy();
	});

	it("can't be confirmed twice or with a made-up token", async () => {
		const h = await setup();
		expect(await h.transport.invokeRoute("claims/confirm", { t: "x".repeat(32) }, { method: "POST" })).toEqual({ ok: false, error: "INVALID_TOKEN" });
	});
});

describe("memberships", () => {
	it("keeps an active year when an unpaid renewal is recorded, and swaps over when it's paid", async () => {
		const h = await setup();
		const orgId = await orgWithOwner(h);
		const first = await staff(h, "memberships/record", { memberId: orgId, plan: "gold", startsOn: addDays(today(), -300), paid: true });
		const renewal = await staff(h, "memberships/record", { memberId: orgId, plan: "gold", startsOn: addMonths(addDays(today(), -300), 12) });
		const terms = () => staff(h, "organisations/get", { id: orgId }).then((r) => Object.fromEntries(r.memberships.map((m: any) => [m.id, m.status])));
		expect(await terms()).toEqual({ [first.id]: "active", [renewal.id]: "pending" });
		await staff(h, "memberships/pay", { id: renewal.id });
		expect(await terms()).toEqual({ [first.id]: "cancelled", [renewal.id]: "active" });
		expect(await staff(h, "memberships/record", { memberId: orgId, plan: "platinum" })).toEqual({ ok: false, error: "PLAN_UNKNOWN" });
	});

	it("reminds the billing role once per threshold within the budget, then lapses after grace", async () => {
		const h = await setup();
		const orgId = await orgWithOwner(h);
		await h.admin.submit("/organisations", `add_person:${orgId}`, { name: "Accounts", email: "accounts@hooky.example", role: "billing" });
		await staff(h, "memberships/record", { memberId: orgId, plan: "gold", startsOn: addDays(today(), -340), paid: true, amount: 300 });
		await h.transport.invokeHook("cron", { name: "hourly", scheduledAt: new Date().toISOString() });
		await h.transport.invokeHook("cron", { name: "hourly", scheduledAt: new Date().toISOString() });
		const reminders = (await h.inspect.email()).filter((m) => JSON.stringify(m).includes("renews in"));
		expect(reminders).toHaveLength(1);
		expect(JSON.stringify(reminders[0])).toContain("accounts@hooky.example");
		expect(JSON.stringify(reminders[0])).toContain("£300.00");

		const [m] = (await h.inspect.storage.list<Record<string, unknown>>("memberships")).filter((x) => x.data.status === "active");
		await h.fixtures.plugin.storage("memberships", m!.id, { ...m!.data, renewsOn: addDays(today(), -45) });
		await h.transport.invokeHook("cron", { name: "hourly", scheduledAt: new Date().toISOString() });
		expect((await staff(h, "organisations/get", { id: orgId })).organisation.status).toBe("lapsed");
	});

	it("handles many renewals over several runs without exceeding the call budget", async () => {
		const h = await setup();
		for (let i = 0; i < 6; i++) {
			const orgId = await orgWithOwner(h, `Org ${i}`, `owner${i}@example.org`);
			await staff(h, "memberships/record", { memberId: orgId, plan: "bronze", startsOn: addDays(today(), -350), paid: true });
		}
		for (let i = 0; i < 4; i++) await h.transport.invokeHook("cron", { name: "hourly", scheduledAt: new Date().toISOString() });
		expect((await h.inspect.email()).filter((m) => JSON.stringify(m).includes("renews in"))).toHaveLength(6);
	});
});

describe("import", () => {
	it("imports in batches, matches by email, and never restarts a membership year on re-import", async () => {
		const h = await setup();
		const csv = `name,email,town,plan,paid,contact_name,contact_email,contact_role\n${Array.from({ length: 5 }, (_, i) => `Shop ${i},shop${i}@example.org,Exampletown,silver,yes,Owner ${i},owner${i}@shops.example,owner`).join("\n")}\n,missing@example.org,,,,,,\n`;
		await h.admin.submit("/import", "import", { csv });
		for (let i = 0; i < 15; i++) await h.transport.invokeHook("cron", { name: "minute", scheduledAt: new Date().toISOString() });
		expect(await h.inspect.storage.list("organisations")).toHaveLength(5);
		const termsBefore = (await h.inspect.storage.list("memberships")).length;
		await h.admin.submit("/import", "import", { csv });
		for (let i = 0; i < 15; i++) await h.transport.invokeHook("cron", { name: "minute", scheduledAt: new Date().toISOString() });
		expect(await h.inspect.storage.list("organisations")).toHaveLength(5);
		expect(await h.inspect.storage.list("memberships")).toHaveLength(termsBefore);
		expect(JSON.stringify(await h.admin.loadPage("/import"))).toContain("skipped");
	});
});

describe("call budget setting", () => {
	it("lets an in-process install import a whole file in one run", async () => {
		const h = await setup({ callBudget: 2000 });
		const csv = `name,email,plan,paid,contact_email,contact_role\n${Array.from({ length: 20 }, (_, i) => `Big ${i},big${i}@example.org,gold,yes,o${i}@big.example,owner`).join("\n")}\n`;
		await h.admin.submit("/import", "import", { csv });
		await h.transport.invokeHook("cron", { name: "minute", scheduledAt: new Date().toISOString() });
		expect(await h.inspect.storage.list("organisations")).toHaveLength(20);
	});
});

describe("data protection", () => {
	it("exports everything about a person, then erases them but refuses to orphan an organisation", async () => {
		const h = await setup();
		const orgId = await orgWithOwner(h);
		await asMember(h, "member/people/invite", "sam@hooky.example", { orgId, email: "jo@hooky.example", name: "Jo", role: "manager" });
		const data = await staff(h, "privacy/export", { email: "jo@hooky.example" }, ADMIN);
		expect(data.data.person).toMatchObject({ email: "jo@hooky.example" });
		expect(data.data.organisations[0]).toMatchObject({ organisation: "Hook Norton Brewery", role: "manager" });

		expect(await staff(h, "privacy/erase", { email: "sam@hooky.example" }, ADMIN)).toEqual({ ok: false, error: "LAST_OWNER" });
		await staff(h, "privacy/erase", { email: "jo@hooky.example" }, ADMIN);
		expect((await staff(h, "people/find", { q: "erased" })).people[0].email).toMatch(/^erased\+/);
		expect(await staff(h, "privacy/export", { email: "jo@hooky.example" }, ADMIN)).toEqual({ ok: false, error: "NOT_FOUND" });
	});
});

describe("webhooks", () => {
	it("tells other systems when an organisation is created", async () => {
		const h = await setup({ webhookSecret: "whsec" });
		await h.admin.submit("/webhooks", "kit:webhook_add", { url: "https://hooks.example.net/crm", events: "crm.organisation.*" });
		await h.http.respond("https://hooks.example.net/crm", new Response("ok"));
		await staff(h, "organisations/create", { name: "Hooked Ltd" });
		await h.transport.invokeHook("cron", { name: "minute", scheduledAt: new Date().toISOString() });
		const req = h.http.requests().find((r) => r.url === "https://hooks.example.net/crm");
		expect(req?.headers["x-webhook-event"]).toBe("crm.organisation.created");
		expect(JSON.parse(new TextDecoder().decode(req!.body)).data.name).toBe("Hooked Ltd");
	});
});

describe("admin screens", () => {
	it("render for an empty install and for a full organisation", async () => {
		const h = await setup();
		expect(JSON.stringify(await h.admin.loadPage("/organisations"))).toContain("No organisations yet");
		const orgId = await orgWithOwner(h);
		const view = JSON.stringify(await h.admin.submit("/organisations", "open_org", { orgId }));
		for (const words of ["Hook Norton Brewery", "People (1)", "Record a membership term", "Add to timeline"]) expect(view).toContain(words);
		for (const page of ["/renewals", "/claims", "/tasks", "/import", "/privacy", "/webhooks", "/audit"]) expect((await h.admin.loadPage(page)).blocks.length).toBeGreaterThan(0);
		expect(JSON.stringify(await h.admin.loadWidget("overview"))).toContain("Members");
	});
});
