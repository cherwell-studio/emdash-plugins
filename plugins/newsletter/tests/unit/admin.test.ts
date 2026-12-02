import { callRoute, runHook } from "@cherwell/emdash-kit/testing";
import { describe, expect, it } from "vitest";

import { ADMIN, EDITOR, admin, api, at, campaign, click, confirmed, get, load, mails, minute, plugin, pub, setup, submit, text } from "./helpers";

const toastOf = (v: any) => v.toast as { type: string; message: string } | undefined;

describe("admin pages", () => {
	it("renders the campaigns page, with warnings for missing sender details and transport", async () => {
		const t = await setup({ senderName: "", timeZone: "Europe/London" }, { email: false });
		const empty = await load(t, "/campaigns");
		expect(text(empty)).toContain("No campaigns yet");
		expect(text(empty)).toContain("Add your sender name and postal address");
		expect(text(empty)).toContain("No email transport is installed");
		const id = await campaign(t, { subject: "Draft one" });
		await t.ctx.storage.campaigns.updateIf(id, { where: {}, set: { status: "sent", sent: 3, failed: 1, skipped: 2, finishedAt: "2026-06-01T10:00:00Z" } });
		await campaign(t, { subject: "Draft two" });
		const view = await load(t, "/campaigns");
		expect(text(view)).toContain("3 sent, 1 failed, 2 skipped");
		expect(text(view)).toContain("Europe/London time");
		// Only campaigns that can still change are offered in the action form.
		const act = view.blocks.find((b: any) => b.block_id === "act");
		expect(text(act)).toContain("Draft two");
		expect(text(act)).not.toContain("Draft one");
		expect(text(await load(t, "/unknown"))).toContain("Campaigns");
	});

	it("pages through campaigns and subscribers", async () => {
		const t = await setup();
		for (let i = 0; i < 26; i++) await t.ctx.storage.campaigns.put(`cmp_${String(i).padStart(2, "0")}`, { subject: `C${i}`, body: "b", topics: [], digest: false, status: "draft", sendAt: null, cursor: null, sent: 0, failed: 0, skipped: 0, createdAt: `2026-01-${String(i + 1).padStart(2, "0")}T00:00:00Z`, startedAt: null, finishedAt: null, createdBy: null });
		const first = await load(t, "/campaigns");
		const table = first.blocks.find((b: any) => b.type === "table");
		expect(table.next_cursor ?? table.nextCursor).toBeTruthy();
		const next = await click(t, "campaigns_page", table.next_cursor ?? table.nextCursor);
		expect(text(next)).toContain("C0");
		const subs = await click(t, "subs_page", { cursor: undefined });
		expect(text(subs)).toContain("Subscribers");
		expect(text(await click(t, "unknown_action"))).toContain("Campaigns");
	});

	it("renders subscribers with counts, finds one, and offers the export link", async () => {
		const t = await setup();
		await confirmed(t, "found@example.org");
		await pub(t, "subscribe", { email: "waiting@example.org" });
		const view = await load(t, "/subscribers");
		expect(text(view)).toContain("deleted after 14 days");
		expect(text(view)).toContain("found@example.org");
		expect(text(view)).toMatch(/\/_emdash\/api\/plugins\/newsletter\/export\?t=export\./);
		expect(text(view)).toContain("Import subscribers");
		expect(text(await submit(t, "find", { email: "found@example.org" }))).toContain("confirmed");
		expect(text(await submit(t, "find", { email: "nobody@example.org" }))).toContain("No subscriber with that email.");
	});

	it("hides import from editors and refuses it if they try", async () => {
		const t = await setup();
		expect(text(await load(t, "/subscribers", EDITOR))).not.toContain("Import subscribers");
		const res = await submit(t, "import", { csv: "email,consent_at\nx@example.org,2026-01-01" }, EDITOR);
		expect(toastOf(res)).toEqual({ type: "error", message: "Only administrators can do that." });
		expect(t.storage.subscribers!.all()).toHaveLength(0);
		await t.ctx.kv.set("import:left", [{ email: "y@example.org", consent_at: "2026-01-01" }]);
		expect(toastOf(await click(t, "import_more", undefined, EDITOR))).toMatchObject({ type: "error" });
		expect(t.storage.subscribers!.all()).toHaveLength(0);
	});

	it("renders the widget", async () => {
		const t = await setup();
		await confirmed(t, "w@example.org");
		const view = await load(t, "widget:subscribers");
		expect(text(view)).toContain("Subscribers");
		expect(text(view)).toContain('"value":"1"');
	});

	it("renders the kit's webhook and audit screens", async () => {
		const t = await setup();
		expect(text(await load(t, "/webhooks"))).toContain("newsletter.subscriber.confirmed");
		expect((await load(t, "/audit")).blocks.length).toBeGreaterThan(0);
	});

	it("lets administrators add webhooks; editors get the read-only screen and can't change them", async () => {
		const t = await setup();
		const added = await submit(t, "kit:webhook_add", { url: "https://hooks.example/in", events: "newsletter.subscriber.*", description: "CRM" });
		expect(toastOf(added)).toEqual({ type: "success", message: "Webhook added" });
		expect(t.storage.webhooks!.all()).toHaveLength(1);
		const ro = await load(t, "/webhooks", EDITOR);
		expect(text(ro)).toContain("hooks.example/in");
		expect(text(ro)).not.toContain("kit:webhook_add");
		const refused = await submit(t, "kit:webhook_add", { url: "https://evil.example/x", events: "*" }, EDITOR);
		expect(toastOf(refused)).toEqual({ type: "error", message: "Only administrators can change webhooks." });
		const id = t.storage.webhooks!.all()[0]!.id;
		expect(toastOf(await click(t, "kit:webhook_remove", id, EDITOR))).toMatchObject({ type: "error" });
		expect(t.storage.webhooks!.all()).toHaveLength(1);
		const anonymous = await callRoute(t, plugin, "admin", { type: "form_submit", action_id: "kit:webhook_add", values: { url: "https://x.example/" } });
		expect(toastOf(anonymous)).toMatchObject({ type: "error" });
		expect(t.storage.webhooks!.all()).toHaveLength(1);
	});

	it("shows the digest page off, empty and with entries", async () => {
		const off = await setup();
		expect(text(await load(off, "/digest"))).toContain("Choose the collections");
		const t = await setup({ digestCollections: "posts", digestSubject: "Nouvelles" });
		expect(text(await load(t, "/digest"))).toContain("Nothing new since the last digest.");
		await runHook(t, plugin, "content:afterPublish", { collection: "posts", content: { id: "p1", data: { title: "Bluebells" } } });
		const view = await load(t, "/digest");
		expect(text(view)).toContain("Bluebells");
		expect(text(view)).toContain("Nouvelles: ");
		const res = await submit(t, "digest", { subject: "" });
		expect(toastOf(res)).toEqual({ type: "success", message: "Digest drafted with 1 entries" });
		const list = await api(t, "campaigns/list");
		expect(list.campaigns[0]).toMatchObject({ subject: "Nouvelles", digest: true });
		expect(toastOf(await submit(t, "digest", { subject: "x" }))).toEqual({ type: "error", message: "Nothing new to put in a digest." });
	});
});

