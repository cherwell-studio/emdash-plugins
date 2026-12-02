import { callRoute, runHook } from "@cherwell/emdash-kit/testing";
import { describe, expect, it } from "vitest";

import { parseSendAt, subscriberId } from "../../src/model";
import { ADMIN, admin, api, at, campaign, click, confirmLink, confirmed, load, mails, minute, plugin, pub, setup, submit, text } from "./helpers";

type Ctx = Awaited<ReturnType<typeof setup>>;
const toastOf = (v: any) => v.toast as { type: string; message: string } | undefined;
const getCampaign = async (t: Ctx, id: string) => (await api(t, "campaigns/get", { id })).campaign;
const subscriberRow = (i: number) => ({
	email: `p${i}@example.org`,
	name: null,
	status: "confirmed",
	topics: [],
	frequency: "all",
	pausedUntil: null,
	consent: null,
	confirmHash: null,
	confirmSentAt: null,
	softBounces: 0,
	createdAt: `2026-01-01T00:00:${String(i).padStart(2, "0")}Z`,
	confirmedAt: "2026-01-02T00:00:00Z",
	unsubscribedAt: null,
	custom: {},
});

describe("admin: edge cases", () => {
	it("lists someone who signed up without a source page, and pages through more than fifty", async () => {
		const t = await setup();
		expect(await pub(t, "subscribe", { email: "nosource@example.org" })).toMatchObject({ ok: true });
		expect((await pub(t, "confirm", confirmLink(t, "nosource@example.org"))).ok).toBe(true);
		for (let i = 0; i < 50; i++) await t.ctx.storage.subscribers.put(`sub_p${i}`, subscriberRow(i));
		const view = await load(t, "/subscribers");
		const table = view.blocks.find((b: any) => b.type === "table");
		expect(table.rows).toHaveLength(50);
		expect(table.next_cursor ?? table.nextCursor).toBeTruthy();
		const next = await click(t, "subs_page", table.next_cursor ?? table.nextCursor);
		const rows = next.blocks.find((b: any) => b.type === "table").rows;
		expect(rows).toHaveLength(1);
	});

	it("treats a request without a user as an editor acting through the API", async () => {
		const t = await setup();
		const call = (i: unknown) => callRoute(t, plugin, "admin", i, {});
		const subs = await call({ type: "page_load", page: "/subscribers" });
		expect(text(subs)).not.toContain('"import"');
		const res = await call({ type: "form_submit", action_id: "compose", values: { subject: "No user", body: "B" } });
		expect(toastOf(res)).toMatchObject({ type: "success" });
		expect((t.storage.campaigns!.all() as Array<{ data: any }>)[0]!.data.createdBy).toBe("api");
	});

	it("refuses a form submitted without values", async () => {
		const t = await setup();
		expect(toastOf(await admin(t, { type: "form_submit", action_id: "compose" }))).toEqual({ type: "error", message: "Check the fields." });
	});

	it("falls back to the campaigns page when the page to go back to fails too", async () => {
		const t = await setup();
		const boom = async () => {
			throw new Error("db down");
		};
		t.ctx.storage.subscribers.get = boom;
		t.ctx.storage.subscribers.query = boom;
		const res = await submit(t, "find", { email: "a@example.org" });
		expect(toastOf(res)).toEqual({ type: "error", message: "Something went wrong. Try again." });
		expect(text(res)).toContain("Campaigns");
	});

	it("says it's done when there's nothing queued to import, and stops saying more is queued once it's all in", async () => {
		const t = await setup();
		expect(toastOf(await click(t, "import_more"))).toEqual({ type: "success", message: "Done" });
		const rows = Array.from({ length: 12 }, (_, i) => `m${i}@example.org,2026-03-01`).join("\n");
		await submit(t, "import", { csv: `email,consent_at\n${rows}` });
		let last = "";
		for (let i = 0; i < 10 && ((await t.ctx.kv.get("import:left")) as unknown[]).length; i++) last = toastOf(await click(t, "import_more"))!.message;
		expect(last).toMatch(/^\d+ added, 0 skipped$/);
		expect(t.storage.subscribers!.all()).toHaveLength(12);
	});

	it("sends a test without a postal address, leaving it out of the footer", async () => {
		const t = await setup({ postalAddress: "" });
		const id = await campaign(t, { subject: "Footer" });
		expect(toastOf(await submit(t, "act", { id, action: "test" }))).toMatchObject({ type: "success" });
		const [mail] = mails(t).filter((m) => m.subject === "[Test] Footer");
		expect(mail!.text).toContain("\n—\nExample Tourism\n");
		expect(mail!.html).toContain("Example Tourism<br>");
	});
});

