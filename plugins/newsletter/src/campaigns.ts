import type { StorageCollection } from "emdash";
import type { PluginContext } from "emdash/plugin";
import { z } from "zod";

import { type RenderedEmail, Refusal, audit, budgetOf, emit, id, list, prepareEmail } from "@cherwell/emdash-kit";
import { EMAILS } from "./emails";
import { type Campaign, type Settings, type Subscriber, oneLine, parseSendAt, stores } from "./model";
import { isSuppressed, manageLink } from "./subscribers";

/**
 * Campaigns. Sending runs from cron, one batch at a time under a single-runner
 * lease, so a long list never breaks the sandbox's per-run limits and two
 * runs never overlap. Each (campaign, subscriber) pair is claimed before it
 * is mailed; failures are retried up to three times; nobody gets one twice.
 */

export const CampaignInput = z.object({
	subject: z.string().trim().min(1).max(200),
	body: z.string().trim().min(1).max(100_000),
	topics: z.array(z.string().max(60)).max(20).optional(),
	sendAt: z
		.string()
		.datetime({ offset: true })
		.optional()
		.or(z.literal("")),
});

// ── Light Markdown to text and HTML ────────────────────────────────────────

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function inline(s: string): string {
	return esc(s)
		.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
		.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, text: string, url: string) => `<a href="${url}">${text}</a>`);
}

/** Paragraphs, # headings, - lists, [links](https://…) and **bold**. Anything else is plain text. */
export function render(body: string): { text: string; html: string } {
	const blocks = body.replace(/\r\n/g, "\n").split(/\n{2,}/);
	const html = blocks
		.map((b) => {
			const lines = b.split("\n");
			if (/^#{1,3} /.test(b)) {
				const level = b.match(/^#+/)![0].length + 1;
				return `<h${level} style="font-size:${level === 2 ? 22 : 18}px;margin:24px 0 8px">${inline(b.replace(/^#+ /, ""))}</h${level}>`;
			}
			if (lines.every((l) => /^[-*] /.test(l))) return `<ul>${lines.map((l) => `<li>${inline(l.slice(2))}</li>`).join("")}</ul>`;
			return `<p style="margin:0 0 16px">${lines.map(inline).join("<br>")}</p>`;
		})
		.join("\n");
	const text = body.replace(/\*\*(.+?)\*\*/g, "$1").replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, "$1 ($2)");
	return { text, html };
}

/** The campaign template (emails.ts "campaign"), loaded once per batch: two host calls. */
export type CampaignRender = (vars: Record<string, string>) => RenderedEmail;
const loaded = new WeakMap<PluginContext, CampaignRender>();
/** Kept for the rest of the invocation, so the retries after a batch reuse the batch's (retryFailed). */
export async function campaignTemplate(ctx: PluginContext): Promise<CampaignRender> {
	const template = (await prepareEmail(ctx, EMAILS, "campaign"))!;
	loaded.set(ctx, template);
	return template;
}

/** One campaign email for one subscriber: the same for a batch, a retry and a test. */
export function compose(template: CampaignRender, s: Settings, c: Pick<Campaign, "subject" | "body">, manage: string, subjectPrefix = "") {
	const { text, html } = render(c.body);
	const mail = template({ title: c.subject, body: text, bodyHtml: html, sender: s.senderName, postalAddress: s.postalAddress, manage, unsubscribeText: s.unsubscribeText });
	return {
		...(s.replyTo ? { replyTo: s.replyTo } : {}),
		...mail,
		subject: oneLine(`${subjectPrefix}${mail.subject}`),
	};
}

// ── Lifecycle ──────────────────────────────────────────────────────────────

export async function draft(ctx: PluginContext, input: z.infer<typeof CampaignInput>, actor: string, digest = false) {
	const c: Campaign = {
		subject: input.subject,
		body: input.body,
		topics: input.topics ?? [],
		digest,
		status: "draft",
		sendAt: null,
		cursor: null,
		sent: 0,
		failed: 0,
		skipped: 0,
		createdAt: new Date().toISOString(),
		startedAt: null,
		finishedAt: null,
		createdBy: actor,
	};
	const campaignId = id("cmp");
	await stores(ctx).campaigns.put(campaignId, c);
	await audit(ctx, actor, "campaign.draft", campaignId, null, { subject: c.subject });
	return campaignId;
}

