import type { PluginContext } from "emdash/plugin";

import { type Block, type Interaction, type T, type View, Refusal, blocks as b, cursorOf, elements as e, kitInteraction, list, logFailure, signLink, when } from "@cherwell/emdash-kit";
import { CampaignInput, campaignTemplate, compose, digestQueue, draft, draftDigest, setState, start } from "./campaigns";
import { EVENTS, type Settings, stores, subscriberId } from "./model";
import { continueImport, eraseSubscriber, importCsv, manageLink } from "./subscribers";

const API = "/_emdash/api/plugins/newsletter";
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const ADMIN = 50;

async function campaignsView(ctx: PluginContext, t: T, s: Settings, cursor?: string): Promise<View> {
	const { campaigns } = stores(ctx);
	const page = await campaigns.query({ orderBy: { createdAt: "desc" }, limit: 25, cursor });
	const out: Block[] = [b.header(t("camp.title")), b.context(t("camp.intro"))];
	if (!s.senderName || !s.postalAddress) out.push(b.banner({ title: t("camp.senderMissing"), variant: "alert" }));
	if (!ctx.email) out.push(b.banner({ title: t("camp.noTransport"), variant: "alert" }));
	out.push(
		page.items.length
			? b.table({
					columns: [
						{ key: "subject", label: t("col.subject") },
						{ key: "status", label: t("col.status") },
						{ key: "progress", label: t("col.progress") },
						{ key: "when", label: t("col.when") },
					],
					rows: page.items.map(({ data }) => ({
						subject: data.subject,
						status: t(`status.${data.status}`),
						progress: data.status === "draft" ? "" : t("camp.progress", { sent: data.sent, failed: data.failed, skipped: data.skipped }),
						when: when(data.finishedAt ?? data.sendAt ?? data.startedAt ?? data.createdAt),
					})),
					pageActionId: "campaigns_page",
					...(page.hasMore && page.cursor ? { nextCursor: page.cursor } : {}),
				})
			: b.empty({ title: t("camp.empty.title"), description: t("camp.empty.text") }),
	);
	const actionable = page.items.filter((c) => !["sent", "cancelled"].includes(c.data.status));
	if (actionable.length) {
		out.push(
			b.form({
				blockId: "act",
				fields: [
					e.select("id", t("camp.choose"), actionable.map((c) => ({ label: `${c.data.subject} (${t(`status.${c.data.status}`)})`, value: c.id }))),
					e.radio(
						"action",
						t("camp.action"),
						["test", "start", "pause", "resume", "unschedule", "cancel"].map((a) => ({ label: t(`camp.act.${a}`), value: a })),
						{ initialValue: "test" },
					),
					e.textInput("sendAt", t("camp.sendAt", { zone: s.timeZone }), { placeholder: "2027-01-05 09:00" }),
				],
				submit: { label: t("camp.do"), actionId: "act" },
			}),
		);
	}
	out.push(
		b.accordion({
			label: t("camp.compose"),
			defaultOpen: !page.items.length,
			blocks: [
				b.form({
					blockId: "compose",
					fields: [e.textInput("subject", t("camp.subject")), e.textInput("body", t("camp.body"), { multiline: true }), e.textInput("topics", t("camp.topics"), { placeholder: list(s.topics).join(", ") })],
					submit: { label: t("camp.compose"), actionId: "compose" },
				}),
			],
		}),
	);
	return { blocks: out };
}