describe("campaigns: edge cases", () => {
	it("changes a draft's subject and keeps its body", async () => {
		const t = await setup();
		const id = await campaign(t, { subject: "Old", body: "Kept" });
		expect(await api(t, "campaigns/update", { id, changes: { subject: "New" } })).toEqual({ ok: true });
		expect(await getCampaign(t, id)).toMatchObject({ subject: "New", body: "Kept" });
	});

	it("doesn't start a scheduled campaign that was cancelled while the cron was looking at it", async () => {
		const t = await setup();
		await confirmed(t, "x@example.org");
		const id = await campaign(t, { subject: "Raced" });
		expect(await api(t, "campaigns/send", { id, sendAt: "2099-01-01T09:00:00Z" })).toMatchObject({ ok: true });
		at("2099-01-01T09:01:00Z");
		const query = t.ctx.storage.campaigns.query.bind(t.ctx.storage.campaigns);
		t.ctx.storage.campaigns.query = async (args: any) => {
			const res = await query(args);
			if (args?.where?.status === "scheduled") await t.ctx.storage.campaigns.updateIf(id, { where: {}, set: { status: "cancelled" } });
			return res;
		};
		await minute(t);
		expect(await getCampaign(t, id)).toMatchObject({ status: "cancelled", sent: 0 });
		expect(mails(t).filter((m) => m.subject === "Raced")).toHaveLength(0);
	});

	it("sends nothing when another run takes the send lease first", async () => {
		const t = await setup();
		await confirmed(t, "x@example.org");
		const id = await campaign(t, { subject: "Lease race" });
		await api(t, "campaigns/send", { id });
		const cas = t.ctx.kv.compareAndSet.bind(t.ctx.kv);
		let first = true;
		t.ctx.kv.compareAndSet = async (k: string, r: string | null, v: unknown) => {
			if (k === "send:lease" && first) {
				first = false;
				return { applied: false };
			}
			return cas(k, r, v);
		};
		await minute(t);
		expect(mails(t).filter((m) => m.subject === "Lease race")).toHaveLength(0);
		await minute(t);
		expect(mails(t).filter((m) => m.subject === "Lease race")).toHaveLength(1);
	});

	it("finishes a campaign with nobody to send to", async () => {
		const t = await setup();
		const id = await campaign(t, { subject: "Empty list" });
		await api(t, "campaigns/send", { id });
		await minute(t);
		expect(await getCampaign(t, id)).toMatchObject({ status: "sent", sent: 0, failed: 0, skipped: 0 });
	});

	it("leaves a retry to the run that claimed it first", async () => {
		const t = await setup();
		await confirmed(t, "flaky@example.org");
		const send = t.ctx.email.send;
		let down = true;
		t.ctx.email.send = async (m: any) => {
			if (down) throw new Error("refused");
			return send(m);
		};
		const id = await campaign(t, { subject: "Claimed" });
		await api(t, "campaigns/send", { id });
		await minute(t);
		expect(await getCampaign(t, id)).toMatchObject({ status: "sent", failed: 1 });
		down = false;
		const updateIf = t.ctx.storage.sends.updateIf.bind(t.ctx.storage.sends);
		t.ctx.storage.sends.updateIf = async (sendId: string, args: any) => {
			// Another run claims it between this run's read and its claim.
			if (args?.set?.status === "claimed") await updateIf(sendId, { where: {}, set: { status: "claimed" } });
			return updateIf(sendId, args);
		};
		await minute(t);
		expect(mails(t).filter((m) => m.subject === "Claimed")).toHaveLength(0);
		expect((t.storage.sends!.all() as Array<{ data: any }>)[0]!.data.status).toBe("claimed");
	});

	it("queues an entry for the digest by its id when it has no title, slug or public address", async () => {
		const t = await setup({ digestCollections: "posts" });
		t.ctx.content.getPublicUrl = async () => {
			throw new Error("down");
		};
		await runHook(t, plugin, "content:afterPublish", { collection: "posts", content: { id: "p7", data: {} } });
		expect(await t.ctx.kv.get("digest:queue")).toEqual([expect.objectContaining({ title: "p7", url: null })]);
	});

	it("refuses a digest subject that is only control characters", async () => {
		const t = await setup({ digestCollections: "posts" });
		await runHook(t, plugin, "content:afterPublish", { collection: "posts", content: { id: "p1", data: { title: "One" } } });
		expect(await api(t, "campaigns/digest", { subject: "\u0007\u0007" })).toEqual({ ok: false, error: "INVALID_INPUT" });
		expect(await t.ctx.kv.get("digest:queue")).toHaveLength(1);
	});
});

