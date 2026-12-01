import type { TestContext } from "@cherwell/emdash-testing";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BUDGET, EDITOR, listing, measured, orgWithOwner, pub, rows, runCron, setup, staff, submit } from "./helpers";

const ENTRY = "listing:one";
const content = { listing: [listing("one", { website: "https://www.hooky.example" }), listing("draft", {}, "draft"), listing("two", { title: undefined })] };

const claim = (t: TestContext, extra: Record<string, unknown> = {}, ip = "203.0.113.9") => pub(t, "claims/submit", { entry: ENTRY, name: "Sam", email: "sam@hooky.example", jobTitle: "Owner", message: "It's mine", ...extra }, { ip });
const tokenOf = (t: TestContext) => new URL(t.sent.at(-1)!.text.match(/https?:\/\/\S+/)![0]).searchParams.get("t")!;
const confirm = (t: TestContext, token: string) => pub(t, "claims/confirm", { t: token });

afterEach(() => vi.useRealTimers());

describe("claim form", () => {
	it("stores a hashed token, mails a confirm link on the configured page, and says the same whatever happens", async () => {
		const t = await setup({ claimConfirmUrl: "/listings/claim", replyTo: "team@example.com", senderName: "The Team" }, { content });
		const { result, calls } = await measured(t, () => claim(t));
		expect(result).toEqual({ ok: true });
		expect(calls).toBeLessThanOrEqual(BUDGET);
		const stored = rows<any>(t, "claims")[0]!.data;
		const token = tokenOf(t);
		expect(stored).toMatchObject({ status: "pending", entryTitle: "Listing one", email: "sam@hooky.example", jobTitle: "Owner", message: "It's mine" });
		expect(JSON.stringify(stored)).not.toContain(token);
		expect(t.sent[0]).toMatchObject({ to: "sam@hooky.example", replyTo: "team@example.com", subject: "Confirm your claim on Listing one" });
		expect(t.sent[0]!.text).toContain("https://example.com/listings/claim?t=");
		expect(t.sent[0]!.text).toContain("within 7 days");
		expect(t.sent[0]!.text).toContain("The Team");
	});

	it("can send the confirm link to another https address and states the link lifetime", async () => {
		const t = await setup({ claimConfirmUrl: "https://members.example.org/confirm", claimLinkDays: 1 }, { content });
		await claim(t);
		expect(t.sent[0]!.text).toContain("https://members.example.org/confirm?t=");
		expect(t.sent[0]!.text).toContain("within 1 day:");
		// A confirm page that isn't a path or an https address falls back to the default.
		const t2 = await setup({ claimConfirmUrl: "javascript:alert(1)" }, { content });
		await claim(t2);
		expect(t2.sent[0]!.text).toContain("https://example.com/claim/confirm?t=");
	});

	it("accepts nothing for drafts, other collections, unknown entries, bots, bad input or when claims are off", async () => {
		const t = await setup({}, { content });
		expect(await claim(t, { entry: "listing:draft" })).toEqual({ ok: true });
		expect(await claim(t, { entry: "posts:abc" })).toEqual({ ok: true });
		expect(await claim(t, { entry: "listing:missing" })).toEqual({ ok: true });
		expect(await claim(t, { website: "spam.example" })).toEqual({ ok: true });
		expect(await claim(t, { email: "not-an-email" })).toEqual({ ok: false, error: "INVALID_INPUT" });
		expect(await pub(t, "claims/submit", null)).toEqual({ ok: false, error: "INVALID_INPUT" });
		const off = await setup({ claimCollections: "" }, { content });
		expect(await claim(off)).toEqual({ ok: true });
		const broken = await setup({}, { content });
		broken.ctx.content.get = async () => {
			throw new Error("content down");
		};
		expect(await claim(broken)).toEqual({ ok: true });
		expect([...rows(t, "claims"), ...rows(off, "claims"), ...rows(broken, "claims")]).toEqual([]);
	});

	it("uses the entry's slug, then its id, when it has no title", async () => {
		const t = await setup({}, { content });
		await claim(t, { entry: "listing:two" });
		expect(rows<any>(t, "claims")[0]!.data.entryTitle).toBe("two");
	});

	it("rate-limits per IP (from settings), per address and per entry, silently", async () => {
		const t = await setup({ claimIpLimit: 2 }, { content });
		await claim(t, { email: "a@a.example" });
		await claim(t, { email: "b@b.example" });
		await claim(t, { email: "c@c.example" });
		expect(rows(t, "claims")).toHaveLength(2);
		const t2 = await setup({}, { content });
		for (let i = 0; i < 4; i++) expect(await claim(t2, {}, `198.51.100.${i}`)).toEqual({ ok: true });
		expect(rows(t2, "claims")).toHaveLength(3);
		for (let i = 0; i < 4; i++) await claim(t2, { email: `p${i}@x.example` }, `192.0.2.${i}`);
		expect(rows(t2, "claims")).toHaveLength(5);
	});

	it("keeps rate-limit buckets in the rate_limits collection the manifest declares", async () => {
		const t = await setup({}, { content });
		await claim(t);
		expect(rows(t, "rate_limits").length).toBeGreaterThanOrEqual(3);
		expect(t.kv.keys("kit:rl:")).toEqual([]);
	});

	it("checks Turnstile when a secret is set", async () => {
		const answers: boolean[] = [];
		const t = await setup({ turnstileSecret: "ts" }, { content, fetch: () => Response.json({ success: answers.shift() ?? false }) });
		expect(await claim(t)).toEqual({ ok: false, error: "CHALLENGE_FAILED" });
		answers.push(true);
		expect(await claim(t, { turnstileToken: "tok" })).toEqual({ ok: true });
		expect(rows(t, "claims")).toHaveLength(1);
	});
});