async function subscribersView(ctx: PluginContext, t: T, s: Settings, admin: boolean, cursor?: string, found?: { email: string; status: string } | null, notFound = false): Promise<View> {
	const { subscribers } = stores(ctx);
	const [confirmed, pending, unsubscribed, paused, page] = await Promise.all([
		subscribers.count({ status: "confirmed" }),
		subscribers.count({ status: "pending" }),
		subscribers.count({ status: "unsubscribed" }),
		subscribers.count({ status: "paused" }),
		subscribers.query({ where: { status: "confirmed" }, orderBy: { createdAt: "desc" }, limit: 50, cursor }),
	]);
	const left = (await ctx.kv.get<unknown[]>("import:left"))?.length ?? 0;
	const exportToken = await signLink(ctx, "export", "subscribers", 600);
	const out: Block[] = [
		b.header(t("subs.title")),
		b.context(t("subs.intro", { days: s.pendingDays })),
		b.stats([
			{ label: t("subs.stats.confirmed"), value: String(confirmed) },
			{ label: t("subs.stats.pending"), value: String(pending) },
			{ label: t("subs.stats.paused"), value: String(paused) },
			{ label: t("subs.stats.unsubscribed"), value: String(unsubscribed) },
		]),
		b.form({ blockId: "find", fields: [e.textInput("email", t("subs.find"))], submit: { label: t("subs.findButton"), actionId: "find" } }),
	];
	if (notFound) out.push(b.banner({ title: t("subs.notFound"), variant: "alert" }));
	if (found) out.push(b.fields([{ label: t("col.email"), value: found.email }, { label: t("col.status"), value: found.status }]));
	out.push(
		b.table({
			columns: [
				{ key: "email", label: t("col.email") },
				{ key: "topics", label: t("col.topics") },
				{ key: "source", label: t("col.source") },
				{ key: "since", label: t("col.since") },
			],
			rows: page.items.map(({ data }) => ({ email: data.email, topics: data.topics.join(", "), source: data.consent?.source ?? "", since: when(data.confirmedAt) })),
			pageActionId: "subs_page",
			emptyText: t("subs.empty"),
			...(page.hasMore && page.cursor ? { nextCursor: page.cursor } : {}),
		}),
		b.actions([e.link(t("subs.export"), { kind: "external", url: `${ctx.site.url.replace(/\/$/, "")}${API}/export?t=${encodeURIComponent(exportToken)}` }), ...(left && admin ? [e.button("import_more", t("subs.queued", { n: left }).replace(/^, /, ""))] : [])]),
	);
	// Importing adds people as confirmed, without double opt-in: administrators only.
	if (admin) out.push(b.accordion({ label: t("subs.import"), blocks: [b.context(t("subs.importHelp")), b.form({ blockId: "import", fields: [e.textInput("csv", "CSV", { multiline: true })], submit: { label: t("subs.import"), actionId: "import" } })] }));
	return { blocks: out };
}

async function digestView(ctx: PluginContext, t: T, s: Settings): Promise<View> {
	const collections = list(s.digestCollections);
	const out: Block[] = [b.header(t("digest.title"))];
	if (!collections.length) return { blocks: [...out, b.context(t("digest.off"))] };
	const items = await digestQueue(ctx);
	out.push(
		b.context(t("digest.intro", { collections: collections.join(", ") })),
		b.table({ columns: [{ key: "title", label: t("col.title") }, { key: "when", label: t("col.when") }], rows: items.map((p) => ({ title: p.title, when: when(p.at) })), pageActionId: "digest_rows", emptyText: t("digest.empty") }),
	);
	if (items.length) out.push(b.form({ blockId: "digest", fields: [e.textInput("subject", t("digest.subject"), { initialValue: `${s.digestSubject}: ${new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long" })}` })], submit: { label: t("digest.draft"), actionId: "digest" } }));
	return { blocks: out };
}

async function privacyView(ctx: PluginContext, t: T, admin: boolean, found?: string | null, notFound = false): Promise<View> {
	const out: Block[] = [b.header(t("privacy.title")), b.context(t("privacy.intro"))];
	// Data requests reveal and delete personal data: administrators only, as the privacy routes are.
	if (!admin) return { blocks: [...out, b.banner({ title: t("privacy.adminOnly"), variant: "alert" })] };
	if (notFound) out.push(b.banner({ title: t("subs.notFound"), variant: "alert" }));
	out.push(b.form({ blockId: "lookup", fields: [e.textInput("email", t("privacy.email"))], submit: { label: t("privacy.find"), actionId: "privacy_find" } }));
	if (found) {
		const tk = await signLink(ctx, "privacy", found, 600);
		out.push(
			b.header(found),
			b.actions([
				e.link(t("privacy.export"), { kind: "external", url: `${ctx.site.url.replace(/\/$/, "")}${API}/privacy/download?t=${encodeURIComponent(tk)}` }),
				e.button("privacy_erase", t("privacy.erase"), { value: found, style: "danger", confirm: { title: t("privacy.erase"), text: t("privacy.eraseConfirm"), confirm: t("privacy.erase"), deny: t("common.cancel"), style: "danger" } }),
			]),
		);
	}
	return { blocks: out };
}

