import { type Block, type BlockInteraction, blocks as b, elements as e } from "@emdash-cms/blocks/server";
import type { PluginContext } from "emdash/plugin";

import type { View } from "./blocks";
import {
	DEFAULT_LAYOUT,
	type EmailCatalogue,
	type EmailDef,
	defaultHtml,
	examples,
	lintTemplate,
	loadLayout,
	loadOverride,
	renderEmail,
	saveLayout,
	saveOverride,
} from "./email";
import type { T } from "./i18n";
import { when } from "./i18n";

/**
 * The Emails screen every plugin that sends email mounts at /emails: the
 * plugin's emails, each editable (subject, text, HTML), a test send to the
 * signed-in person, and the layout around them. Pass interactions whose
 * action ids start with "kit:email" to `emailInteraction`. Templates reach
 * members and the public, so only administrators change them; everyone who
 * can open the plugin can read them.
 */

const EMAIL_STRINGS = {
	"kit.emails.title": "Emails",
	"kit.emails.intro": "What this plugin sends, and the words and HTML it uses. Each email starts as the plugin's default, laid out like EmDash's own emails; change any of it here.",
	"kit.emails.layout": "Layout",
	"kit.emails.layoutIntro": "The HTML around every email this plugin sends. It must include {{{content}}} where each email's body goes; it may use {{subject}}, {{siteName}}, {{siteUrl}} and {{year}}.",
	"kit.emails.editLayout": "Edit layout",
	"kit.emails.col.email": "Email",
	"kit.emails.col.when": "When it's sent",
	"kit.emails.col.state": "Template",
	"kit.emails.default": "Default",
	"kit.emails.custom": "Customised {when}",
	"kit.emails.edit": "Edit",
	"kit.emails.back": "All emails",
	"kit.emails.vars": "Variables",
	"kit.emails.varsIntro": "Write {{name}} for a value, {{#name}}…{{/name}} for text shown only when it has one, and {{^name}}…{{/name}} for when it hasn't. Every email can also use {{siteName}}, {{siteUrl}} and {{year}}.",
	"kit.emails.subject": "Subject",
	"kit.emails.text": "Plain text (for mail apps that don't show HTML)",
	"kit.emails.html": "HTML body (inside the layout; the first line can use {{subject}})",
	"kit.emails.save": "Save",
	"kit.emails.test": "Send me a test",
	"kit.emails.reset": "Back to the default",
	"kit.emails.resetConfirm": "The default subject, text and HTML come back, and your changes to this email are lost.",
	"kit.emails.preview": "Preview (with example values)",
	"kit.emails.saved": "Saved",
	"kit.emails.resetDone": "Back to the default",
	"kit.emails.tested": "Sent a test to {email}",
	"kit.emails.noTransport": "No email transport is installed, so nothing can be sent.",
	"kit.emails.noEmail": "Your account has no email address to send a test to.",
	"kit.emails.FORBIDDEN": "Only administrators can change emails.",
	"kit.emails.readOnly": "Only administrators can change emails.",
	"kit.emails.problems": "Not saved: {problems}",
	"kit.emails.unknown": "That email isn't one this plugin sends.",
};
export const emailStrings = { en: EMAIL_STRINGS };

export const EMAIL_ADMIN_ROLE = 50;
type User = { role?: number | null; email?: string | null; id?: string | null } | null | undefined;
const canEdit = (user: User, minRole: number) => typeof user?.role === "number" && user.role >= minRole;
const SAMPLE_SITE = (ctx: PluginContext) => ({ name: ctx.site.name, url: ctx.site.url });

export async function emailsScreen(ctx: PluginContext, t: T, catalogue: EmailCatalogue, user?: User, minRole = EMAIL_ADMIN_ROLE): Promise<View> {
	const overrides = await Promise.all(catalogue.map((d) => loadOverride(ctx, d.key)));
	const out: Block[] = [
		b.header(t("kit.emails.title")),
		b.context(t("kit.emails.intro")),
		b.table({
			columns: [
				{ key: "email", label: t("kit.emails.col.email") },
				{ key: "when", label: t("kit.emails.col.when") },
				{ key: "state", label: t("kit.emails.col.state") },
			],
			rows: catalogue.map((d, i) => ({ email: d.label, when: d.description, state: overrides[i] ? t("kit.emails.custom", { when: when(overrides[i]!.updatedAt) }) : t("kit.emails.default") })),
			// Every email fits on one page; the action only reloads the list.
			pageActionId: "kit:email_list",
		}),
		b.actions(catalogue.slice(0, 20).map((d) => e.button("kit:email_open", `${t("kit.emails.edit")}: ${d.label}`, { value: d.key }))),
		b.header(t("kit.emails.layout")),
		b.context(t("kit.emails.layoutIntro")),
		b.actions([e.button("kit:email_layout_open", t("kit.emails.editLayout"))]),
	];
	if (!canEdit(user, minRole)) out.push(b.context(t("kit.emails.readOnly")));
	return { blocks: out };
}

