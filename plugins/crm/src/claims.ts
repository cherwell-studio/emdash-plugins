import type { PluginContext } from "emdash/plugin";
import { z } from "zod";

import { Refusal, allow, audit, emit, honeypot, id, list, sha256, token, turnstile } from "@cherwell/emdash-kit";
import { type Claim, type Settings, stores } from "./model";
import { addToOrganisation, createOrganisation, currentLinks, ensurePerson, linkOf, logActivity, orgForEntry, personByEmail, setRole, updateOrganisation } from "./records";

/**
 * "Is this your business?": a public claim on an entry, confirmed by email,
 * scored, then decided by staff (or approved automatically above a score).
 * The emailed link opens a page on the site that posts back, so mail
 * scanners that follow links can't confirm on someone's behalf.
 */

export const ClaimInput = z.object({
	entry: z.string().regex(/^[a-z][a-z0-9_]*:[A-Za-z0-9_-]{1,64}$/),
	scope: z.string().trim().max(60).optional().default(""),
	name: z.string().trim().min(1).max(120),
	email: z.string().trim().toLowerCase().email().max(254),
	jobTitle: z.string().trim().max(80).optional(),
	message: z.string().trim().max(1000).optional(),
	turnstileToken: z.string().max(4096).optional(),
	website: z.string().optional(),
});

const ACCEPTED = { ok: true as const };

async function publishedEntry(ctx: PluginContext, s: Settings, ref: string) {
	const [collection, entryId] = ref.split(":") as [string, string];
	const allowed = list(s.claimCollections);
	if (!allowed.length || !allowed.includes(collection)) return null;
	const item = await ctx.content?.get(collection, entryId).catch(() => null);
	if (!item || item.status !== "published") return null;
	return { title: String(item.data.title ?? item.slug ?? entryId).slice(0, 200), website: typeof item.data.website === "string" ? item.data.website : null };
}

export async function submitClaim(ctx: PluginContext, s: Settings, raw: unknown, meta: { ip: string | null }) {
	const input = (raw ?? {}) as Record<string, unknown>;
	if (honeypot(input)) return ACCEPTED;
	const p = ClaimInput.safeParse(input);
	if (!p.success) throw new Refusal("INVALID_INPUT");
	const c = p.data;
	if (!(await turnstile(ctx, c.turnstileToken, meta.ip))) throw new Refusal("CHALLENGE_FAILED");
	// The same answer whether limited, unknown or accepted: nothing to learn by probing.
	if (!(await allow(ctx, "claim-ip", meta.ip, s.claimIpLimit, 3600))) return ACCEPTED;
	if (!(await allow(ctx, "claim-email", c.email, 3, 86_400))) return ACCEPTED;
	if (!(await allow(ctx, "claim-entry", c.entry, 5, 86_400))) return ACCEPTED;
	const entry = await publishedEntry(ctx, s, c.entry);
	if (!entry) return ACCEPTED;

	const secret = token(24);
	const claim: Claim = {
		entryRef: c.entry,
		entryTitle: entry.title,
		scope: c.scope,
		orgId: await orgForEntry(ctx, c.entry),
		name: c.name,
		email: c.email,
		jobTitle: c.jobTitle || null,
		message: c.message || null,
		status: "pending",
		tokenHash: await sha256(secret),
		score: 0,
		signals: [],
		reason: null,
		createdAt: new Date().toISOString(),
		verifiedAt: null,
		decidedAt: null,
		decidedBy: null,
	};
	await stores(ctx).claims.put(id("clm"), claim);
	if (ctx.email) {
		const link = `${s.claimConfirmUrl.startsWith("/") ? `${ctx.site.url.replace(/\/$/, "")}${s.claimConfirmUrl}` : s.claimConfirmUrl}?t=${encodeURIComponent(secret)}`;
		await ctx.email.send({
			to: c.email,
			...(s.replyTo ? { replyTo: s.replyTo } : {}),
			subject: `Confirm your claim on ${entry.title}`,
			text: `Hello,\n\nSomeone asked to manage ${entry.title} using this address. If it was you, confirm here within ${s.claimLinkDays === 1 ? "1 day" : `${s.claimLinkDays} days`}:\n\n${link}\n\nIf it wasn't you, ignore this email and nothing happens.\n${s.senderName ? `\n${s.senderName}\n` : ""}`,
		});
	}
	return ACCEPTED;
}