describe("admin actions on campaigns", () => {
	it("composes a draft, and refuses an empty one", async () => {
		const t = await setup();
		const ok = await submit(t, "compose", { subject: "From admin", body: "Body", topics: "walks, events" });
		expect(toastOf(ok)).toEqual({ type: "success", message: "Draft saved" });
		const [c] = (await api(t, "campaigns/list")).campaigns;
		expect(c).toMatchObject({ subject: "From admin", topics: ["walks", "events"] });
		expect(toastOf(await submit(t, "compose", { subject: "", body: "" }))).toEqual({ type: "error", message: "Check the fields." });
	});

	it("sends a test that looks like the real email", async () => {
		const t = await setup({ replyTo: "reply@example.com" });
		const id = await campaign(t, { subject: "Look", body: "**Bold** text" });
		const res = await submit(t, "act", { id, action: "test" });
		expect(toastOf(res)).toEqual({ type: "success", message: "Test sent to admin@example.com" });
		const [m] = mails(t, "admin@example.com");
		expect(m).toMatchObject({ subject: "[Test] Look", replyTo: "reply@example.com" });
		expect(m!.html).toContain("<strong>Bold</strong>");
		expect(m!.html).toContain("Change what you get, or unsubscribe</a>");
		expect(m!.text).toContain("/newsletter/manage?s=sub_");
		expect(toastOf(await submit(t, "act", { id: "cmp_nope", action: "test" }))).toEqual({ type: "error", message: "Not found." });
	});

	it("starts and schedules for administrators only, reading bare times in the site's time zone", async () => {
		const t = await setup({ timeZone: "Europe/London" });
		at("2026-06-01T10:00:00Z");
		const id = await campaign(t);
		expect(toastOf(await submit(t, "act", { id, action: "start" }, EDITOR))).toEqual({ type: "error", message: "Only administrators can do that." });
		expect(toastOf(await submit(t, "act", { id, action: "start", sendAt: "2026-07-01 09:00" }))).toEqual({ type: "success", message: "Scheduled" });
		// 09:00 in London in summer is 08:00 UTC.
		expect((await api(t, "campaigns/get", { id })).campaign.sendAt).toBe("2026-07-01T08:00:00.000Z");
		const now = await campaign(t);
		expect(toastOf(await submit(t, "act", { id: now, action: "start" }))).toEqual({ type: "success", message: "Sending has started" });
	});

	it("never sends straight away when the send time is a typo", async () => {
		const t = await setup();
		await confirmed(t, "a@example.org");
		const id = await campaign(t, { subject: "Typo" });
		for (const sendAt of ["5 Jan 2027 9am", "2027-13-05 09:00", "2027-02-30 09:00", "tomorrow"]) {
			expect(toastOf(await submit(t, "act", { id, action: "start", sendAt }))).toEqual({ type: "error", message: "Send at isn't a date and time. Use the form 2027-01-05 09:00." });
		}
		await minute(t);
		expect(mails(t).filter((m) => m.subject === "Typo")).toHaveLength(0);
		expect((await api(t, "campaigns/get", { id })).campaign.status).toBe("draft");
	});

	it("pauses, resumes, unschedules and cancels, and refuses unknown actions", async () => {
		const t = await setup();
		const id = await campaign(t);
		await submit(t, "act", { id, action: "start", sendAt: "2099-01-01T09:00:00Z" });
		expect(toastOf(await submit(t, "act", { id, action: "unschedule" }))).toEqual({ type: "success", message: "Done" });
		await submit(t, "act", { id, action: "start" });
		expect(toastOf(await submit(t, "act", { id, action: "pause" }))).toMatchObject({ type: "success" });
		expect(toastOf(await submit(t, "act", { id, action: "resume" }))).toMatchObject({ type: "success" });
		expect(toastOf(await submit(t, "act", { id, action: "cancel" }))).toMatchObject({ type: "success" });
		expect(toastOf(await submit(t, "act", { id, action: "cancel" }))).toEqual({ type: "error", message: "That campaign can't do that right now." });
		expect(toastOf(await submit(t, "act", { id, action: "explode" }))).toEqual({ type: "error", message: "Check the fields." });
		expect(text(await submit(t, "unknown", {}))).toContain("Campaigns");
	});

	it("hides internal errors behind a generic message, and logs them", async () => {
		const t = await setup();
		t.ctx.storage.campaigns.put = async () => {
			throw new Error("disk full for admin@example.com");
		};
		const res = await submit(t, "compose", { subject: "S", body: "B" });
		expect(toastOf(res)).toEqual({ type: "error", message: "Something went wrong. Try again." });
		expect(text(t.logs)).toContain("<email>");
		expect(text(t.logs)).not.toContain("admin@example.com");
	});
});

