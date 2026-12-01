import type { PluginContext } from "emdash/plugin";
import { z } from "zod";

import { type FieldDef, Refusal, allow, audit, budgetOf, emit, honeypot, json, parseCsv, sha256, signValue, token, turnstile, validateFields, verifyValue } from "@cherwell/emdash-kit";
import { type Settings, type Subscriber, emailHash, network, originFor, stores, subscriberId, topicsOf } from "./model";

/**
 * Subscribers: double opt-in, preferences, unsubscribing and suppression.
 *
 * Every public answer is the same `{ ok: true }`, so the form reveals nothing
 * about who is on the list. Links in emails land on site pages that post
 * back; mail scanners that follow links can't confirm or unsubscribe anyone.
 */

const API = "/_emdash/api/plugins/newsletter";
const ACCEPTED = { ok: true as const };
const RESEND_AFTER_MS = 10 * 60_000;

export const SubscribeInput = z.object({
	email: z.string().trim().toLowerCase().email().max(254),
	name: z.string().trim().max(120).optional(),
	topics: z.array(z.string().max(60)).max(20).optional(),
	source: z.string().max(300).optional(),
	origin: z.string().max(300).optional(),
	turnstileToken: z.string().max(4096).optional(),
	website: z.string().optional(),
	custom: z.record(z.string(), z.unknown()).optional(),
});

/** Manage links: subscriber id plus a signature that never expires. */
export async function manageLink(ctx: PluginContext, s: Settings, sub: { id: string; origin?: string | null }, path = s.managePath) {
	const sig = await signValue(ctx, "manage", sub.id);
	return `${originFor(ctx, s, sub.origin)}${path}?s=${encodeURIComponent(sub.id)}&k=${sig}`;
}

const suppressionId = async (email: string) => `sup_${(await emailHash(email)).slice(0, 32)}`;

export async function isSuppressed(ctx: PluginContext, email: string) {
	return (await stores(ctx).suppressions.get(await suppressionId(email))) !== null;
}

/** Unsubscribed and manual suppressions can be undone by confirming again; bounces, complaints and erasure can't. */
const permanent = (reason: string | undefined) => reason === "bounce" || reason === "complaint" || reason === "erased";

export async function suppress(ctx: PluginContext, email: string, reason: "unsubscribed" | "bounce" | "complaint" | "erased" | "manual") {
	const hash = await emailHash(email);
	await stores(ctx).suppressions.put(`sup_${hash.slice(0, 32)}`, { hash, reason, at: new Date().toISOString() });
}

function footer(s: Settings, manage: string) {
	return `\n\n—\n${s.senderName}${s.postalAddress ? `, ${s.postalAddress}` : ""}\n${s.unsubscribeText}: ${manage}\n`;
}

export const CONFIRM_EMAIL = "Hello{name},\n\nPlease confirm you'd like our newsletter:\n\n{link}\n\nThe link works for {days} days. If you didn't ask for this, ignore this email and you won't hear from us.";

/**
 * A name fit to greet someone with in an email we send to an address anyone can type in: letters, spaces
 * and a little punctuation only, so the signup form can't be used to mail links or messages to strangers.
 */
