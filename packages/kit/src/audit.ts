import type { StorageCollection } from "emdash";
import type { PluginContext } from "emdash/plugin";

import { id } from "./crypto";

/**
 * The audit trail: who changed what, when, from what to what. One host call
 * per entry. Actors are EmDash user ids (or "system", "public", "api"),
 * never emails, so the trail itself holds as little personal data as it can.
 *
 * Manifest storage: "audit": { "indexes": ["at", "target", "actor", ["target", "at"]] }
 */

export interface AuditEntry {
	at: string;
	actor: string;
	action: string;
	target: string;
	before: unknown;
	after: unknown;
}

const col = (ctx: PluginContext) => (ctx.storage as Record<string, StorageCollection<unknown> | undefined>).audit as StorageCollection<AuditEntry> | undefined;

export const actorOf = (routeCtx: { user?: { id: string } }, fallback = "api") => routeCtx.user?.id ?? fallback;

/** Only the fields that changed, so entries stay small. */
export function diff(before: Record<string, unknown> | null | undefined, after: Record<string, unknown> | null | undefined) {
	if (!before || !after) return { before: before ?? null, after: after ?? null };
	const b: Record<string, unknown> = {};
	const a: Record<string, unknown> = {};
	for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
		if (k === "updatedAt") continue;
		if (JSON.stringify(before[k]) !== JSON.stringify(after[k])) {
			b[k] = before[k];
			a[k] = after[k];
		}
	}
	return { before: b, after: a };
}

export async function audit(ctx: PluginContext, actor: string, action: string, target: string, before?: unknown, after?: unknown) {
	const c = col(ctx);
	if (!c) return;
	await c.put(id("aud"), { at: new Date().toISOString(), actor, action, target, before: before ?? null, after: after ?? null });
}

export async function auditFor(ctx: PluginContext, target: string, limit = 50, cursor?: string) {
	const c = col(ctx);
	if (!c) return { items: [], cursor: undefined, hasMore: false };
	const res = await c.query({ where: { target }, orderBy: { at: "desc" }, limit, cursor });
	return { items: res.items.map((i) => i.data), cursor: res.cursor, hasMore: res.hasMore };
}

export async function recentAudit(ctx: PluginContext, limit = 50, cursor?: string) {
	const c = col(ctx);
	if (!c) return { items: [], cursor: undefined, hasMore: false };
	const res = await c.query({ orderBy: { at: "desc" }, limit, cursor });
	return { items: res.items.map((i) => i.data), cursor: res.cursor, hasMore: res.hasMore };
}

/** Delete entries older than `days`, a bounded batch per call. */
export async function pruneAudit(ctx: PluginContext, days: number) {
	const c = col(ctx);
	if (!c || days <= 0) return 0;
	const old = await c.query({ where: { at: { lt: new Date(Date.now() - days * 86_400_000).toISOString() } }, limit: 100 });
	return old.items.length ? c.deleteMany(old.items.map((i) => i.id)) : 0;
}
