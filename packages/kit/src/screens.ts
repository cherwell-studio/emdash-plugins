import { type Block, type BlockInteraction, blocks as b, elements as e } from "@emdash-cms/blocks/server";
import type { StorageCollection } from "emdash";
import type { PluginContext } from "emdash/plugin";

import { recentAudit } from "./audit";
import { type View, cursorOf } from "./blocks";
import type { T } from "./i18n";
import { when } from "./i18n";
import { type Delivery, type Endpoint, addEndpoint, removeEndpoint, retryDelivery } from "./webhooks";

/**
 * Admin screens every plugin shares: webhooks and the audit trail. Each
 * plugin mounts them at /webhooks and /audit and passes interactions whose
 * action ids start with "kit:" here.
 */

const KIT_STRINGS = {
	"kit.webhooks.title": "Webhooks",
	"kit.webhooks.intro": "Send events to other systems as they happen. Requests are signed: check X-Webhook-Signature against your signing secret in this plugin's settings.",
	"kit.webhooks.empty.title": "No webhooks yet",
	"kit.webhooks.empty.text": "Add a URL below to send events to Zapier, Make, your CRM or your own code.",
	"kit.webhooks.url": "Endpoint URL (https)",
	"kit.webhooks.events": "Events (comma-separated, or * for all)",
	"kit.webhooks.description": "What it's for",
	"kit.webhooks.add": "Add webhook",
	"kit.webhooks.remove": "Remove",
	"kit.webhooks.removeConfirm": "Events stop going to {url}.",
	"kit.webhooks.deliveries": "Recent deliveries",
	"kit.webhooks.noDeliveries": "Nothing sent yet.",
	"kit.webhooks.retry": "Retry failed",
	"kit.webhooks.added": "Webhook added",
	"kit.webhooks.removed": "Webhook removed",
	"kit.webhooks.retried": "Queued again",
	"kit.webhooks.URL_INVALID": "That isn't a web address.",
	"kit.webhooks.URL_NOT_HTTPS": "Webhook URLs must start with https://",
	"kit.webhooks.WEBHOOKS_UNAVAILABLE": "Webhooks aren't set up for this plugin.",
	"kit.webhooks.FORBIDDEN": "Only administrators can change webhooks.",
	"kit.webhooks.readOnly": "Only administrators can add, remove or retry webhooks.",
	"kit.webhooks.EVENTS_INVALID": "None of those are events this plugin sends. Leave it blank or use * for all.",
	"kit.audit.title": "Audit trail",
	"kit.audit.intro": "Every change made in this plugin, by whom and when.",
	"kit.audit.empty": "No changes recorded yet.",
	"kit.col.url": "URL",
	"kit.col.events": "Events",
	"kit.col.what": "For",
	"kit.col.when": "When",
	"kit.col.event": "Event",
	"kit.col.status": "Status",
	"kit.col.attempts": "Attempts",
	"kit.col.who": "Who",
	"kit.col.action": "Action",
	"kit.col.target": "Record",
	"kit.col.change": "Change",
};
export const kitStrings = { en: KIT_STRINGS };

const cols = (ctx: PluginContext) => {
	const s = ctx.storage as Record<string, StorageCollection<unknown> | undefined>;
	return { endpoints: s.webhooks as StorageCollection<Endpoint> | undefined, deliveries: s.deliveries as StorageCollection<Delivery> | undefined };
};

const host = (u: string) => {
	try {
		return new URL(u).host;
	} catch {
		return u;
	}
};

/** EmDash's administrator role. Webhooks send a plugin's data elsewhere, so only administrators manage them. */
export const ADMIN_ROLE = 50;

/**
 * The webhooks screen. `canManage` false shows it read-only: no add form, remove or retry buttons
 * (default true, for callers that check the role themselves).
 */
export async function webhooksScreen(ctx: PluginContext, t: T, events: string[], cursor?: string, canManage = true): Promise<View> {
	const { endpoints, deliveries } = cols(ctx);
	const [eps, recent] = await Promise.all([endpoints?.query({ orderBy: { createdAt: "desc" }, limit: 50 }), deliveries?.query({ orderBy: { createdAt: "desc" }, limit: 25, cursor })]);
	const list = eps?.items ?? [];
	const failed = (recent?.items ?? []).filter((d) => d.data.status === "failed");
	const out: Block[] = [
		b.header(t("kit.webhooks.title")),
		b.context(t("kit.webhooks.intro")),
		list.length
			? b.table({
					columns: [
						{ key: "url", label: t("kit.col.url") },
						{ key: "events", label: t("kit.col.events") },
						{ key: "what", label: t("kit.col.what") },
					],
					rows: list.map((x) => ({ url: x.data.url, events: x.data.events.join(", "), what: x.data.description ?? "" })),
					pageActionId: "kit:webhooks_page",
				})
			: b.empty({ title: t("kit.webhooks.empty.title"), description: t("kit.webhooks.empty.text") }),
	];
	if (list.length && canManage) {
		out.push(
			b.actions(
				list.slice(0, 10).map((x) =>
					e.button("kit:webhook_remove", `${t("kit.webhooks.remove")}: ${host(x.data.url)}`, {
						value: x.id,
						style: "danger",
						confirm: { title: t("kit.webhooks.remove"), text: t("kit.webhooks.removeConfirm", { url: x.data.url }), confirm: t("kit.webhooks.remove"), deny: "Cancel", style: "danger" },
					}),
				),
			),
		);
	}
	out.push(
		canManage
			? b.form({
			blockId: "kit_webhook_add",
			fields: [e.textInput("url", t("kit.webhooks.url"), { placeholder: "https://hooks.example.com/emdash" }), e.textInput("events", t("kit.webhooks.events"), { placeholder: events.slice(0, 3).join(", ") }), e.textInput("description", t("kit.webhooks.description"))],
			submit: { label: t("kit.webhooks.add"), actionId: "kit:webhook_add" },
			})
			: b.context(t("kit.webhooks.readOnly")),
		b.context(`${t("kit.col.events")}: ${events.join(", ")}`),
		b.header(t("kit.webhooks.deliveries")),
		b.table({
			columns: [
				{ key: "when", label: t("kit.col.when") },
				{ key: "event", label: t("kit.col.event") },
				{ key: "url", label: t("kit.col.url") },
				{ key: "status", label: t("kit.col.status") },
				{ key: "attempts", label: t("kit.col.attempts") },
			],
			rows: (recent?.items ?? []).map((d) => ({ when: when(d.data.createdAt), event: d.data.event, url: host(d.data.url), status: d.data.lastStatus ? `${d.data.status} (${d.data.lastStatus})` : d.data.status, attempts: String(d.data.attempts) })),
			pageActionId: "kit:deliveries_page",
			emptyText: t("kit.webhooks.noDeliveries"),
			...(recent?.hasMore && recent.cursor ? { nextCursor: recent.cursor } : {}),
		}),
	);
	if (failed.length && canManage) out.push(b.actions([e.button("kit:webhook_retry", t("kit.webhooks.retry"), { value: failed.map((d) => d.id).slice(0, 10) })]));
	return { blocks: out };
}

