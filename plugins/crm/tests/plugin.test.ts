import { afterEach, describe, expect, it } from "vitest";

import { createPluginRuntimeTestHost, type PluginRuntimeTestHost } from "@emdash-cms/plugin-test";

let host: PluginRuntimeTestHost | undefined;

afterEach(async () => {
	if (host) {
		const over = (await host.inspect.kv.list()).filter((e) => e.id.startsWith("kit:over:"));
		await host.dispose();
		host = undefined;
		expect(over.map((o) => o.id)).toEqual([]);
	}
});

const SERVICE_KEY = "service-key-0123456789abcdef";
const STAFF = { id: "user_staff", email: "staff@example.com", name: "Sam Staff", role: 40, createdAt: "2026-01-01" };
const ADMIN = { ...STAFF, id: "user_admin", role: 50 };

async function setup(extra: Record<string, unknown> = {}) {
	host = await createPluginRuntimeTestHost({ site: { name: "Example", url: "https://example.com" } });
	await host.fixtures.collection({ slug: "listing", label: "Listings", labelSingular: "Listing", fields: [{ slug: "title", label: "Title", type: "string" }, { slug: "website", label: "Website", type: "url" }] } as never);
	for (const [k, v] of Object.entries({ serviceKey: SERVICE_KEY, ...extra })) await host.fixtures.plugin.setting(k, v);
	await host.actions.plugin.activate();
	return host;
}

const staff = (h: PluginRuntimeTestHost, route: string, body: unknown = {}, who = STAFF) => h.transport.invokeRoute(route, body, { method: "POST", user: who }) as Promise<Record<string, any>>;
/** A service route over HTTP, as a plugin built on the CRM calls it. */
const service = (h: PluginRuntimeTestHost, name: string, body: unknown, key: string | null = SERVICE_KEY) =>
	h.actions.routes.request(`service/${name}`, { method: "POST", headers: key === null ? {} : { "x-crm-service-key": key }, body }).then(async (r) => ((await r.json()) as { data: Record<string, any> }).data);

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

describe("service API", () => {
	it("answers a plugin holding the Service key, and nobody else", async () => {
		const h = await setup();
		const orgId = await orgWithOwner(h);
		expect(await service(h, "person", { email: "sam@hooky.example" }, null)).toEqual({ ok: false, error: "SERVICE_KEY" });
		expect(await service(h, "person", { email: "sam@hooky.example" }, "wrong")).toEqual({ ok: false, error: "SERVICE_KEY" });
		const found = await service(h, "person", { email: "sam@hooky.example" });
		expect(found).toMatchObject({ ok: true, person: { name: "Sam", email: "sam@hooky.example" }, links: [{ orgId, orgName: "Hook Norton Brewery", role: "owner", primary: true }] });
		expect(found.links[0].perms).toContain("people.manage");
		// A write: Memberships keeps the organisation's plans and status, and its own audit line, in the CRM.
		expect(await service(h, "organisation/update", { id: orgId, actor: "system", plans: { "": "gold" }, status: "active", statusFrom: ["prospect", "lapsed"] })).toEqual({ ok: true, status: "active" });
		expect(await service(h, "record", { actor: "system", action: "membership.term.pay", target: "trm_1", event: "memberships.term.activated" })).toEqual({ ok: true });
		const audit = (await h.inspect.storage.list<{ action: string }>("audit")).map((e) => e.data.action);
		expect(audit).toEqual(expect.arrayContaining(["organisation.update", "membership.term.pay"]));
		const view = JSON.stringify(await h.admin.submit("/organisations", "open_org", { orgId }));
		expect(view).toContain("Plans");
		expect(view).toContain("gold");
	});
});

describe("import", () => {
	it("imports in batches, matches by email, and adds nobody twice on re-import", async () => {
		const h = await setup();
		const csv = `name,email,town,contact_name,contact_email,contact_role\n${Array.from({ length: 5 }, (_, i) => `Shop ${i},shop${i}@example.org,Exampletown,Owner ${i},owner${i}@shops.example,owner`).join("\n")}\n,missing@example.org,,,,\n`;
		await h.admin.submit("/import", "import", { csv });
		for (let i = 0; i < 15; i++) await h.transport.invokeHook("cron", { name: "minute", scheduledAt: new Date().toISOString() });
		expect(await h.inspect.storage.list("organisations")).toHaveLength(5);
		await h.admin.submit("/import", "import", { csv });
		for (let i = 0; i < 15; i++) await h.transport.invokeHook("cron", { name: "minute", scheduledAt: new Date().toISOString() });
		expect(await h.inspect.storage.list("organisations")).toHaveLength(5);
		expect(await h.inspect.storage.list("people")).toHaveLength(5);
		expect(await h.inspect.storage.list("links")).toHaveLength(5);
		expect(JSON.stringify(await h.admin.loadPage("/import"))).toContain("skipped");
	});
});

describe("call budget setting", () => {
	it("lets an in-process install import a whole file in one run", async () => {
		const h = await setup({ callBudget: 2000 });
		const csv = `name,email,contact_email,contact_role\n${Array.from({ length: 20 }, (_, i) => `Big ${i},big${i}@example.org,o${i}@big.example,owner`).join("\n")}\n`;
		await h.admin.submit("/import", "import", { csv });
		await h.transport.invokeHook("cron", { name: "minute", scheduledAt: new Date().toISOString() });
		expect(await h.inspect.storage.list("organisations")).toHaveLength(20);
	});
});

describe("data protection", () => {
	it("exports everything about a person, then erases them but refuses to orphan an organisation", async () => {
		const h = await setup();
		const orgId = await orgWithOwner(h);
		await h.admin.submit("/organisations", `add_person:${orgId}`, { name: "Jo", email: "jo@hooky.example", role: "manager" });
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
		for (const words of ["Hook Norton Brewery", "People (1)", "Plans", "Add to timeline"]) expect(view).toContain(words);
		for (const page of ["/tasks", "/import", "/privacy", "/webhooks", "/audit"]) expect((await h.admin.loadPage(page)).blocks.length).toBeGreaterThan(0);
		expect(JSON.stringify(await h.admin.loadWidget("overview"))).toContain("Members");
	});
});