describe("importing", () => {
	it("imports only rows with an email and a real consent date, skipping suppressed and existing addresses", async () => {
		const t = await setup();
		await confirmed(t, "exists@example.org");
		const { suppress } = await import("../../src/subscribers");
		await suppress(t.ctx, "gone@example.org", "erased");
		const csv = "Email,Name,Topics,Consent At,Source,Consent Wording\ng@example.org,G,walks;events;bogus,2026-03-01T10:00:00Z,old site,Yes please\nh@example.org,H,,,,\nyes@example.org,Y,,yes,,\nnot-an-email,X,,2026-03-01,,\nexists@example.org,E,,2026-03-01,,\ngone@example.org,Z,,2026-03-01,,\nplain@example.org,,,2026-03-02,,";
		const res = await submit(t, "import", { csv });
		expect(toastOf(res)).toEqual({ type: "success", message: "2 added, 5 skipped" });
		const g = (t.storage.subscribers!.all() as Array<{ data: any }>).find((r) => r.data.email === "g@example.org")!.data;
		expect(g).toMatchObject({ status: "confirmed", name: "G", topics: ["walks", "events"], confirmedAt: "2026-03-01T10:00:00Z", consent: { method: "imported", at: "2026-03-01T10:00:00Z", source: "old site", wording: "Yes please", network: null } });
		const plain = (t.storage.subscribers!.all() as Array<{ data: any }>).find((r) => r.data.email === "plain@example.org")!.data;
		expect(plain).toMatchObject({ name: null, topics: [], consent: { source: "import", wording: "Imported with consent recorded elsewhere" } });
	});

	it("queues what doesn't fit in one call and continues by button and by the daily cron", async () => {
		const t = await setup();
		const rows = Array.from({ length: 20 }, (_, i) => `q${i}@example.org,"Name, ${i}",,2026-03-01`).join("\n");
		const res = await submit(t, "import", { csv: `email,name,topics,consent_at\n${rows}` });
		const left = ((await t.ctx.kv.get("import:left")) as unknown[]).length;
		expect(left).toBeGreaterThan(0);
		expect(toastOf(res)!.message).toContain(`, ${left} more in the next run`);
		expect(text(await load(t, "/subscribers"))).toContain("import_more");
		const more = await click(t, "import_more");
		expect(toastOf(more)).toMatchObject({ type: "success" });
		for (let i = 0; i < 10 && ((await t.ctx.kv.get("import:left")) as unknown[]).length; i++) {
			at(new Date(Date.now() + 86_400_000 * (i + 1)).toISOString());
			await runHook(t, plugin, "cron", { name: "daily" });
		}
		expect(t.storage.subscribers!.all()).toHaveLength(20);
		expect((t.storage.subscribers!.all() as Array<{ data: any }>).find((r) => r.data.email === "q3@example.org")!.data.name).toBe("Name, 3");
		expect(toastOf(await click(t, "import_more"))).toEqual({ type: "success", message: "Done" });
	});
});