export async function updateDraft(ctx: PluginContext, campaignId: string, input: Partial<z.infer<typeof CampaignInput>>, actor: string) {
	const set: Partial<Campaign> = {};
	if (input.subject) set.subject = input.subject;
	if (input.body) set.body = input.body;
	if (input.topics) set.topics = input.topics;
	const res = await stores(ctx).campaigns.updateIf(campaignId, { where: { status: "draft" }, set: set as Record<string, unknown> });
	if (!res.applied) throw new Refusal("NOT_DRAFT");
	await audit(ctx, actor, "campaign.update", campaignId, null, Object.keys(set));
}

/** Start now, or at `sendAt`. Refuses without a sender name and postal address (the law requires them). */
export async function start(ctx: PluginContext, s: Settings, campaignId: string, sendAt: string | null, actor: string) {
	if (!s.senderName || !s.postalAddress) throw new Refusal("SENDER_DETAILS_MISSING");
	if (!ctx.email) throw new Refusal("NO_EMAIL_TRANSPORT");
	// A send time that isn't a date must never mean "now": refuse it rather than mail the whole list.
	const at = sendAt ? parseSendAt(sendAt, s.timeZone) : null;
	if (sendAt && !at) throw new Refusal("INVALID_SEND_AT");
	const when = at && Date.parse(at) > Date.now() ? at : null;
	const res = await stores(ctx).campaigns.updateIf(campaignId, { where: { status: "draft" }, set: when ? { status: "scheduled", sendAt: when } : { status: "sending", startedAt: new Date().toISOString() } });
	if (!res.applied) throw new Refusal("NOT_DRAFT");
	await audit(ctx, actor, when ? "campaign.schedule" : "campaign.start", campaignId, null, { sendAt: when });
	if (!when) await emit(ctx, "newsletter.campaign.started", { id: campaignId, subject: res.data?.subject });
}

export async function setState(ctx: PluginContext, campaignId: string, to: "paused" | "sending" | "cancelled" | "draft", actor: string) {
	const from: Record<string, Campaign["status"][]> = { paused: ["sending", "scheduled"], sending: ["paused"], cancelled: ["draft", "scheduled", "sending", "paused"], draft: ["scheduled"] };
	const res = await stores(ctx).campaigns.updateIf(campaignId, { where: { status: { in: from[to]! } }, set: to === "draft" ? { status: "draft", sendAt: null } : { status: to } });
	if (!res.applied) throw new Refusal("WRONG_STATE");
	await audit(ctx, actor, `campaign.${to}`, campaignId);
}

/** Scheduled campaigns whose time has come start sending. */
export async function releaseScheduled(ctx: PluginContext) {
	const due = await stores(ctx).campaigns.query({ where: { status: "scheduled", sendAt: { lte: new Date().toISOString() } }, limit: 5 });
	const budget = budgetOf(ctx);
	for (const c of due.items) {
		if (!budget.fits(16)) break;
		const res = await stores(ctx).campaigns.updateIf(c.id, { where: { status: "scheduled" }, set: { status: "sending", startedAt: new Date().toISOString() } });
		if (res.applied) await emit(ctx, "newsletter.campaign.started", { id: c.id, subject: c.data.subject });
	}
}

// ── Sending ────────────────────────────────────────────────────────────────

const LEASE = "send:lease";
const LEASE_MS = 120_000;

async function acquireLease(ctx: PluginContext): Promise<string | null> {
	const cur = await ctx.kv.getVersioned<{ until: number }>(LEASE);
	if (cur && cur.value.until > Date.now()) return null;
	const res = await ctx.kv.compareAndSet(LEASE, cur?.revision ?? null, { until: Date.now() + LEASE_MS });
	return res.applied ? res.revision : null;
}

/** Confirmed, or paused with the pause over. */
const active = (sub: Subscriber, today: string) => sub.status === "confirmed" || (sub.status === "paused" && !!sub.pausedUntil && sub.pausedUntil <= today);