async function score(ctx: PluginContext, s: Settings, claim: Claim, website: string | null) {
	const signals: string[] = [];
	let total = 0;
	const domain = claim.email.split("@")[1] ?? "";
	const host = (() => {
		try {
			return website ? new URL(website).hostname.replace(/^www\./, "").toLowerCase() : null;
		} catch {
			return null;
		}
	})();
	if (host && (domain === host || domain.endsWith(`.${host}`))) {
		total += 50;
		signals.push("domain_match:+50");
	}
	if (list(s.freeMailDomains).includes(domain)) {
		total -= 20;
		signals.push("free_mail:-20");
	}
	if (claim.orgId) {
		const person = await personByEmail(ctx, claim.email);
		if (person && (await linkOf(ctx, claim.orgId, person.id))) {
			total += 60;
			signals.push("on_record:+60");
		}
	}
	const yearAgo = new Date(Date.now() - 365 * 86_400_000).toISOString();
	const rejected = await stores(ctx).claims.query({ where: { entryRef: claim.entryRef, status: "rejected", createdAt: { gte: yearAgo } }, limit: 1 });
	if (rejected.items.length) {
		total -= 30;
		signals.push("recently_rejected:-30");
	}
	return { score: total, signals };
}

/** The claimant confirms (by POST from the site's confirm page). */
export async function confirmClaim(ctx: PluginContext, s: Settings, secret: string) {
	if (!secret || secret.length > 100) throw new Refusal("INVALID_TOKEN");
	const { claims, orgs } = stores(ctx);
	const found = (await claims.query({ where: { tokenHash: await sha256(secret) }, limit: 1 })).items[0];
	if (!found || found.data.createdAt < new Date(Date.now() - s.claimLinkDays * 86_400_000).toISOString()) throw new Refusal("INVALID_TOKEN");
	if (found.data.status !== "pending") return { status: found.data.status };
	const org = found.data.orgId ? await orgs.get(found.data.orgId) : null;
	const entry = await publishedEntry(ctx, s, found.data.entryRef);
	const { score: total, signals } = await score(ctx, s, found.data, org?.website ?? entry?.website ?? null);
	const res = await claims.updateIf(found.id, { where: { status: "pending" }, set: { status: "verified", score: total, signals, verifiedAt: new Date().toISOString() } });
	if (!res.applied) return { status: "verified" };
	await emit(ctx, "crm.claim.verified", { id: found.id, entry: found.data.entryRef, score: total });
	if (s.claimAutoApprove > 0 && total >= s.claimAutoApprove) {
		await decideClaim(ctx, s, found.id, "approve", null, "system");
		return { status: "approved" };
	}
	return { status: "verified" };
}