describe("confirming", () => {
	it("verifies once, scores the claim, and refuses made-up or expired tokens", async () => {
		const t = await setup({}, { content });
		const orgId = await orgWithOwner(t, "Hooky", "sam@hooky.example", { entries: [ENTRY] });
		await claim(t);
		const token = tokenOf(t);
		const { result, calls } = await measured(t, () => confirm(t, token));
		expect(calls).toBeLessThanOrEqual(BUDGET);
		expect(result).toEqual({ ok: true, status: "verified" });
		const c = rows<any>(t, "claims")[0]!.data;
		expect(c).toMatchObject({ orgId, status: "verified", score: 110, signals: ["domain_match:+50", "on_record:+60"] });
		expect(await confirm(t, token)).toEqual({ ok: true, status: "verified" });
		expect(await confirm(t, "x".repeat(20))).toEqual({ ok: false, error: "INVALID_TOKEN" });
		expect(await confirm(t, "short")).toEqual({ ok: false, error: "INVALID_TOKEN" });
	});

	it("expires links after the configured number of days", async () => {
		const t = await setup({ claimLinkDays: 2 }, { content });
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-06-01T12:00:00Z"));
		await claim(t);
		const token = tokenOf(t);
		vi.setSystemTime(new Date("2026-06-03T13:00:00Z"));
		expect(await confirm(t, token)).toEqual({ ok: false, error: "INVALID_TOKEN" });
	});

	it("scores free mail and recent rejections down, and copes with a bad website", async () => {
		const t = await setup({}, { content: { listing: [listing("one", { website: "not a url" })] } });
		await claim(t, { email: "sam@gmail.com" });
		await confirm(t, tokenOf(t));
		const first = rows<any>(t, "claims")[0]!;
		expect(first.data).toMatchObject({ score: -20, signals: ["free_mail:-20"] });
		await staff(t, "claims/decide", { id: first.id, decision: "reject", reason: "Not the owner" });
		await claim(t, { email: "other@corp.example" });
		await confirm(t, tokenOf(t));
		expect(rows<any>(t, "claims").find((c) => c.data.email === "other@corp.example")!.data).toMatchObject({ score: -30, signals: ["recently_rejected:-30"] });
	});

	it("approves automatically at the configured score, creating the organisation", async () => {
		const t = await setup({ claimAutoApprove: 50 }, { content });
		await claim(t);
		expect(await confirm(t, tokenOf(t))).toEqual({ ok: true, status: "approved" });
		const orgs = rows<any>(t, "organisations");
		expect(orgs).toHaveLength(1);
		expect(orgs[0]!.data).toMatchObject({ name: "Listing one", entries: [ENTRY] });
		expect(rows<any>(t, "links")[0]!.data).toMatchObject({ role: "owner", primary: true });
		expect(t.sent.at(-1)!.subject).toBe("You can now manage Listing one");
		expect(t.sent.at(-1)!.text).toContain("https://example.com/members/sign-in");
	});

	it("answers verified when another request verified it first", async () => {
		const t = await setup({}, { content });
		await claim(t);
		const token = tokenOf(t);
		const real = t.ctx.storage.claims.updateIf.bind(t.ctx.storage.claims);
		t.ctx.storage.claims.updateIf = async () => ({ applied: false });
		expect(await confirm(t, token)).toEqual({ ok: true, status: "verified" });
		t.ctx.storage.claims.updateIf = real;
	});
});