function wants(sub: Subscriber, c: Campaign, today: string): boolean {
	// Someone back from a pause still gets only the topics and frequency they chose.
	if (!active(sub, today)) return false;
	if (sub.frequency === "digest" && !c.digest) return false;
	return !c.topics.length || sub.topics.some((t) => c.topics.includes(t));
}

/** One batch of the oldest sending campaign. Returns how many were mailed. */
export async function sendBatch(ctx: PluginContext, s: Settings): Promise<number> {
	if (!ctx.email) return 0;
	const { campaigns, subscribers, sends } = stores(ctx);
	const live = (await campaigns.query({ where: { status: "sending" }, orderBy: { startedAt: "asc" }, limit: 1 })).items[0];
	if (!live) return 0;
	const lease = await acquireLease(ctx);
	if (!lease) return 0;
	const budget = budgetOf(ctx);
	// Fixed costs: the subscriber page, existing sends, claims, results, the
	// campaign update, the signing key, a webhook (up to four), the lease
	// release and the webhook delivery run after this (13); each recipient
	// then costs one email.
	// …and the campaign template (2).
	const size = Math.min(s.batchSize, budget.remaining() - 15);
	if (size < 1) {
		await ctx.kv.delete(LEASE);
		return 0;
	}
	const today = new Date().toISOString().slice(0, 10);
	let sent = 0;
	let failed = 0;
	let skipped = 0;
	try {
		const page = await subscribers.query({ where: { status: { in: ["confirmed", "paused"] } }, orderBy: { createdAt: "asc" }, limit: size, cursor: live.data.cursor ?? undefined });
		const keys = page.items.map((x) => `${live.id}:${x.id}`);
		const already = keys.length ? await sends.getMany(keys) : new Map();
		const todo = page.items.filter((x) => !already.has(`${live.id}:${x.id}`) && wants(x.data, live.data, today));
		skipped = page.items.length - todo.length;
		const now = new Date().toISOString();
		if (todo.length) await sends.putMany(todo.map((x) => ({ id: `${live.id}:${x.id}`, data: { key: `${live.id}:${x.id}`, campaignId: live.id, subscriberId: x.id, status: "claimed" as const, attempts: 1, at: now } })));
		const template = await campaignTemplate(ctx);
		const results: Array<{ id: string; data: { key: string; campaignId: string; subscriberId: string; status: "sent" | "failed"; attempts: number; at: string } }> = [];
		for (const x of todo) {
			const manage = await manageLink(ctx, s, { id: x.id, origin: x.data.origin });
			try {
				await ctx.email.send({ to: x.data.email, ...compose(template, s, live.data, manage) });
				sent++;
				results.push({ id: `${live.id}:${x.id}`, data: { key: `${live.id}:${x.id}`, campaignId: live.id, subscriberId: x.id, status: "sent", attempts: 1, at: now } });
			} catch {
				failed++;
				results.push({ id: `${live.id}:${x.id}`, data: { key: `${live.id}:${x.id}`, campaignId: live.id, subscriberId: x.id, status: "failed", attempts: 1, at: now } });
			}
		}
		if (results.length) await sends.putMany(results);
		const done = !page.hasMore;
		// Progress is recorded even if someone paused or cancelled the campaign while this batch was out, so
		// the counts stay true and a resumed campaign carries on after these people rather than skipping them.
		const progress = { cursor: page.cursor ?? live.data.cursor };
		const delta = { sent: { inc: sent }, failed: { inc: failed }, skipped: { inc: skipped } };
		const finished = done && (await campaigns.updateIf(live.id, { where: { status: "sending" }, set: { ...progress, status: "sent", finishedAt: new Date().toISOString() }, delta })).applied;
		if (!finished) await campaigns.updateIf(live.id, { where: {}, set: progress, delta });
		if (finished) await emit(ctx, "newsletter.campaign.sent", { id: live.id, subject: live.data.subject, sent: live.data.sent + sent, failed: live.data.failed + failed });
	} finally {
		await ctx.kv.delete(LEASE);
	}
	return sent;
}

export const MAX_ATTEMPTS = 3;

/**
 * Retry failed sends, up to three attempts, a few at a time. Sends that can't succeed (out of attempts, the
 * subscriber gone, unsubscribed or suppressed, the campaign cancelled) are marked abandoned, so they never
 * block the queue for the ones behind them. A paused campaign's failures wait for it to resume.
 */