export async function emailEditScreen(ctx: PluginContext, t: T, def: EmailDef, user?: User, minRole = EMAIL_ADMIN_ROLE): Promise<View> {
	const [o, layout] = await Promise.all([loadOverride(ctx, def.key), loadLayout(ctx)]);
	const current = { subject: o?.subject ?? def.subject, text: o?.text ?? def.text, html: o?.html ?? def.html ?? defaultHtml(def) };
	const preview = renderEmail(def, examples(def), { override: current, layout, site: SAMPLE_SITE(ctx) });
	const out: Block[] = [
		b.header(def.label),
		b.context(def.description),
		b.fields(Object.entries(def.vars).map(([name, v]) => ({ label: v.html ? `{{{${name}}}}` : `{{${name}}}`, value: v.description }))),
		b.context(t("kit.emails.varsIntro")),
	];
	if (canEdit(user, minRole))
		out.push(
			b.form({
				blockId: "kit_email_edit",
				fields: [
					e.textInput("subject", t("kit.emails.subject"), { initialValue: current.subject }),
					e.textInput("text", t("kit.emails.text"), { initialValue: current.text, multiline: true }),
					e.textInput("html", t("kit.emails.html"), { initialValue: current.html, multiline: true }),
				],
				submit: { label: t("kit.emails.save"), actionId: `kit:email_save:${def.key}` },
			}),
			b.actions([
				e.button("kit:email_test", t("kit.emails.test"), { value: def.key }),
				e.button("kit:email_reset", t("kit.emails.reset"), {
					value: def.key,
					style: "danger",
					confirm: { title: t("kit.emails.reset"), text: t("kit.emails.resetConfirm"), confirm: t("kit.emails.reset"), deny: "Cancel", style: "danger" },
				}),
				e.button("kit:email_list", t("kit.emails.back")),
			]),
		);
	else out.push(b.context(t("kit.emails.readOnly")), b.actions([e.button("kit:email_list", t("kit.emails.back"))]));
	out.push(b.header(t("kit.emails.preview")), b.code({ code: `${preview.subject}\n\n${preview.text}` }), b.code({ code: preview.html }));
	return { blocks: out };
}

export async function emailLayoutScreen(ctx: PluginContext, t: T, user?: User, minRole = EMAIL_ADMIN_ROLE): Promise<View> {
	const layout = (await loadLayout(ctx)) ?? DEFAULT_LAYOUT;
	const out: Block[] = [b.header(t("kit.emails.layout")), b.context(t("kit.emails.layoutIntro"))];
	if (canEdit(user, minRole))
		out.push(
			b.form({
				blockId: "kit_email_layout",
				fields: [e.textInput("layout", t("kit.emails.layout"), { initialValue: layout, multiline: true })],
				submit: { label: t("kit.emails.save"), actionId: "kit:email_layout_save" },
			}),
			b.actions([
				e.button("kit:email_layout_reset", t("kit.emails.reset"), {
					style: "danger",
					confirm: { title: t("kit.emails.reset"), text: t("kit.emails.resetConfirm"), confirm: t("kit.emails.reset"), deny: "Cancel", style: "danger" },
				}),
				e.button("kit:email_list", t("kit.emails.back")),
			]),
		);
	else out.push(b.code({ code: layout }), b.context(t("kit.emails.readOnly")), b.actions([e.button("kit:email_list", t("kit.emails.back"))]));
	return { blocks: out };
}

const toast = (view: View, ok: boolean, message: string): View => ({ ...view, toast: { type: ok ? "success" : "error", message } });

/**
 * Handle a "kit:email" interaction or the /emails page; null when it isn't one.
 * Saving, resetting and test sends need `user.role >= minRole` (administrator by default).
 */