describe("signups and data requests: edge cases", () => {
	it("signs the confirmation email with the sender's name alone when there's no postal address", async () => {
		const t = await setup({ postalAddress: "" });
		await pub(t, "subscribe", { email: "a@example.org" });
		expect(mails(t, "a@example.org")[0]!.text).toMatch(/\n\nExample Tourism$/);
	});

	it("confirms only once when two confirmations race", async () => {
		const t = await setup();
		await pub(t, "subscribe", { email: "twice@example.org" });
		const link = confirmLink(t, "twice@example.org");
		const results = await Promise.all([pub(t, "confirm", link), pub(t, "confirm", link)]);
		expect(results.map((r) => r.ok).sort()).toEqual([false, true]);
		expect(results.find((r) => !r.ok)).toEqual({ ok: false, error: "INVALID_TOKEN" });
	});

	it("imports a CSV with no email or topics column", async () => {
		const t = await setup();
		expect(toastOf(await submit(t, "import", { csv: "name,consent_at\nNo Email,2026-01-01" }))).toEqual({ type: "success", message: "0 added, 1 skipped" });
		expect(toastOf(await submit(t, "import", { csv: "email,consent_at\nplain@example.org,2026-01-01" }))).toEqual({ type: "success", message: "1 added, 0 skipped" });
		expect((t.storage.subscribers!.all() as Array<{ data: any }>)[0]!.data.topics).toEqual([]);
	});

	it("exports send records that outlived the subscriber", async () => {
		const t = await setup();
		const id = await subscriberId("gone@example.org");
		await t.ctx.storage.sends.put(`cmp_1:${id}`, { key: `cmp_1:${id}`, campaignId: "cmp_1", subscriberId: id, status: "sent", attempts: 1, at: "2026-01-01T00:00:00Z" });
		const res = await api(t, "privacy/export", { email: "gone@example.org" });
		expect(res).toMatchObject({ ok: true, subscriber: null, sends: [{ campaignId: "cmp_1", status: "sent" }] });
	});

	it("refuses data requests without a signed-in administrator", async () => {
		const t = await setup();
		expect(await callRoute(t, plugin, "privacy/export", { email: "a@example.org" }, {})).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await api(t, "privacy/export", { email: "a@example.org" }, { ...ADMIN, role: 40 })).toEqual({ ok: false, error: "FORBIDDEN" });
	});

	it("answers a signup INTERNAL when storage fails unexpectedly", async () => {
		const t = await setup();
		const boom = async () => {
			throw new Error("db down");
		};
		t.ctx.storage.subscribers.get = boom;
		t.ctx.storage.subscribers.getVersioned = boom;
		expect(await pub(t, "subscribe", { email: "a@example.org" })).toEqual({ ok: false, error: "INTERNAL" });
		expect(t.logs.some((l) => l.level === "error")).toBe(true);
	});
});

describe("send times: edge cases", () => {
	it("refuse an offset no clock has", () => {
		expect(parseSendAt("2027-01-05T09:00+99:99")).toBeNull();
	});
});
