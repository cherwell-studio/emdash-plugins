import { describe, expect, it } from "vitest";

import { CRM_KEY, fakeCrm } from "../../src/testing";
import { listing, service, setup } from "./helpers";

/**
 * The fake (`@cherwell/emdash-crm/testing`) against the real service API: the same calls, in the same order, to both,
 * must give the same outcome (ok, or the same refusal) and answers of the same shape. Ids differ (the fake numbers
 * its own), so they're replaced by where they first appeared. A plugin tested against the fake can then trust it
 * behaves as the CRM will.
 */

type Call = [route: string, body: Record<string, unknown>];
const ACTOR = { actor: "plugin:members" };

/**
 * Replace each id by its first position, so two runs with different ids compare equal. A refusal compares by its code:
 * `fields` (which input failed) is optional in the kit's result shape, and the fake doesn't validate field by field.
 */
function normalise(value: unknown, ids = new Map<string, string>()): unknown {
	if (value && typeof value === "object" && (value as { ok?: unknown }).ok === false) {
		const { ok, error } = value as { ok: false; error: string };
		return { ok, error };
	}
	if (Array.isArray(value)) return value.map((v) => normalise(v, ids));
	if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, normalise(v, ids)]));
	if (typeof value === "string" && /^(org|per|act|lnk)_[\w]+$/.test(value)) {
		if (!ids.has(value)) ids.set(value, `<id${ids.size}>`);
		return ids.get(value);
	}
	if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}T/.test(value)) return "<time>";
	return value;
}

/** The scenario: ids from earlier answers are put into later calls by the `$name` placeholders. */
const SCENARIO: Array<Call | ((ids: Record<string, string>) => Call)> = [
	["config", {}],
	["person", { email: "nobody@example.com" }],
	["person/ensure", { email: "Sam@Hooky.example", name: "Sam", ...ACTOR }],
	["person/ensure", { email: "sam@hooky.example", name: "Sam again", ...ACTOR }],
	["organisation/create", { name: "Hook Norton Brewery", entries: ["listing:hooky"], ...ACTOR }],
	(ids) => ["link", { orgId: ids.org!, personId: ids.person!, role: "owner", jobTitle: "Brewer", primary: true, mode: "add", ...ACTOR }],
	(ids) => ["link", { orgId: ids.org!, personId: ids.person!, role: "owner", mode: "add", ...ACTOR }],
	(ids) => ["person", { email: "sam@hooky.example", withOrgs: true }],
	(ids) => ["organisation", { id: ids.org!, people: true }],
	["entry-owner", { entry: "listing:hooky" }],
	["entry-owner", { entry: "listing:nobodys" }],
	(ids) => ["activity", { orgId: ids.org!, kind: "note", text: "Called about the tour", by: "user_1", byName: "Ed", visibleToMember: true }],
	(ids) => ["timeline", { orgId: ids.org! }],
	["organisation", { id: "org_missing" }],
	["person", { id: "per_missing" }],
	(ids) => ["link", { orgId: ids.org!, personId: ids.person!, role: null, ...ACTOR }],
];

async function runReal() {
	const t = await setup({}, { content: { listing: [listing("hooky")] } });
	const ids: Record<string, string> = {};
	const out = [];
	for (const step of SCENARIO) {
		const [route, body] = typeof step === "function" ? step(ids) : step;
		const res = (await service(t, route, body)) as Record<string, any>;
		if (route === "person/ensure" && res.id) ids.person = res.id;
		if (route === "organisation/create" && res.id) ids.org = res.id;
		out.push([route, res]);
	}
	return { out, refused: await service(t, "config", {}, "wrong-key") };
}

async function runFake() {
	const crm = fakeCrm();
	const ids: Record<string, string> = {};
	const out = [];
	const call = async (route: string, body: unknown, key = CRM_KEY) => {
		const res = await crm.fetch(`https://example.com/_emdash/api/plugins/crm/service/${route}`, { method: "POST", body: JSON.stringify(body), headers: { "x-crm-service-key": key } });
		return ((await res.json()) as { data: Record<string, any> }).data;
	};
	for (const step of SCENARIO) {
		const [route, body] = typeof step === "function" ? step(ids) : step;
		const res = await call(route, body);
		if (route === "person/ensure" && res.id) ids.person = res.id;
		if (route === "organisation/create" && res.id) ids.org = res.id;
		out.push([route, res]);
	}
	return { out, refused: await call("config", {}, "wrong-key") };
}

describe("the fake CRM keeps to the real service API", () => {
	it("answers every step of a member's life as the real CRM does", async () => {
		const real = await runReal();
		const fake = await runFake();
		// Step by step, so a difference names its route.
		const ids = { real: new Map<string, string>(), fake: new Map<string, string>() };
		for (let i = 0; i < SCENARIO.length; i++) {
			const [route] = real.out[i]!;
			expect(normalise(fake.out[i]![1], ids.fake), `${i}: ${route}`).toEqual(normalise(real.out[i]![1], ids.real));
		}
		// Not trivially equal: the scenario reaches real answers and real refusals.
		expect(real.out[7]![1]).toMatchObject({ ok: true, person: { email: "sam@hooky.example" }, links: [{ role: "owner", jobTitle: "Brewer", entries: ["listing:hooky"] }] });
		expect(real.out[6]![1]).toMatchObject({ ok: false, error: "ALREADY_MEMBER" });
		expect(real.out[13]![1]).toEqual({ ok: true, organisation: null });
		expect(real.out[15]![1]).toMatchObject({ ok: false, error: "LAST_OWNER" });
		expect(fake.refused).toEqual(real.refused);
		expect(real.refused).toMatchObject({ ok: false, error: "SERVICE_KEY" });
	});
});