export async function auditScreen(ctx: PluginContext, t: T, cursor?: string): Promise<View> {
	const res = await recentAudit(ctx, 50, cursor);
	const change = (before: unknown, after: unknown) => [...new Set([...Object.keys((before as object) ?? {}), ...Object.keys((after as object) ?? {})])].slice(0, 4).join(", ");
	return {
		blocks: [
			b.header(t("kit.audit.title")),
			b.context(t("kit.audit.intro")),
			b.table({
				columns: [
					{ key: "when", label: t("kit.col.when") },
					{ key: "who", label: t("kit.col.who") },
					{ key: "action", label: t("kit.col.action") },
					{ key: "target", label: t("kit.col.target") },
					{ key: "change", label: t("kit.col.change") },
				],
				rows: res.items.map((x) => ({ when: when(x.at), who: x.actor, action: x.action, target: x.target, change: change(x.before, x.after) })),
				pageActionId: "kit:audit_page",
				emptyText: t("kit.audit.empty"),
				...(res.hasMore && res.cursor ? { nextCursor: res.cursor } : {}),
			}),
		],
	};
}

/**
 * Handle a "kit:" interaction; null when it isn't one.
 *
 * Adding, removing and retrying webhooks (`kit:webhook_*`) needs `user.role >= minRole` (default 50,
 * administrator): an endpoint receives the plugin's data. Pass the route's `routeCtx.user`; without it those
 * actions are refused and the webhooks screen is read-only. The audit trail and delivery log stay readable.
 */
export async function kitInteraction(ctx: PluginContext, t: T, i: BlockInteraction, events: string[], user?: { role?: number | null } | null, minRole = ADMIN_ROLE): Promise<View | null> {
	const canManage = typeof user?.role === "number" && user.role >= minRole;
	if (i.type === "page_load") {
		if (i.page === "/webhooks") return webhooksScreen(ctx, t, events, undefined, canManage);
		if (i.page === "/audit") return auditScreen(ctx, t);
		return null;
	}
	const action = i.action_id;
	if (!action.startsWith("kit:")) return null;
	if (action === "kit:audit_page") return auditScreen(ctx, t, cursorOf(i));
	if (action === "kit:deliveries_page" || action === "kit:webhooks_page") return webhooksScreen(ctx, t, events, cursorOf(i), canManage);
	if (action.startsWith("kit:webhook_") && !canManage) return { ...(await webhooksScreen(ctx, t, events, undefined, false)), toast: { type: "error", message: t("kit.webhooks.FORBIDDEN") } };
	if (i.type === "form_submit" && action === "kit:webhook_add") {
		const v = (i.values ?? {}) as Record<string, unknown>;
		const asked = String(v.events ?? "")
			.split(",")
			.map((s) => s.trim())
			.filter(Boolean);
		const evs = asked.filter((x) => x === "*" || events.includes(x) || (x.endsWith(".*") && events.some((y) => y.startsWith(x.slice(0, -1)))));
		// Names that match no event mustn't fall through to an empty list, which addEndpoint reads as "*".
		if (asked.length && !evs.length) return { ...(await webhooksScreen(ctx, t, events)), toast: { type: "error", message: t("kit.webhooks.EVENTS_INVALID") } };
		const res = await addEndpoint(ctx, { url: String(v.url ?? "").trim(), events: evs, description: String(v.description ?? "").trim() || null });
		const view = await webhooksScreen(ctx, t, events);
		return { ...view, toast: res.ok ? { type: "success", message: t("kit.webhooks.added") } : { type: "error", message: t(`kit.webhooks.${res.error}`) } };
	}
	if (i.type === "block_action" && action === "kit:webhook_remove" && typeof i.value === "string") {
		await removeEndpoint(ctx, i.value);
		return { ...(await webhooksScreen(ctx, t, events)), toast: { type: "success", message: t("kit.webhooks.removed") } };
	}
	if (i.type === "block_action" && action === "kit:webhook_retry" && Array.isArray(i.value)) {
		for (const d of (i.value as unknown[]).slice(0, 10)) if (typeof d === "string") await retryDelivery(ctx, d);
		return { ...(await webhooksScreen(ctx, t, events)), toast: { type: "success", message: t("kit.webhooks.retried") } };
	}
	return null;
}