describe("deciding", () => {
	async function verified(t: TestContext, extra: Record<string, unknown> = {}) {
		await claim(t, extra);
		await confirm(t, tokenOf(t));
		return rows<any>(t, "claims").find((c) => c.data.status === "verified")!.id as string;
	}

	it("approves into the existing organisation, tells its owners, within budget", async () => {
		const t = await setup({}, { content });
		const orgId = await orgWithOwner(t, "Hooky", "boss@hooky.example", { entries: [ENTRY] });
		const id = await verified(t, { email: "new@hooky.example" });
		t.sent.length = 0;
		const { result, calls } = await measured(t, () => staff(t, "claims/decide", { id, decision: "approve" }));
		expect(result).toEqual({ ok: true });
		expect(calls).toBeLessThanOrEqual(BUDGET);
		expect(t.sent.map((m) => m.to)).toEqual(["boss@hooky.example", "new@hooky.example"]);
		expect(t.sent[0]!.subject).toBe("Sam now helps manage Listing one");
		const links = rows<any>(t, "links").filter((l) => l.data.orgId === orgId);
		expect(links.map((l) => l.data.role)).toEqual(["owner", "owner"]);
		expect(links.find((l) => l.data.primary === false)).toBeTruthy();
		expect(await staff(t, "claims/decide", { id, decision: "approve" })).toEqual({ ok: false, error: "ALREADY_DECIDED" });
	});

	it("promotes someone already in the organisation, and links the entry if the organisation lacks it", async () => {
		const t = await setup({ membersUrl: "https://members.example.org/in" }, { content });
		const orgId = await orgWithOwner(t, "Hooky", "boss@hooky.example");
		await submit(t, `add_person:${orgId}`, { email: "sam@hooky.example", role: "contact" });
		const id = await verified(t);
		await t.storage.claims!.updateIf(id, { where: {}, set: { orgId } });
		expect(await staff(t, "claims/decide", { id, decision: "approve" })).toEqual({ ok: true });
		expect(rows<any>(t, "links").find((l) => l.data.role === "owner" && l.data.personId !== rows<any>(t, "people")[0]!.id)).toBeTruthy();
		expect((await staff(t, "organisations/get", { id: orgId })).organisation.entries).toEqual([ENTRY]);
		expect(t.sent.at(-1)!.text).toContain("https://members.example.org/in");
	});

	// Bug: approval used the organisation recorded when the claim was made, even after staff had moved the
	// entry to another organisation. The claim was marked approved, then ENTRY_TAKEN stopped the rest, so
	// nobody was added. The organisation that runs the entry now wins.
	it("approves into whichever organisation runs the entry now", async () => {
		const t = await setup({}, { content });
		const a = await orgWithOwner(t, "A", "a@a.example", { entries: [ENTRY] });
		const id = await verified(t);
		await staff(t, "organisations/update", { id: a, entries: [] });
		const b = await orgWithOwner(t, "B", "b@b.example", { entries: [ENTRY] });
		expect(await staff(t, "claims/decide", { id, decision: "approve" })).toEqual({ ok: true });
		const sam = rows<any>(t, "people").find((p) => p.data.email === "sam@hooky.example")!;
		expect(rows<any>(t, "links").find((l) => l.data.personId === sam.id)!.data.orgId).toBe(b);
		expect(rows<any>(t, "claims")[0]!.data.orgId).toBe(b);
	});

	// Bug: with a required custom field on organisations, approving a claim for an unlinked entry failed
	// after the claim had been marked approved, leaving no organisation and no owner.
	it("approves even when organisations and people have required custom fields", async () => {
		const fields = JSON.stringify([{ key: "vat", label: "VAT", type: "text", required: true }]);
		const t = await setup({ orgFields: fields, personFields: fields }, { content });
		const id = await verified(t);
		expect(await staff(t, "claims/decide", { id, decision: "approve" })).toEqual({ ok: true });
		expect(rows(t, "organisations")).toHaveLength(1);
		expect(rows(t, "people")).toHaveLength(1);
	});

	it("holds, then rejects with a reason sent to the claimant", async () => {
		const t = await setup({ replyTo: "team@example.com" }, { content });
		const id = await verified(t);
		t.sent.length = 0;
		expect(await staff(t, "claims/decide", { id, decision: "hold" })).toEqual({ ok: true });
		expect(t.sent).toEqual([]);
		expect(await staff(t, "claims/decide", { id, decision: "reject" })).toEqual({ ok: false, error: "REASON_REQUIRED" });
		expect(await staff(t, "claims/decide", { id, decision: "reject", reason: "We know the owner" })).toEqual({ ok: true });
		expect(t.sent[0]).toMatchObject({ subject: "About your claim on Listing one", replyTo: "team@example.com" });
		expect(t.sent[0]!.text).toContain("We know the owner");
		expect(rows<any>(t, "audit").map((a) => a.data.action)).toEqual(expect.arrayContaining(["claim.hold", "claim.reject"]));
		expect(rows<any>(t, "audit").find((a) => a.data.action === "claim.reject")!.data.actor).toBe(EDITOR.id);
	});

	it("refuses unknown claims and unconfirmed ones", async () => {
		const t = await setup({}, { content });
		expect(await staff(t, "claims/decide", { id: "clm_x", decision: "approve" })).toEqual({ ok: false, error: "NOT_FOUND" });
		await claim(t);
		expect(await staff(t, "claims/decide", { id: rows(t, "claims")[0]!.id, decision: "approve" })).toEqual({ ok: false, error: "ALREADY_DECIDED" });
		expect(await staff(t, "claims/decide", { id: "x", decision: "maybe" })).toMatchObject({ error: "INVALID_INPUT" });
	});

	it("works without email", async () => {
		const t = await setup({ claimAutoApprove: 1 }, { content, email: false });
		expect(await claim(t)).toEqual({ ok: true });
		expect(rows(t, "claims")).toHaveLength(1);
	});
});

describe("pruning", () => {
	it("drops unconfirmed claims once their link expires, and decided ones after retention", async () => {
		const t = await setup({ claimLinkDays: 3, claimDays: 30 }, { content });
		const at = (d: string) => new Date(`${d}T12:00:00Z`).toISOString();
		const put = (id: string, status: string, createdAt: string) => t.storage.claims!.put(id, { entryRef: ENTRY, status, createdAt, tokenHash: id, email: `${id}@x.example` });
		vi.useFakeTimers({ toFake: ["Date"] });
		vi.setSystemTime(new Date("2026-06-30T12:00:00Z"));
		await put("fresh_pending", "pending", at("2026-06-29"));
		await put("stale_pending", "pending", at("2026-06-26"));
		await put("old_approved", "approved", at("2026-05-01"));
		await put("old_verified", "verified", at("2026-05-01"));
		await put("recent_rejected", "rejected", at("2026-06-20"));
		await runCron(t, "daily");
		expect(rows(t, "claims").map((c) => c.id).sort()).toEqual(["fresh_pending", "old_verified", "recent_rejected"]);
	});
});