describe("data requests", () => {
	it("are for administrators only, on the page as in the API", async () => {
		const t = await setup();
		await confirmed(t, "dsar@example.org");
		expect(text(await load(t, "/privacy", EDITOR))).toContain("Only administrators can download or erase");
		const found = await submit(t, "privacy_find", { email: "dsar@example.org" }, EDITOR);
		expect(toastOf(found)).toMatchObject({ type: "error" });
		expect(text(found)).not.toContain("privacy/download");
		expect(toastOf(await click(t, "privacy_erase", "dsar@example.org", EDITOR))).toMatchObject({ type: "error" });
		expect(await api(t, "privacy/export", { email: "dsar@example.org" }, EDITOR)).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(await api(t, "privacy/erase", { email: "dsar@example.org" }, EDITOR)).toEqual({ ok: false, error: "FORBIDDEN" });
		expect(t.storage.subscribers!.all()).toHaveLength(1);
	});

	it("finds someone, gives a signed download, and erases them leaving only a hashed suppression", async () => {
		const t = await setup();
		await confirmed(t, "dsar@example.org");
		const id = await campaign(t, { subject: "Before" });
		await api(t, "campaigns/send", { id });
		await minute(t);
		expect(text(await load(t, "/privacy"))).toContain("Email address");
		expect(text(await submit(t, "privacy_find", { email: "nobody@example.org" }))).toContain("No subscriber with that email.");
		const view = await submit(t, "privacy_find", { email: "DSAR@example.org" });
		const link = text(view).match(/privacy\/download\?t=([^"]+)/)![1]!;
		const download = await callRoute(t, plugin, "privacy/download", { t: decodeURIComponent(link) }, { method: "GET" });
		const body = JSON.parse(download.body?.value ?? download.body);
		expect(body).toMatchObject({ plugin: "newsletter", subscriber: { email: "dsar@example.org", status: "confirmed" }, sends: [{ status: "sent" }], suppressed: false });
		expect(body.subscriber.confirmHash).toBeUndefined();
		expect((await callRoute(t, plugin, "privacy/download", { t: "privacy.x.1.y" }, { method: "GET" })).status).toBe(403);
		const erased = await click(t, "privacy_erase", "dsar@example.org");
		expect(toastOf(erased)).toEqual({ type: "success", message: "Erased" });
		expect(t.storage.subscribers!.all()).toHaveLength(0);
		expect(t.storage.sends!.all()).toHaveLength(0);
		const sup = t.storage.suppressions!.all();
		expect(sup).toHaveLength(1);
		expect(text(sup)).not.toContain("dsar@example.org");
		expect(await api(t, "privacy/export", { email: "dsar@example.org" })).toEqual({ ok: false, error: "NOT_FOUND" });
		expect(await api(t, "privacy/erase", { email: "dsar@example.org" })).toEqual({ ok: true, erased: false });
	});

	it("export what's held through the API", async () => {
		const t = await setup();
		await confirmed(t, "api@example.org");
		expect(await api(t, "privacy/export", { email: "API@example.org" })).toMatchObject({ ok: true, subscriber: { email: "api@example.org" }, sends: [], suppressed: false });
		expect(await api(t, "privacy/export", { email: "nope" })).toMatchObject({ ok: false, error: "INVALID_INPUT" });
		expect(await api(t, "privacy/erase", {})).toMatchObject({ ok: false, error: "INVALID_INPUT" });
	});
});

describe("public and API routes", () => {
	it("config tells the form what to offer", async () => {
		const t = await setup({ turnstileSecret: "x" });
		expect(await get(t, "config", {})).toEqual({ ok: true, topics: ["events", "walks"], consentWording: "Send me the newsletter. I can unsubscribe at any time.", turnstile: true });
	});

	it("exports confirmed subscribers as CSV from a signed link, safe for spreadsheets", async () => {
		const t = await setup();
		await confirmed(t, "csv@example.org", ["walks"]);
		await pub(t, "subscribe", { email: "pending@example.org", name: "=HYPERLINK(1)" });
		const view = await load(t, "/subscribers");
		const tok = decodeURIComponent(text(view).match(/export\?t=([^"]+)/)![1]!);
		const res = await callRoute(t, plugin, "export", { t: tok }, { method: "GET" });
		const csv = String(res.body?.value ?? res.body);
		expect(csv.split("\r\n")[0]).toBe("email,name,topics,frequency,consent_at,consent_wording,source,confirmed_at");
		expect(csv).toContain("csv@example.org");
		expect(csv).not.toContain("pending@example.org");
		expect((await callRoute(t, plugin, "export", {}, { method: "GET" })).status).toBe(403);
	});

	it("export pages through more than a hundred subscribers within the budget", async () => {
		const t = await setup();
		const now = new Date().toISOString();
		await t.ctx.storage.subscribers.putMany(Array.from({ length: 150 }, (_, i) => ({ id: `sub_${i}`, data: { email: `e${i}@example.org`, name: null, status: "confirmed", topics: [], frequency: "all", consent: null, createdAt: now, confirmedAt: now } })));
		const { signLink } = await import("@cherwell/emdash-kit");
		const res = await callRoute(t, plugin, "export", { t: await signLink(t.ctx, "export", "subscribers") }, { method: "GET" });
		expect(String(res.body?.value ?? res.body).trim().split("\r\n")).toHaveLength(151);
	});

	it("answers INTERNAL without details when something unexpected fails", async () => {
		const t = await setup();
		t.ctx.storage.subscribers.count = async () => {
			throw new Error("boom");
		};
		expect(await api(t, "subscribers/stats")).toEqual({ ok: false, error: "INTERNAL" });
	});

	it("exposes MCP tools backed by real routes", () => {
		const tools = (plugin as any).mcp.tools as Record<string, { route: string }>;
		for (const tool of Object.values(tools)) expect((plugin as any).routes[tool.route]).toBeDefined();
	});

	it("runs the activate hook and the daily cron within the budget", async () => {
		const t = await setup();
		expect([...t.cron.keys()].sort()).toEqual(["daily", "minute"]);
		t.calls.reset();
		await runHook(t, plugin, "cron", { name: "daily" });
		expect(t.calls.count).toBeLessThanOrEqual(28);
		await runHook(t, plugin, "cron", { name: "other" });
	});

	it("passes the admin locale through", async () => {
		const t = await setup();
		const view = await callRoute(t, plugin, "admin", { type: "page_load", page: "/campaigns" }, { user: ADMIN, ui: { locale: "fr" } });
		expect(text(view)).toContain("Campaigns");
		expect(text(await admin(t, { type: "page_load", page: "/campaigns" }, undefined))).toContain("Campaigns");
	});
});