const greetable = (name: string | null) => (name && /^[\p{L}\p{M}' .-]{1,60}$/u.test(name) ? name : null);

function confirmationEmail(s: Settings, name: string | null, link: string) {
	const template = s.confirmEmail.trim() || CONFIRM_EMAIL;
	const greet = greetable(name);
	const vars: Record<string, string> = { name: greet ? ` ${greet}` : "", link, days: String(s.confirmDays), sender: s.senderName };
	let text = template.replace(/\{(name|link|days|sender)\}/g, (_, k: string) => vars[k]!);
	if (!template.includes("{link}")) text += `\n\n${link}`;
	const subject = s.confirmSubject ? s.confirmSubject.replace(/\{sender\}/g, s.senderName) : `Please confirm your subscription${s.senderName ? ` to ${s.senderName}` : ""}`;
	return { subject, text: `${text}\n${s.senderName ? `\n${s.senderName}${s.postalAddress ? `, ${s.postalAddress}` : ""}\n` : ""}` };
}

/** Public signup. Sends (or re-sends, at most every ten minutes) the confirmation link. */
export async function subscribe(ctx: PluginContext, s: Settings, raw: unknown, meta: { ip: string | null }) {
	const input = (raw ?? {}) as Record<string, unknown>;
	if (honeypot(input)) return ACCEPTED;
	const p = SubscribeInput.safeParse(input);
	if (!p.success) throw new Refusal("INVALID_INPUT");
	const d = p.data;
	if (!(await turnstile(ctx, d.turnstileToken, meta.ip))) throw new Refusal("CHALLENGE_FAILED");
	if (!(await allow(ctx, "sub-ip", meta.ip, s.signupsPerIp, 3600))) return ACCEPTED;
	if (!(await allow(ctx, "sub-email", d.email, 3, 86_400))) return ACCEPTED;
	// A suppressed address may come back, but only by confirming again; bounces, complaints and erasure never.
	const sup = await stores(ctx).suppressions.get(await suppressionId(d.email));
	if (permanent(sup?.reason)) return ACCEPTED;
	const { subscribers } = stores(ctx);
	const id = await subscriberId(d.email);
	const existing = await subscribers.get(id);
	// Someone already subscribed (or taking a break) is left alone: a stranger typing their address in
	// mustn't be able to turn them back into an unconfirmed signup, which the daily prune would delete.
	if (existing?.status === "confirmed" || existing?.status === "paused") return ACCEPTED;
	// The resend throttle is for an outstanding link; a used one doesn't hold back a new signup.
	if (existing?.confirmHash && existing.confirmSentAt && Date.now() - Date.parse(existing.confirmSentAt) < RESEND_AFTER_MS) return ACCEPTED;

	const allowedTopics = topicsOf(s);
	const topics = (d.topics ?? []).filter((t) => allowedTopics.includes(t));
	const { values: custom } = validateFields(json<FieldDef[]>(s.subscriberFields, []), d.custom ?? {});
	const secret = token(24);
	const now = new Date().toISOString();
	const origin = originFor(ctx, s, d.origin);
	const next: Subscriber = {
		email: d.email,
		name: d.name || existing?.name || null,
		// An unsubscribed person stays unsubscribed until they confirm again.
		status: existing?.status === "unsubscribed" ? "unsubscribed" : "pending",
		topics: topics.length ? topics : (existing?.topics ?? allowedTopics),
		frequency: existing?.frequency ?? "all",
		pausedUntil: null,
		consent: { wording: s.consentWording, at: now, source: d.source ?? null, network: network(meta.ip), method: "double-opt-in" },
		confirmHash: await sha256(secret),
		confirmSentAt: now,
		softBounces: existing?.softBounces ?? 0,
		// An unconfirmed signup counts from its latest request, so a fresh link isn't pruned before it expires.
		createdAt: existing && existing.status !== "pending" ? existing.createdAt : now,
		confirmedAt: existing?.confirmedAt ?? null,
		unsubscribedAt: existing?.unsubscribedAt ?? null,
		custom: { ...existing?.custom, ...custom },
		origin,
	};
	await subscribers.put(id, next);
	if (ctx.email) {
		const mail = confirmationEmail(s, next.name, `${origin}${s.confirmPath}?s=${encodeURIComponent(id)}&t=${encodeURIComponent(secret)}`);
		await ctx.email.send({ to: d.email, ...(s.replyTo ? { replyTo: s.replyTo } : {}), ...mail });
	}
	return ACCEPTED;
}

/** The confirm page posts the id and token here. */
export async function confirm(ctx: PluginContext, s: Settings, id: string, secret: string) {
	const { subscribers } = stores(ctx);
	const cur = await subscribers.getVersioned(id);
	const sub = cur?.value;
	if (!cur || !sub?.confirmHash || !sub.confirmSentAt || Date.now() - Date.parse(sub.confirmSentAt) > s.confirmDays * 86_400_000) throw new Refusal("INVALID_TOKEN");
	if ((await sha256(secret)) !== sub.confirmHash) throw new Refusal("INVALID_TOKEN");
	// A link sent before the address bounced or complained can't bring it back.
	const supId = await suppressionId(sub.email);
	const sup = await stores(ctx).suppressions.get(supId);
	if (permanent(sup?.reason)) throw new Refusal("INVALID_TOKEN");
	// Single use: the write only lands on the revision whose token we checked.
	const res = await subscribers.compareAndSet(id, cur.revision, { ...sub, status: "confirmed", confirmHash: null, confirmedAt: new Date().toISOString(), unsubscribedAt: null, pausedUntil: null });
	if (!res.applied) throw new Refusal("INVALID_TOKEN");
	if (sup) await stores(ctx).suppressions.delete(supId);
	await audit(ctx, "public", "subscriber.confirm", id);
	await emit(ctx, "newsletter.subscriber.confirmed", { id, email: sub.email, topics: sub.topics, source: sub.consent?.source ?? null });
	return { manage: await manageLink(ctx, s, { id, origin: sub.origin }) };
}

/** What the preference centre shows, for a valid manage link. */
export async function preferences(ctx: PluginContext, s: Settings, id: string, sig: string) {
	if (!(await verifyValue(ctx, "manage", id, sig))) throw new Refusal("INVALID_TOKEN");
	const sub = await stores(ctx).subscribers.get(id);
	if (!sub) throw new Refusal("INVALID_TOKEN");
	return { email: sub.email.replace(/^(.).*(@.*)$/, "$1…$2"), status: sub.status, topics: sub.topics, frequency: sub.frequency, pausedUntil: sub.pausedUntil, available: topicsOf(s) };
}

export const PreferencesInput = z.object({
	s: z.string().max(60),
	k: z.string().max(64),
	topics: z.array(z.string().max(60)).max(20).optional(),
	frequency: z.enum(["all", "digest"]).optional(),
	pauseDays: z.number().int().min(0).max(366).optional(),
	unsubscribe: z.boolean().optional(),
});

/** The preference centre posts changes here: topics, frequency, pause, or leave altogether. */
export async function updatePreferences(ctx: PluginContext, s: Settings, input: z.infer<typeof PreferencesInput>) {
	if (!(await verifyValue(ctx, "manage", input.s, input.k))) throw new Refusal("INVALID_TOKEN");
	const { subscribers } = stores(ctx);
	const sub = await subscribers.get(input.s);
	if (!sub) throw new Refusal("INVALID_TOKEN");
	if (input.unsubscribe) {
		await subscribers.updateIf(input.s, { where: {}, set: { status: "unsubscribed", unsubscribedAt: new Date().toISOString(), pausedUntil: null } });
		await suppress(ctx, sub.email, "unsubscribed");
		await audit(ctx, "public", "subscriber.unsubscribe", input.s);
		await emit(ctx, "newsletter.subscriber.unsubscribed", { id: input.s, email: sub.email });
		return { status: "unsubscribed" };
	}
	const allowed = topicsOf(s);
	const set: Partial<Subscriber> = {};
	if (input.topics) set.topics = input.topics.filter((t) => allowed.includes(t));
	if (input.frequency) set.frequency = input.frequency;
	if (input.pauseDays !== undefined) {
		set.pausedUntil = input.pauseDays ? new Date(Date.now() + input.pauseDays * 86_400_000).toISOString().slice(0, 10) : null;
		if (sub.status === "confirmed" || sub.status === "paused") set.status = input.pauseDays ? "paused" : "confirmed";
	}
	await subscribers.updateIf(input.s, { where: {}, set: set as Record<string, unknown> });
	await emit(ctx, "newsletter.subscriber.updated", { id: input.s, ...set });
	return { status: set.status ?? sub.status };
}

/**
 * Bounces and complaints from your email provider (Resend, Postmark, SES via
 * a small adapter): a hard bounce or complaint suppresses at once; soft
 * bounces after the limit in settings.
 */
export const BounceInput = z.object({ email: z.string().trim().toLowerCase().email(), type: z.enum(["bounce", "soft_bounce", "complaint"]) });

export async function bounce(ctx: PluginContext, s: Settings, input: z.infer<typeof BounceInput>) {
	const { subscribers } = stores(ctx);
	const id = await subscriberId(input.email);
	const sub = await subscribers.get(id);
	if (input.type === "soft_bounce" && sub) {
		const res = await subscribers.updateIf(id, { where: {}, delta: { softBounces: { inc: 1 } } });
		if (!res.applied || (res.data?.softBounces ?? 0) < s.softBounceLimit) return;
	}
	await suppress(ctx, input.email, input.type === "complaint" ? "complaint" : "bounce");
	if (sub) await subscribers.updateIf(id, { where: {}, set: { status: "unsubscribed", unsubscribedAt: new Date().toISOString(), confirmHash: null } });
	await audit(ctx, "provider", `subscriber.${input.type}`, id);
	await emit(ctx, "newsletter.subscriber.suppressed", { id, reason: input.type });
}

/** Admin: add someone with consent evidence you hold (they still get a confirmation unless the evidence is an import). */
export async function importCsv(ctx: PluginContext, s: Settings, csv: string, actor: string) {
	const rows = parseCsv(csv).slice(0, 2000);
	const { subscribers } = stores(ctx);
	const budget = budgetOf(ctx);
	let added = 0;
	let skipped = 0;
	const left: Array<Record<string, string>> = [];
	for (const r of rows) {
		// A row costs three calls; keep room for the queue and audit writes after the loop and for the
		// subscribers page the admin shows next (about nine), so a big paste never goes over the budget.
		if (!budget.fits(12)) {
			left.push(r);
			continue;
		}
		const email = (r.email ?? "").trim().toLowerCase();
		// Consent evidence: a real date for when they agreed, not just any text in the column.
		if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !r.consent_at || !Number.isFinite(Date.parse(r.consent_at)) || (await isSuppressed(ctx, email))) {
			skipped++;
			continue;
		}
		const id = await subscriberId(email);
		const existing = await subscribers.get(id);
		if (existing) {
			skipped++;
			continue;
		}
		const now = new Date().toISOString();
		await subscribers.put(id, {
			email,
			name: r.name || null,
			status: "confirmed",
			topics: (r.topics ?? "").split(";").map((t) => t.trim()).filter((t) => topicsOf(s).includes(t)),
			frequency: "all",
			pausedUntil: null,
			consent: { wording: r.consent_wording || "Imported with consent recorded elsewhere", at: r.consent_at, source: r.source || "import", network: null, method: "imported" },
			confirmHash: null,
			confirmSentAt: null,
			softBounces: 0,
			createdAt: now,
			confirmedAt: r.consent_at,
			unsubscribedAt: null,
			custom: {},
		});
		added++;
	}
	await ctx.kv.set("import:left", left);
	await audit(ctx, actor, "subscribers.import", "subscribers", null, { added, skipped, queued: left.length });
	return { added, skipped, queued: left.length };
}

/** Continue an import that didn't fit in one call. */
export async function continueImport(ctx: PluginContext, s: Settings, actor: string) {
	const left = (await ctx.kv.get<Array<Record<string, string>>>("import:left")) ?? [];
	if (!left.length) return null;
	const cols = Object.keys(left[0]!);
	const csv = [cols.join(","), ...left.map((r) => cols.map((c) => `"${(r[c] ?? "").replace(/"/g, '""')}"`).join(","))].join("\n");
	return importCsv(ctx, s, csv, actor);
}

/** Subject access: what is held about an address. */
export async function exportSubscriber(ctx: PluginContext, email: string) {
	const id = await subscriberId(email);
	const sub = await stores(ctx).subscribers.get(id);
	const sends = await stores(ctx).sends.query({ where: { subscriberId: id }, limit: 100 });
	if (!sub && !sends.items.length) throw new Refusal("NOT_FOUND");
	return { exportedAt: new Date().toISOString(), plugin: "newsletter", subscriber: sub ? { id, ...sub, confirmHash: undefined } : null, sends: sends.items.map((x) => ({ campaignId: x.data.campaignId, status: x.data.status, at: x.data.at })), suppressed: await isSuppressed(ctx, email) };
}

/** Erasure: delete the subscriber and their send records, keep only a hashed suppression so they're never mailed again. */
export async function eraseSubscriber(ctx: PluginContext, email: string, actor: string) {
	const id = await subscriberId(email);
	const { subscribers, sends } = stores(ctx);
	const existed = await subscribers.delete(id);
	const theirs = await sends.query({ where: { subscriberId: id }, limit: 100 });
	if (theirs.items.length) await sends.deleteMany(theirs.items.map((x) => x.id));
	await suppress(ctx, email, "erased");
	await audit(ctx, actor, "subscriber.erase", id);
	return { erased: existed };
}

/** Retention: unconfirmed signups go after `pendingDays`. */
export async function prunePending(ctx: PluginContext, s: Settings, rounds = 5) {
	const before = new Date(Date.now() - s.pendingDays * 86_400_000).toISOString();
	const budget = budgetOf(ctx);
	let removed = 0;
	// Up to 100 a round, while the call budget allows, so a burst of unconfirmed signups doesn't build a backlog.
	for (let i = 0; i < rounds && budget.fits(2); i++) {
		const old = await stores(ctx).subscribers.query({ where: { status: "pending", createdAt: { lt: before } }, limit: 100 });
		if (!old.items.length) break;
		removed += await stores(ctx).subscribers.deleteMany(old.items.map((x) => x.id));
		if (!old.hasMore) break;
	}
	return removed;
}

export { API, footer };
