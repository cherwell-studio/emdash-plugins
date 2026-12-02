import { describe, expect, it } from "vitest";

import { render } from "../../src/campaigns";
import { EDITOR, api, at, campaign, confirmed, mails, minute, pub, sendAll, setup } from "./helpers";

const sent = (t: Awaited<ReturnType<typeof setup>>, subject: string) => mails(t).filter((m) => m.subject === subject);
const get = async (t: Awaited<ReturnType<typeof setup>>, id: string) => (await api(t, "campaigns/get", { id })).campaign;

describe("rendering light Markdown", () => {
	it("makes headings, lists, links and bold, and escapes everything else", () => {
		const { html, text } = render("# Title\n\nSee [the walks](https://example.com/walks?a=1&b=2) and **enjoy**.\nNext line\n\n- one\n* two\n\n### Small");
		expect(html).toContain('<h2 style="font-size:22px;margin:24px 0 8px">Title</h2>');
		expect(html).toContain('<a href="https://example.com/walks?a=1&amp;b=2">the walks</a>');
		expect(html).toContain("<strong>enjoy</strong>.<br>Next line");
		expect(html).toContain("<ul><li>one</li><li>two</li></ul>");
		expect(html).toContain('<h4 style="font-size:18px');
		expect(text).toContain("the walks (https://example.com/walks?a=1&b=2) and enjoy.");
	});

	it("can't be used to inject HTML or script into an email", () => {
		const { html } = render('<script>alert(1)</script>\n\n[x](javascript:alert(1)) [y](https://e.example/"onmouseover="alert(1)) **<img src=x onerror=alert(1)>**');
		expect(html).not.toMatch(/<script|<img|href="javascript|onmouseover="/);
		expect(html).toContain("&lt;script&gt;");
		expect(html).toContain('href="https://e.example/&quot;onmouseover=&quot;alert(1"');
	});
});

