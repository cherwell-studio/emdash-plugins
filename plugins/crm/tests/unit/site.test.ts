import { describe, expect, it, vi } from "vitest";

import { type AstroLike, confirmClaim, crmClient, finishSignIn, sendSignInLink, submitClaim } from "../../src/astro";

type Call = { id: string; method: string; path: string; url: string; headers: Record<string, string>; body: any; user?: unknown };

function fake(opts: { answer?: (c: Call) => unknown; user?: AstroLike["locals"]["user"]; handlers?: boolean; clientAddress?: string } = {}) {
	const calls: Call[] = [];
	const record = async (id: string, method: string, path: string, req: Request, user?: unknown) => {
		const c: Call = { id, method, path, url: req.url, headers: Object.fromEntries(req.headers), body: await req.json(), user };
		calls.push(c);
		return (opts.answer?.(c) as never) ?? { data: { ok: true } };
	};
	const ctx: AstroLike = {
		request: new Request("https://example.com/members?x=1"),
		url: new URL("https://example.com/members?x=1"),
		locals: { ...(opts.handlers === false ? {} : { emdash: { handlePluginApiRoute: record, handlePublicPluginApiRoute: (i, m, p, r) => record(i, m, p, r) } }), ...(opts.user ? { user: opts.user } : {}) },
		...(opts.clientAddress ? { clientAddress: opts.clientAddress } : {}),
	};
	return { ctx, calls };
}

const USER = { id: "u1", email: "sam@hooky.example", name: "Sam", role: 10 };

describe("crmClient", () => {
	it("calls each member route as the signed-in user, on the plugin's path", async () => {
		const { ctx, calls } = fake({ user: USER });
		const crm = crmClient(ctx);
		expect(await crm.me()).toEqual({ ok: true });
		await crm.organisation("org_1");
		await crm.updateOrganisation({ orgId: "org_1", phone: "1" });
		await crm.invite({ orgId: "org_1", email: "a@b.example", role: "contact" });
		await crm.changeRole({ orgId: "org_1", personId: "per_1", remove: true });
		await crm.contactTeam("org_1", "Hello");
		expect(calls.map((c) => c.path)).toEqual(["member/me", "member/org", "member/org/update", "member/people/invite", "member/people/role", "member/contact"]);
		expect(calls[0]).toMatchObject({ id: "crm", method: "POST", url: "https://example.com/_emdash/api/plugins/crm/member/me", user: USER, body: {} });
		expect(calls[5]!.body).toEqual({ orgId: "org_1", message: "Hello" });
	});

	it("says SIGN_IN_REQUIRED when signed out or without EmDash, and passes host errors through", async () => {
		expect(await crmClient(fake().ctx).me()).toEqual({ ok: false, error: "SIGN_IN_REQUIRED" });
		expect(await crmClient(fake({ user: USER, handlers: false }).ctx).me()).toEqual({ ok: false, error: "SIGN_IN_REQUIRED" });
		expect(await crmClient(fake({ user: USER, answer: () => ({ error: { code: "FORBIDDEN" } }) }).ctx).me()).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await crmClient(fake({ user: USER, answer: () => ({}) }).ctx).me()).toEqual({ ok: false, error: "UNAVAILABLE" });
	});
});

describe("claims on the site", () => {
	it("sends a claim from FormData or an object, with the visitor's address", async () => {
		const { ctx, calls } = fake({ clientAddress: "203.0.113.9" });
		const form = new FormData();
		form.set("name", "Sam");
		form.set("email", "sam@hooky.example");
		form.set("cf-turnstile-response", "tok");
		await submitClaim(ctx, form, "listing:one", "north");
		await submitClaim(ctx, { name: "Sam", email: "s@x.example", jobTitle: "Owner", message: "Hi", website: "" }, "listing:two");
		expect(calls[0]).toMatchObject({ path: "claims/submit", headers: { "x-forwarded-for": "203.0.113.9" }, body: { entry: "listing:one", scope: "north", name: "Sam", turnstileToken: "tok" } });
		expect(calls[0]!.body.jobTitle).toBeUndefined();
		expect(calls[1]!.body).toMatchObject({ entry: "listing:two", scope: "", jobTitle: "Owner", message: "Hi", website: "" });
	});

	it("confirms by token, and is UNAVAILABLE without EmDash or an answer", async () => {
		const { ctx, calls } = fake({ answer: () => ({ data: { ok: true, status: "verified" } }) });
		expect(await confirmClaim(ctx, "tok")).toEqual({ ok: true, status: "verified" });
		expect(calls[0]).toMatchObject({ path: "claims/confirm", body: { t: "tok" } });
		expect(calls[0]!.headers["x-forwarded-for"]).toBeUndefined();
		expect(await confirmClaim(fake({ handlers: false }).ctx, "tok")).toEqual({ ok: false, error: "UNAVAILABLE" });
		expect(await confirmClaim(fake({ answer: () => ({}) }).ctx, "tok")).toEqual({ ok: false, error: "UNAVAILABLE" });
	});
});