export async function handleAdmin(ctx: PluginContext, t: T, s: Settings, i: Interaction, user: { id: string; email: string; role: number } | undefined): Promise<View> {
	const kit = await kitInteraction(ctx, t, i, EVENTS, user);
	if (kit) return kit;
	const actor = user?.id ?? "api";
	const admin = (user?.role ?? 0) >= ADMIN;
	const toast = (view: View, good: boolean, message: string): View => ({ ...view, toast: { type: good ? "success" : "error", message } });
	let back: () => Promise<View> = () => campaignsView(ctx, t, s);
	try {
		if (i.type === "page_load") {
			switch (i.page) {
				case "widget:subscribers": {
					const [n, sending] = await Promise.all([stores(ctx).subscribers.count({ status: "confirmed" }), stores(ctx).campaigns.count({ status: "sending" })]);
					return { blocks: [b.stats([{ label: t("widget.subscribers"), value: String(n) }, { label: t("widget.sending"), value: String(sending) }])] };
				}
				case "/subscribers":
					return subscribersView(ctx, t, s, admin);
				case "/digest":
					return digestView(ctx, t, s);
				case "/privacy":
					return privacyView(ctx, t, admin);
			}
			return campaignsView(ctx, t, s);
		}
		if (i.type === "block_action") {
			if (i.action_id === "campaigns_page") return campaignsView(ctx, t, s, cursorOf(i));
			if (i.action_id === "subs_page") return subscribersView(ctx, t, s, admin, cursorOf(i));
			if (i.action_id === "import_more") {
				back = () => subscribersView(ctx, t, s, admin);
				if (!admin) throw new Refusal("FORBIDDEN");
				const r = await continueImport(ctx, s, actor);
				return toast(await subscribersView(ctx, t, s, admin), true, r ? t("subs.imported", { added: r.added, skipped: r.skipped, queued: r.queued ? t("subs.queued", { n: r.queued }) : "" }) : t("camp.done.other"));
			}
			if (i.action_id === "privacy_erase" && typeof i.value === "string") {
				back = () => privacyView(ctx, t, admin);
				if (!admin) throw new Refusal("FORBIDDEN");
				await eraseSubscriber(ctx, i.value, actor);
				return toast(await privacyView(ctx, t, admin), true, t("privacy.erased"));
			}
			return campaignsView(ctx, t, s);
		}
		const v = (i.values ?? {}) as Record<string, unknown>;
		switch (i.action_id) {
			case "compose": {
				const p = CampaignInput.safeParse({ subject: str(v.subject), body: str(v.body), topics: list(str(v.topics)) });
				if (!p.success) throw new Refusal("INVALID_INPUT");
				await draft(ctx, p.data, actor);
				return toast(await campaignsView(ctx, t, s), true, t("camp.drafted"));
			}
			case "act": {
				const campaignId = str(v.id);
				const action = str(v.action);
				if (action === "test") {
					const c = await stores(ctx).campaigns.get(campaignId);
					if (!c || !ctx.email || !user?.email) throw new Refusal("NOT_FOUND");
					const manage = await manageLink(ctx, s, { id: await subscriberId(user.email) });
					await ctx.email.send({ to: user.email, ...compose(await campaignTemplate(ctx), s, c, manage, "[Test] ") });
					return toast(await campaignsView(ctx, t, s), true, t("camp.done.test", { email: user.email }));
				}
				// Sending to the whole list is for administrators.
				if (action === "start" && !admin) throw new Refusal("FORBIDDEN");
				if (action === "start") {
					const sendAt = str(v.sendAt) || null;
					await start(ctx, s, campaignId, sendAt, actor);
					return toast(await campaignsView(ctx, t, s), true, sendAt ? t("camp.done.schedule") : t("camp.done.start"));
				}
				const to = ({ pause: "paused", resume: "sending", cancel: "cancelled", unschedule: "draft" } as const)[action as "pause"];
				if (!to) throw new Refusal("INVALID_INPUT");
				await setState(ctx, campaignId, to, actor);
				return toast(await campaignsView(ctx, t, s), true, t("camp.done.other"));
			}
			case "find": {
				back = () => subscribersView(ctx, t, s, admin);
				const sub = await stores(ctx).subscribers.get(await subscriberId(str(v.email)));
				return sub ? subscribersView(ctx, t, s, admin, undefined, { email: sub.email, status: sub.status }) : subscribersView(ctx, t, s, admin, undefined, null, true);
			}
			case "import": {
				back = () => subscribersView(ctx, t, s, admin);
				if (!admin) throw new Refusal("FORBIDDEN");
				const r = await importCsv(ctx, s, str(v.csv), actor);
				return toast(await subscribersView(ctx, t, s, admin), true, t("subs.imported", { added: r.added, skipped: r.skipped, queued: r.queued ? t("subs.queued", { n: r.queued }) : "" }));
			}
			case "digest": {
				back = () => digestView(ctx, t, s);
				const n = (await digestQueue(ctx)).length;
				await draftDigest(ctx, actor, str(v.subject) || s.digestSubject);
				return toast(await campaignsView(ctx, t, s), true, t("digest.drafted", { n }));
			}
			case "privacy_find": {
				back = () => privacyView(ctx, t, admin);
				if (!admin) throw new Refusal("FORBIDDEN");
				const email = str(v.email).toLowerCase();
				const sub = await stores(ctx).subscribers.get(await subscriberId(email));
				return sub ? privacyView(ctx, t, admin, email) : privacyView(ctx, t, admin, null, true);
			}
		}
		return campaignsView(ctx, t, s);
	} catch (err) {
		const code = err instanceof Refusal ? err.code : "INTERNAL";
		if (!(err instanceof Refusal)) logFailure(ctx.log, "admin", err);
		return toast(await back().catch(() => campaignsView(ctx, t, s)), false, t(`error.${code}`));
	}
}