describe("drafts", () => {
	it("are created, listed, read and changed only while drafts", async () => {
		const t = await setup();
		const id = await campaign(t, { subject: "First", topics: ["walks"] });
		await campaign(t, { subject: "Second" });
		const list = await api(t, "campaigns/list", { limit: 1 });
		expect(list.campaigns).toHaveLength(1);
		expect(list.cursor).toEqual(expect.any(String));
		const page2 = await api(t, "campaigns/list", { limit: 1, cursor: list.cursor });
		expect(page2.cursor).toBeNull();
		expect([list.campaigns[0].subject, page2.campaigns[0].subject].sort()).toEqual(["First", "Second"]);
		expect((await api(t, "campaigns/list", { status: "sent" })).campaigns).toEqual([]);
		expect(await api(t, "campaigns/list", { status: "bogus" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(await get(t, id)).toMatchObject({ subject: "First", body: "Hi there", topics: ["walks"], status: "draft", digest: false });
		expect(await api(t, "campaigns/get", { id: "cmp_nope" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await api(t, "campaigns/get", {})).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(await api(t, "campaigns/update", { id, changes: { subject: "Renamed", body: "New body", topics: ["events"] } })).toEqual({ ok: true });
		expect(await get(t, id)).toMatchObject({ subject: "Renamed", body: "New body", topics: ["events"] });
		expect(await api(t, "campaigns/update", { id, changes: { subject: "" } })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(await api(t, "campaigns/draft", { subject: "No body" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		await api(t, "campaigns/state", { id, to: "cancelled" });
		expect(await api(t, "campaigns/update", { id, changes: { body: "x" } })).toEqual({ ok: false, error: "NOT_DRAFT" });
	});
});

describe("sending", () => {
	it("won't send without the sender's details or an email transport, or for editors", async () => {
		const t = await setup({ senderName: "", postalAddress: "" });
		const id = await campaign(t);
		expect(await api(t, "campaigns/send", { id })).toEqual({ ok: false, error: "SENDER_DETAILS_MISSING" });
		const t2 = await setup({}, { email: false });
		const id2 = await campaign(t2);
		expect(await api(t2, "campaigns/send", { id: id2 })).toEqual({ ok: false, error: "NO_EMAIL_TRANSPORT" });
		const t3 = await setup();
		const id3 = await campaign(t3);
		expect(await api(t3, "campaigns/send", { id: id3 }, EDITOR)).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await api(t3, "campaigns/send", { id: id3, sendAt: "tomorrow" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(await api(t3, "campaigns/send", { id: "cmp_nope" })).toEqual({ ok: false, error: "NOT_DRAFT" });
	});

	it("sends in batches to matching subscribers, nobody twice, within the call budget", async () => {
		const t = await setup({ batchSize: 3 });
		await t.ctx.storage.webhooks.put("whe_1", { url: "https://hooks.example/x", events: ["newsletter.campaign.*"], active: true, description: null, createdAt: "2026-01-01" });
		for (const who of ["a", "b", "c", "d"]) await confirmed(t, `${who}@example.org`, ["walks"]);
		await confirmed(t, "events@example.org", ["events"]);
		const digestOnly = await confirmed(t, "digest@example.org", ["walks"]);
		await pub(t, "preferences", { s: digestOnly.s, k: digestOnly.k, frequency: "digest" });
		await pub(t, "subscribe", { email: "pending@example.org" });
		const id = await campaign(t, { subject: "Spring walks", body: "# New routes\n\nSee [the walks](https://example.com/walks) and **enjoy**.", topics: ["walks"] });
		expect(await api(t, "campaigns/send", { id })).toEqual({ ok: true });
		for (let i = 0; i < 5; i++) {
			t.calls.reset();
			await minute(t);
			expect(t.calls.count).toBeLessThanOrEqual(28);
		}
		const out = sent(t, "Spring walks");
		expect(out.map((m) => m.to).sort()).toEqual(["a@example.org", "b@example.org", "c@example.org", "d@example.org"]);
		expect(out[0]!.html).toContain('<a href="https://example.com/walks">the walks</a>');
		expect(out[0]!.html).toContain("Example Tourism, 1 High St, Exampletown EX1 1AA<br>");
		expect(out[0]!.text).toMatch(/Change what you get, or unsubscribe: https:\/\/example\.com\/newsletter\/manage\?s=sub_/);
		expect(await get(t, id)).toMatchObject({ status: "sent", sent: 4, failed: 0, skipped: 2, finishedAt: expect.any(String) });
		const events = (t.storage.deliveries!.all() as Array<{ data: any }>).map((d) => d.data.event);
		expect(events).toEqual(["newsletter.campaign.started", "newsletter.campaign.sent"]);
		await sendAll(t, 2);
		expect(sent(t, "Spring walks")).toHaveLength(4);
	});

	it("sends a big list one budget-sized batch at a time", async () => {
		const t = await setup({ batchSize: 500 });
		const now = new Date().toISOString();
		const { subscriberId } = await import("../../src/model");
		const rows = await Promise.all(Array.from({ length: 30 }, async (_, i) => ({ id: await subscriberId(`n${i}@example.org`), data: { email: `n${i}@example.org`, name: null, status: "confirmed", topics: [], frequency: "all", pausedUntil: null, consent: null, confirmHash: null, confirmSentAt: null, softBounces: 0, createdAt: now, confirmedAt: now, unsubscribedAt: null, custom: {} } })));
		await t.ctx.storage.subscribers.putMany(rows);
		const id = await campaign(t, { subject: "Big" });
		await api(t, "campaigns/send", { id });
		await minute(t);
		const first = sent(t, "Big").length;
		expect(first).toBeGreaterThan(5);
		expect(first).toBeLessThan(20);
		await sendAll(t, 5);
		expect(new Set(sent(t, "Big").map((m) => m.to)).size).toBe(30);
		expect(sent(t, "Big")).toHaveLength(30);
	});

	it("sends more per run when the call budget is raised for in-process sites", async () => {
		const t = await setup({ batchSize: 50, callBudget: 200 });
		for (let i = 0; i < 4; i++) await confirmed(t, `ip${i}@example.org`);
		const id = await campaign(t, { subject: "Fast" });
		await api(t, "campaigns/send", { id });
		await minute(t);
		expect(sent(t, "Fast")).toHaveLength(4);
	});

	it("does nothing when the batch can't fit in the call budget", async () => {
		const t = await setup();
		await confirmed(t, "x@example.org");
		const id = await campaign(t, { subject: "Tight" });
		await api(t, "campaigns/send", { id });
		const { budgeted } = await import("@cherwell/emdash-kit");
		const { sendBatch } = await import("../../src/campaigns");
		const { settings } = await import("../../src/model");
		const s = await settings(t.ctx);
		const ctx = budgeted(t.ctx, "tight", 16);
		expect(await sendBatch(ctx, s)).toBe(0);
		expect(sent(t, "Tight")).toHaveLength(0);
		expect(t.kv.keys("send:lease")).toEqual([]);
	});

	it("never runs two batches at once", async () => {
		const t = await setup();
		await confirmed(t, "x@example.org");
		const id = await campaign(t, { subject: "Leased" });
		await api(t, "campaigns/send", { id });
		await t.ctx.kv.set("send:lease", { until: Date.now() + 60_000 });
		await minute(t);
		expect(sent(t, "Leased")).toHaveLength(0);
		await t.ctx.kv.set("send:lease", { until: Date.now() - 1 });
		await minute(t);
		expect(sent(t, "Leased")).toHaveLength(1);
	});

	it("keeps the counts when someone pauses mid-batch, and carries on after resuming", async () => {
		const t = await setup({ batchSize: 2 });
		for (const who of ["a", "b", "c"]) await confirmed(t, `${who}@example.org`);
		const id = await campaign(t, { subject: "Raced" });
		await api(t, "campaigns/send", { id });
		// Pause the campaign while the first batch is being mailed.
		const send = t.ctx.email.send;
		t.ctx.email.send = async (m: any) => {
			await t.ctx.storage.campaigns.updateIf(id, { where: {}, set: { status: "paused" } });
			return send(m);
		};
		await minute(t);
		t.ctx.email.send = send;
		expect(await get(t, id)).toMatchObject({ status: "paused", sent: 2 });
		await minute(t);
		expect(sent(t, "Raced")).toHaveLength(2);
		expect(await api(t, "campaigns/state", { id, to: "sending" })).toEqual({ ok: true });
		await sendAll(t, 2);
		expect(sent(t, "Raced").map((m) => m.to).sort()).toEqual(["a@example.org", "b@example.org", "c@example.org"]);
		expect(await get(t, id)).toMatchObject({ status: "sent", sent: 3, skipped: 0 });
	});

	it("doesn't mark a campaign sent if it was cancelled during its last batch", async () => {
		const t = await setup();
		await confirmed(t, "a@example.org");
		const id = await campaign(t, { subject: "Stopped" });
		await api(t, "campaigns/send", { id });
		const send = t.ctx.email.send;
		t.ctx.email.send = async (m: any) => {
			await t.ctx.storage.campaigns.updateIf(id, { where: {}, set: { status: "cancelled" } });
			return send(m);
		};
		await minute(t);
		expect(await get(t, id)).toMatchObject({ status: "cancelled", sent: 1 });
	});

	it("sends a paused subscriber nothing until the pause is over, then only what they chose", async () => {
		const t = await setup();
		at("2026-06-01T10:00:00Z");
		const p = await confirmed(t, "p@example.org", ["walks"]);
		await pub(t, "preferences", { s: p.s, k: p.k, pauseDays: 3 });
		const first = await campaign(t, { subject: "During" });
		await api(t, "campaigns/send", { id: first });
		await sendAll(t, 2);
		expect(sent(t, "During")).toHaveLength(0);
		at("2026-06-05T10:00:00Z");
		const events = await campaign(t, { subject: "Events only", topics: ["events"] });
		await api(t, "campaigns/send", { id: events });
		await sendAll(t, 2);
		expect(sent(t, "Events only")).toHaveLength(0);
		const walks = await campaign(t, { subject: "Walks", topics: ["walks"] });
		await api(t, "campaigns/send", { id: walks });
		await sendAll(t, 2);
		expect(sent(t, "Walks")).toHaveLength(1);
	});

	it("does nothing without an email transport", async () => {
		const t = await setup({}, { email: false });
		const { sendBatch, retryFailed } = await import("../../src/campaigns");
		const { settings } = await import("../../src/model");
		const s = await settings(t.ctx);
		expect(await sendBatch(t.ctx, s)).toBe(0);
		expect(await retryFailed(t.ctx, s)).toBe(0);
	});

	it("strips line breaks from the subject", async () => {
		const t = await setup();
		await confirmed(t, "a@example.org");
		const id = await campaign(t, { subject: "Hi\r\nBcc: x@example.net" });
		await api(t, "campaigns/send", { id });
		await minute(t);
		expect(mails(t, "a@example.org").at(-1)!.subject).toBe("Hi Bcc: x@example.net");
	});
});

describe("retries", () => {
	async function failing(t: Awaited<ReturnType<typeof setup>>, failFor: Set<string>) {
		const send = t.ctx.email.send;
		t.ctx.email.send = async (m: any) => {
			if (failFor.has(m.to)) throw new Error(`refused ${m.to}`);
			return send(m);
		};
	}

	it("retries failures up to three attempts, then gives up and moves on", async () => {
		const t = await setup({ replyTo: "reply@example.com" });
		const down = new Set(["flaky@example.org", "dead@example.org"]);
		await confirmed(t, "flaky@example.org");
		await confirmed(t, "dead@example.org");
		await failing(t, down);
		const id = await campaign(t, { subject: "Retry me" });
		await api(t, "campaigns/send", { id });
		await minute(t);
		expect(await get(t, id)).toMatchObject({ status: "sent", sent: 0, failed: 2 });
		down.delete("flaky@example.org");
		await minute(t);
		const flaky = mails(t, "flaky@example.org").filter((m) => m.subject === "Retry me");
		expect(flaky).toHaveLength(1);
		expect(flaky[0]).toMatchObject({ replyTo: "reply@example.com", html: expect.stringContaining("Change what you get") });
		expect(await get(t, id)).toMatchObject({ sent: 1, failed: 1 });
		await sendAll(t, 4);
		const sends = (t.storage.sends!.all() as Array<{ data: any }>).map((x) => [x.data.subscriberId.length > 0, x.data.status, x.data.attempts]);
		expect(sends.map((x) => x[1]).sort()).toEqual(["abandoned", "sent"]);
		expect(Math.max(...sends.map((x) => x[2] as number))).toBe(3);
	});

	it("doesn't let five dead sends block every retry behind them", async () => {
		const t = await setup();
		const down = new Set<string>();
		for (let i = 0; i < 6; i++) {
			await confirmed(t, `d${i}@example.org`);
			down.add(`d${i}@example.org`);
		}
		await failing(t, down);
		const id = await campaign(t, { subject: "Queue" });
		await api(t, "campaigns/send", { id });
		await sendAll(t, 8);
		expect((t.storage.sends!.all() as Array<{ data: any }>).every((x) => x.data.status === "abandoned")).toBe(true);
	});

	it("gives up on sends to people who left, and on cancelled campaigns; waits while paused", async () => {
		const t = await setup();
		const down = new Set(["left@example.org", "c1@example.org", "p1@example.org"]);
		const left = await confirmed(t, "left@example.org");
		await confirmed(t, "c1@example.org");
		await failing(t, down);
		const a = await campaign(t, { subject: "A" });
		await api(t, "campaigns/send", { id: a });
		await minute(t);
		await pub(t, "preferences", { s: left.s, k: left.k, unsubscribe: true });
		await api(t, "campaigns/state", { id: a, to: "cancelled" }).catch(() => null);
		await t.ctx.storage.campaigns.updateIf(a, { where: {}, set: { status: "cancelled" } });
		down.clear();
		await minute(t);
		expect((t.storage.sends!.all() as Array<{ data: any }>).map((x) => x.data.status)).toEqual(["abandoned", "abandoned"]);
		expect(mails(t).filter((m) => m.subject === "A")).toHaveLength(0);

		await confirmed(t, "p1@example.org");
		down.add("p1@example.org");
		const b = await campaign(t, { subject: "B" });
		await api(t, "campaigns/send", { id: b });
		await minute(t);
		await t.ctx.storage.campaigns.updateIf(b, { where: {}, set: { status: "paused" } });
		down.clear();
		await minute(t);
		expect(mails(t, "p1@example.org").filter((m) => m.subject === "B")).toHaveLength(0);
		await api(t, "campaigns/state", { id: b, to: "sending" });
		await sendAll(t, 2);
		expect(mails(t, "p1@example.org").filter((m) => m.subject === "B")).toHaveLength(1);
	});

	it("puts a send back to failed when the retry fails too", async () => {
		const t = await setup();
		await confirmed(t, "x@example.org");
		await failing(t, new Set(["x@example.org"]));
		const id = await campaign(t, { subject: "Again" });
		await api(t, "campaigns/send", { id });
		// The run that fails the batch retries straight away too.
		await minute(t);
		expect((t.storage.sends!.all() as Array<{ data: any }>)[0]!.data).toMatchObject({ status: "failed", attempts: 2 });
	});
});

describe("scheduling and state", () => {
	it("schedules, releases when due, and returns to draft", async () => {
		const t = await setup();
		at("2026-06-01T10:00:00Z");
		await confirmed(t, "f@example.org");
		const id = await campaign(t, { subject: "Later" });
		expect(await api(t, "campaigns/send", { id, sendAt: "2026-06-02T09:00:00+01:00" })).toEqual({ ok: true });
		expect(await get(t, id)).toMatchObject({ status: "scheduled", sendAt: "2026-06-02T08:00:00.000Z" });
		await minute(t);
		expect(sent(t, "Later")).toHaveLength(0);
		at("2026-06-02T08:00:30Z");
		await sendAll(t, 2);
		expect(sent(t, "Later")).toHaveLength(1);
		expect(await get(t, id)).toMatchObject({ status: "sent" });

		const back = await campaign(t, { subject: "Back" });
		await api(t, "campaigns/send", { id: back, sendAt: "2026-07-01T09:00:00Z" });
		expect(await api(t, "campaigns/state", { id: back, to: "draft" })).toEqual({ ok: true });
		expect(await get(t, back)).toMatchObject({ status: "draft", sendAt: null });
		expect(await api(t, "campaigns/state", { id: back, to: "paused" })).toEqual({ ok: false, error: "WRONG_STATE" });
		expect(await api(t, "campaigns/state", { id: back, to: "bogus" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
	});

	it("sends now when the send time has already passed", async () => {
		const t = await setup();
		const id = await campaign(t);
		await api(t, "campaigns/send", { id, sendAt: "2020-01-01T00:00:00Z" });
		expect(await get(t, id)).toMatchObject({ status: "sending", sendAt: null });
	});

	it("pauses, resumes and cancels", async () => {
		const t = await setup();
		await confirmed(t, "f@example.org");
		const id = await campaign(t, { subject: "Paused" });
		await api(t, "campaigns/send", { id, sendAt: new Date(Date.now() + 86_400_000).toISOString() });
		await api(t, "campaigns/state", { id, to: "paused" });
		expect(await api(t, "campaigns/state", { id, to: "draft" })).toEqual({ ok: false, error: "WRONG_STATE" });
		await api(t, "campaigns/state", { id, to: "sending" });
		await api(t, "campaigns/state", { id, to: "cancelled" });
		await sendAll(t, 2);
		expect(sent(t, "Paused")).toHaveLength(0);
		expect(await api(t, "campaigns/state", { id, to: "sending" })).toEqual({ ok: false, error: "WRONG_STATE" });
	});

	it("releases a few due campaigns a run, within the budget", async () => {
		const t = await setup();
		await t.ctx.storage.webhooks.put("whe_1", { url: "https://hooks.example/x", events: ["*"], active: true, description: null, createdAt: "2026-01-01" });
		at("2026-06-01T10:00:00Z");
		await confirmed(t, "a@example.org");
		const ids: string[] = [];
		for (let i = 0; i < 6; i++) {
			const id = await campaign(t, { subject: `S${i}` });
			await api(t, "campaigns/send", { id, sendAt: "2026-06-01T11:00:00Z" });
			ids.push(id);
		}
		at("2026-06-01T11:01:00Z");
		await sendAll(t, 12);
		for (const id of ids) expect(await get(t, id)).toMatchObject({ status: "sent" });
		expect(mails(t, "a@example.org").filter((m) => /^S\d$/.test(m.subject))).toHaveLength(6);
	});
});

describe("digests", () => {
	const publish = async (t: Awaited<ReturnType<typeof setup>>, collection: string, content: Record<string, unknown>) => {
		const { runHook } = await import("@cherwell/emdash-kit/testing");
		const { plugin } = await import("./helpers");
		return runHook(t, plugin, "content:afterPublish", { collection, content });
	};

	it("collects newly published entries from the chosen collections, once each, and drafts a digest", async () => {
		const t = await setup({ digestCollections: "posts, events" }, { publicUrls: { "posts:p1": "https://example.com/spring", "posts:p2": "https://example.com/summer" } });
		await publish(t, "posts", { id: "p1", slug: "spring", data: { title: "Spring is here", excerpt: "Bluebells at last." } });
		await publish(t, "posts", { id: "p1", slug: "spring", data: { title: "Spring is here (updated)" } });
		await publish(t, "posts", { id: "p2", data: { title: "Summer", summary: "Long days." } });
		await publish(t, "events", { id: "e1", slug: "fair" });
		await publish(t, "events", { data: { title: "No id" } });
		await publish(t, "pages", { id: "x", data: { title: "Ignored" } });
		const queue = await api(t, "campaigns/digest", {}, undefined);
		expect(queue.ok).toBe(true);
		const { callRoute } = await import("@cherwell/emdash-kit/testing");
		const { plugin, ADMIN } = await import("./helpers");
		const items = await callRoute(t, plugin, "campaigns/digest", {}, { user: ADMIN, method: "GET" });
		expect(items).toEqual({ ok: true, items: [] });
		const c = await get(t, queue.id);
		expect(c).toMatchObject({ digest: true, status: "draft", subject: "What's new" });
		expect(c.body).toContain("## Spring is here (updated)\n\n[Read more](https://example.com/spring)");
		expect(c.body).not.toContain("Bluebells");
		expect(c.body).toContain("## Summer\n\nLong days.\n\n[Read more](https://example.com/summer)");
		expect(c.body).toContain("## fair");
		expect(c.body).not.toContain("Ignored");
		expect(await api(t, "campaigns/digest", {})).toEqual({ ok: false, error: "NOTHING_NEW" });
	});

	it("lists the queue, and takes a subject or the digest subject setting", async () => {
		const t = await setup({ digestCollections: "posts", digestSubject: "Nouvelles" });
		await publish(t, "posts", { id: "p1", data: { title: "One" } });
		const { callRoute } = await import("@cherwell/emdash-kit/testing");
		const { plugin, ADMIN } = await import("./helpers");
		const q = await callRoute(t, plugin, "campaigns/digest", {}, { user: ADMIN, method: "GET" });
		expect(q.items).toEqual([expect.objectContaining({ title: "One", url: null, summary: null })]);
		const res = await api(t, "campaigns/digest", { subject: "   " });
		expect((await get(t, res.id)).subject).toBe("Nouvelles");
		await publish(t, "posts", { id: "p2", data: { title: "Two" } });
		const res2 = await api(t, "campaigns/digest", { subject: "June news" });
		expect((await get(t, res2.id)).subject).toBe("June news");
	});

	it("swallows failures in the publish hook", async () => {
		const t = await setup({ digestCollections: "posts" });
		t.ctx.kv.getVersioned = async () => {
			throw new Error("kv down");
		};
		await publish(t, "posts", { id: "p1", data: { title: "One" } });
		expect(t.logs.some((l) => l.level === "error")).toBe(true);
	});

	it("keeps trying when another publish wins the race for the queue", async () => {
		const t = await setup({ digestCollections: "posts" });
		const cas = t.ctx.kv.compareAndSet.bind(t.ctx.kv);
		let first = true;
		t.ctx.kv.compareAndSet = async (k: string, r: string | null, v: unknown) => {
			if (k === "digest:queue" && first) {
				first = false;
				return { applied: false };
			}
			return cas(k, r, v);
		};
		await publish(t, "posts", { id: "p1", data: { title: "One" } });
		expect(await t.ctx.kv.get("digest:queue")).toHaveLength(1);
	});
});