describe("sendSignInLink", () => {
	const adapterWith = (existing: { id: string; email: string } | null) => ({
		getUserByEmail: vi.fn(async () => existing),
		createUser: vi.fn(async (u: Record<string, unknown>) => ({ id: "new", email: String(u.email) })),
	});
	const makeLink = vi.fn(async (_a: never, u: { id: string }, base: string) => `${base}/_emdash/auth/magic?token=${u.id}`);

	it("creates a Subscriber for a known address and has the CRM mail a link to `next`", async () => {
		const { ctx, calls } = fake({ answer: (c) => (c.path === "people/known" ? { data: { ok: true, known: true, name: "Sam" } } : { data: { ok: true } }) });
		const adapter = adapterWith(null);
		await sendSignInLink(ctx, { key: "k", email: " Sam@Hooky.example ", next: "/members/org", siteName: "Hooky", adapter, createMagicLinkUrl: makeLink });
		expect(adapter.createUser).toHaveBeenCalledWith({ email: "sam@hooky.example", name: "Sam", role: 10, emailVerified: true });
		expect(calls.map((c) => [c.path, c.headers["x-server-key"]])).toEqual([
			["people/known", "k"],
			["member/send-link", "k"],
		]);
		const link = new URL(calls[1]!.body.link);
		expect(link.origin).toBe("https://example.com");
		expect(link.searchParams.get("redirect")).toBe("/members/org");
		expect(calls[1]!.body).toMatchObject({ email: "sam@hooky.example", siteName: "Hooky" });
	});

	it("reuses an existing user, refuses off-site redirects, and does nothing for unknown or malformed addresses", async () => {
		const known = fake({ answer: (c) => (c.path === "people/known" ? { data: { ok: true, known: true, name: null } } : { data: { ok: true } }) });
		const adapter = adapterWith({ id: "u9", email: "sam@hooky.example" });
		for (const next of ["//evil.example", "https://evil.example", undefined]) await sendSignInLink(known.ctx, { key: "k", email: "sam@hooky.example", next, adapter, createMagicLinkUrl: makeLink });
		expect(adapter.createUser).not.toHaveBeenCalled();
		expect(known.calls.filter((c) => c.path === "member/send-link").map((c) => new URL(c.body.link).searchParams.get("redirect"))).toEqual(["/members", "/members", "/members"]);

		const unknown = fake({ answer: () => ({ data: { ok: true, known: false, name: null } }) });
		await sendSignInLink(unknown.ctx, { key: "k", email: "who@x.example", adapter, createMagicLinkUrl: makeLink });
		expect(unknown.calls.map((c) => c.path)).toEqual(["people/known"]);

		const bad = fake();
		await sendSignInLink(bad.ctx, { key: "k", email: "not an email", adapter, createMagicLinkUrl: makeLink });
		expect(bad.calls).toEqual([]);

		const refused = fake({ answer: () => ({ data: { ok: false, error: "FORBIDDEN" } }) });
		await sendSignInLink(refused.ctx, { key: "wrong", email: "sam@hooky.example", adapter, createMagicLinkUrl: makeLink });
		expect(refused.calls).toHaveLength(1);
	});

	it("sends the site's own confirm page instead of EmDash's when given confirmPath", async () => {
		const { ctx, calls } = fake({ answer: (c) => (c.path === "people/known" ? { data: { ok: true, known: true, name: "Sam" } } : { data: { ok: true } }) });
		const adapter = adapterWith({ id: "u9", email: "sam@hooky.example" });
		await sendSignInLink(ctx, { key: "k", email: "sam@hooky.example", next: "/partners/", confirmPath: "/partners/login/confirm", adapter, createMagicLinkUrl: makeLink });
		await sendSignInLink(ctx, { key: "k", email: "sam@hooky.example", next: "//evil.example", confirmPath: "/partners/login/confirm", adapter, createMagicLinkUrl: makeLink });
		const [first, second] = calls.filter((c) => c.path === "member/send-link").map((c) => new URL(c.body.link));
		expect(`${first!.origin}${first!.pathname}`).toBe("https://example.com/partners/login/confirm");
		expect(Object.fromEntries(first!.searchParams)).toEqual({ token: "u9", next: "/partners/" });
		expect(second!.searchParams.get("next")).toBe("/members");
	});
});

describe("finishSignIn", () => {
	it("starts the session for a good token and answers false otherwise", async () => {
		const session = { set: vi.fn() };
		const verifyMagicLink = vi.fn(async (_a: never, token: string) => {
			if (token !== "good") throw new Error("invalid_token");
			return { id: "u9" };
		});
		expect(await finishSignIn({ session }, { token: "good", adapter: {}, verifyMagicLink })).toBe(true);
		expect(session.set).toHaveBeenCalledWith("user", { id: "u9" });
		expect(await finishSignIn({ session }, { token: "used", adapter: {}, verifyMagicLink })).toBe(false);
		expect(await finishSignIn({ session }, { token: "", adapter: {}, verifyMagicLink })).toBe(false);
		expect(await finishSignIn({}, { token: "good", adapter: {}, verifyMagicLink })).toBe(false);
		expect(session.set).toHaveBeenCalledTimes(1);
	});
});