export async function emailInteraction(ctx: PluginContext, t: T, i: BlockInteraction, catalogue: EmailCatalogue, user?: User, minRole = EMAIL_ADMIN_ROLE): Promise<View | null> {
	if (i.type === "page_load") return i.page === "/emails" ? emailsScreen(ctx, t, catalogue, user, minRole) : null;
	const action = i.action_id;
	if (!action.startsWith("kit:email")) return null;
	const list = () => emailsScreen(ctx, t, catalogue, user, minRole);
	const find = (key: unknown) => catalogue.find((d) => d.key === key);
	if (action === "kit:email_list") return list();
	if (action === "kit:email_layout_open") return emailLayoutScreen(ctx, t, user, minRole);
	if (action === "kit:email_open") {
		const def = find(i.type === "block_action" ? i.value : undefined);
		return def ? emailEditScreen(ctx, t, def, user, minRole) : toast(await list(), false, t("kit.emails.unknown"));
	}
	if (!canEdit(user, minRole)) return toast(await list(), false, t("kit.emails.FORBIDDEN"));

	const values = (i.type === "form_submit" ? (i.values ?? {}) : {}) as Record<string, unknown>;
	if (action === "kit:email_layout_save") {
		const layout = String(values.layout ?? "");
		// The layout is checked against no email's variables: only the shared ones and {{{content}}}.
		const problems = layout.trim() && layout.trim() !== DEFAULT_LAYOUT.trim() ? lintTemplate({ key: "", label: "", description: "", vars: {}, subject: "", text: "" }, layout, "layout") : [];
		if (problems.length) return toast(await emailLayoutScreen(ctx, t, user, minRole), false, t("kit.emails.problems", { problems: problems.join("; ") }));
		await saveLayout(ctx, layout.trim() === DEFAULT_LAYOUT.trim() ? "" : layout);
		return toast(await emailLayoutScreen(ctx, t, user, minRole), true, t("kit.emails.saved"));
	}
	if (action === "kit:email_layout_reset") {
		await saveLayout(ctx, "");
		return toast(await emailLayoutScreen(ctx, t, user, minRole), true, t("kit.emails.resetDone"));
	}
	if (action.startsWith("kit:email_save:")) {
		const def = find(action.slice("kit:email_save:".length));
		if (!def) return toast(await list(), false, t("kit.emails.unknown"));
		const parts = { subject: String(values.subject ?? ""), text: String(values.text ?? ""), html: String(values.html ?? "") };
		const problems = (["subject", "text", "html"] as const).flatMap((p) => lintTemplate(def, parts[p], p));
		if (problems.length) return toast(await emailEditScreen(ctx, t, def, user, minRole), false, t("kit.emails.problems", { problems: [...new Set(problems)].join("; ") }));
		// Only what differs from the default is stored, so later changes to the plugin's defaults still reach the rest.
		const defaults = { subject: def.subject, text: def.text, html: def.html ?? defaultHtml(def) };
		const changed = Object.fromEntries((["subject", "text", "html"] as const).filter((p) => parts[p].trim() !== defaults[p].trim()).map((p) => [p, parts[p]]));
		await saveOverride(ctx, def.key, changed, user?.id ?? null);
		return toast(await emailEditScreen(ctx, t, def, user, minRole), true, t("kit.emails.saved"));
	}
	const def = find(i.type === "block_action" ? i.value : undefined);
	if (!def) return toast(await list(), false, t("kit.emails.unknown"));
	if (action === "kit:email_reset") {
		await saveOverride(ctx, def.key, {}, user?.id ?? null);
		return toast(await emailEditScreen(ctx, t, def, user, minRole), true, t("kit.emails.resetDone"));
	}
	if (action === "kit:email_test") {
		const view = await emailEditScreen(ctx, t, def, user, minRole);
		if (!ctx.email) return toast(view, false, t("kit.emails.noTransport"));
		if (!user?.email) return toast(view, false, t("kit.emails.noEmail"));
		const [o, layout] = await Promise.all([loadOverride(ctx, def.key), loadLayout(ctx)]);
		const mail = renderEmail(def, examples(def), { override: o, layout, site: SAMPLE_SITE(ctx) });
		await ctx.email.send({ to: user.email, ...mail, subject: `[Test] ${mail.subject}` });
		return toast(view, true, t("kit.emails.tested", { email: user.email }));
	}
	return null;
}