export async function retryFailed(ctx: PluginContext, s: Settings) {
	if (!ctx.email) return 0;
	const { sends, subscribers, campaigns } = stores(ctx);
	const failed = await sends.query({ where: { status: "failed" }, limit: 5 });
	const today = new Date().toISOString().slice(0, 10);
	const abandon = (sendId: string) => sends.updateIf(sendId, { where: { status: "failed" }, set: { status: "abandoned" } });
	let ok = 0;
	// The campaign template is loaded on the first retry that sends (two more calls).
	let template: CampaignRender | undefined = loaded.get(ctx);
	for (const f of failed.items) {
		if (!budgetOf(ctx).fits(template ? 8 : 10)) break;
		if (f.data.attempts >= MAX_ATTEMPTS) {
			await abandon(f.id);
			continue;
		}
		const [sub, c] = await Promise.all([subscribers.get(f.data.subscriberId), campaigns.get(f.data.campaignId)]);
		if (!sub || !c || c.status === "cancelled" || !active(sub, today) || (await isSuppressed(ctx, sub.email))) {
			await abandon(f.id);
			continue;
		}
		if (c.status !== "sent" && c.status !== "sending") continue;
		const claimed = await sends.updateIf(f.id, { where: { status: "failed" }, set: { status: "claimed" }, delta: { attempts: { inc: 1 } } });
		if (!claimed.applied) continue;
		const manage = await manageLink(ctx, s, { id: f.data.subscriberId, origin: sub.origin });
		try {
			await ctx.email.send({ to: sub.email, ...compose((template ??= await campaignTemplate(ctx)), s, c, manage) });
			await sends.updateIf(f.id, { where: { status: "claimed" }, set: { status: "sent" } });
			await campaigns.updateIf(f.data.campaignId, { where: {}, delta: { sent: { inc: 1 }, failed: { dec: 1 } } });
			ok++;
		} catch {
			await sends.updateIf(f.id, { where: { status: "claimed" }, set: { status: "failed" } });
		}
	}
	return ok;
}

// ── Digests from published posts ───────────────────────────────────────────

interface Published {
	title: string;
	url: string | null;
	summary: string | null;
	at: string;
}

/** Remember a newly published entry for the next digest. */
export async function notePublished(ctx: PluginContext, s: Settings, collection: string, content: Record<string, unknown>) {
	if (!list(s.digestCollections).includes(collection)) return;
	const entryId = String(content.id ?? "");
	if (!entryId) return;
	const url = (await ctx.content?.getPublicUrl?.(collection, entryId).catch(() => null)) ?? null;
	const data = (content.data ?? content) as Record<string, unknown>;
	const item: Published = { title: String(data.title ?? content.slug ?? entryId).slice(0, 200), url, summary: typeof data.summary === "string" ? data.summary.slice(0, 300) : typeof data.excerpt === "string" ? data.excerpt.slice(0, 300) : null, at: new Date().toISOString() };
	for (let i = 0; i < 2; i++) {
		const cur = await ctx.kv.getVersioned<Published[]>("digest:queue");
		const next = [...(cur?.value ?? []).filter((p) => p.url !== url || !url), item].slice(-50);
		if ((await ctx.kv.compareAndSet("digest:queue", cur?.revision ?? null, next)).applied) return;
	}
}

export async function digestQueue(ctx: PluginContext) {
	return (await ctx.kv.get<Published[]>("digest:queue")) ?? [];
}

/** Turn everything published since the last digest into a draft campaign. */
export async function draftDigest(ctx: PluginContext, actor: string, subject: string) {
	const items = await digestQueue(ctx);
	if (!items.length) throw new Refusal("NOTHING_NEW");
	subject = oneLine(subject).slice(0, 200);
	if (!subject) throw new Refusal("INVALID_INPUT");
	const body = items.map((p) => `## ${p.title}\n\n${p.summary ? `${p.summary}\n\n` : ""}${p.url ? `[Read more](${p.url})` : ""}`).join("\n\n");
	const campaignId = await draft(ctx, { subject, body }, actor, true);
	await ctx.kv.delete("digest:queue");
	return campaignId;
}

export type { StorageCollection };