/** Staff decision. Approval makes the claimant an owner, links the entry, and tells the existing owners. */
export async function decideClaim(ctx: PluginContext, s: Settings, claimId: string, decision: "approve" | "reject" | "hold", reason: string | null, actor: string) {
	const { claims, people } = stores(ctx);
	const claim = await claims.get(claimId);
	const to = { approve: "approved", reject: "rejected", hold: "held" } as const;
	if (!Object.hasOwn(to, decision)) throw new Refusal("INVALID_INPUT");
	if (!claim) throw new Refusal("NOT_FOUND");
	if (decision === "reject" && !reason) throw new Refusal("REASON_REQUIRED");
	const res = await claims.updateIf(claimId, { where: { status: { in: ["verified", "held"] } }, set: { status: to[decision], reason, decidedAt: new Date().toISOString(), decidedBy: actor } });
	if (!res.applied) throw new Refusal("ALREADY_DECIDED");

	if (decision === "approve") {
		// Whoever runs the entry now wins over whoever ran it when the claim was made.
		let orgId = (await orgForEntry(ctx, claim.entryRef)) ?? claim.orgId;
		if (!orgId) orgId = (await createOrganisation(ctx, s, { name: claim.entryTitle, entries: [claim.entryRef] }, actor, true)).id;
		else {
			const org = await stores(ctx).orgs.get(orgId);
			if (org && !org.entries.includes(claim.entryRef)) await updateOrganisation(ctx, s, orgId, { entries: [...org.entries, claim.entryRef] }, actor);
		}
		const existingOwners = (await currentLinks(ctx, { orgId })).filter((l) => l.data.role === s.ownerRole);
		const person = await ensurePerson(ctx, s, { email: claim.email, name: claim.name }, actor, true);
		const link = await linkOf(ctx, orgId, person.id);
		if (link && !link.data.until) await setRole(ctx, link.id, s.ownerRole, actor);
		else await addToOrganisation(ctx, orgId, person.id, { role: s.ownerRole, jobTitle: claim.jobTitle, primary: existingOwners.length === 0 }, actor);
		await claims.updateIf(claimId, { where: {}, set: { orgId } });
		await logActivity(ctx, orgId, { kind: "system", text: `${claim.name} became an owner by claiming ${claim.entryTitle}`, by: actor, byName: null, visibleToMember: true });
		if (ctx.email) {
			const owners = await people.getMany(existingOwners.filter((l) => l.data.personId !== person.id).map((l) => l.data.personId));
			for (const o of [...owners.values()].slice(0, 5)) {
				await ctx.email.send({ to: o.email, subject: `${claim.name} now helps manage ${claim.entryTitle}`, text: `Hello ${o.name},\n\n${claim.name} (${claim.email}) claimed ${claim.entryTitle} and was approved as an owner. If you don't recognise them, reply to this email straight away.\n` });
			}
		}
	}
	if (ctx.email && decision !== "hold") {
		const membersUrl = s.membersUrl.startsWith("http") ? s.membersUrl : `${ctx.site.url.replace(/\/$/, "")}${s.membersUrl}`;
		await ctx.email.send({
			to: claim.email,
			...(s.replyTo ? { replyTo: s.replyTo } : {}),
			subject: decision === "approve" ? `You can now manage ${claim.entryTitle}` : `About your claim on ${claim.entryTitle}`,
			text:
				decision === "approve"
					? `Hello ${claim.name},\n\nYour claim is approved. Sign in with this email address to keep the details right:\n\n${membersUrl}\n`
					: `Hello ${claim.name},\n\nWe couldn't approve your claim: ${reason}\n\nReply to this email if you think that's wrong.\n`,
		});
	}
	await audit(ctx, actor, `claim.${decision}`, claimId, { status: claim.status }, { status: to[decision], reason });
	await emit(ctx, `crm.claim.${to[decision]}`, { id: claimId, entry: claim.entryRef, email: claim.email, name: claim.name });
}

/** Unconfirmed claims go once their link expires, decided ones after the retention period. */
export async function pruneClaims(ctx: PluginContext, s: Settings) {
	const { claims } = stores(ctx);
	const weekAgo = new Date(Date.now() - s.claimLinkDays * 86_400_000).toISOString();
	const stale = await claims.query({ where: { status: "pending", createdAt: { lt: weekAgo } }, limit: 50 });
	const old = await claims.query({ where: { createdAt: { lt: new Date(Date.now() - s.claimDays * 86_400_000).toISOString() } }, limit: 50 });
	const ids = [...stale.items, ...old.items.filter((c) => ["approved", "rejected", "withdrawn"].includes(c.data.status))].map((c) => c.id);
	return ids.length ? claims.deleteMany([...new Set(ids)]) : 0;
}
