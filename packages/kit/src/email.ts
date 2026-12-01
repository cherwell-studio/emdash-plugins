import type { PluginContext } from "emdash/plugin";

/**
 * Plugin emails as templates a site can rewrite. Each plugin declares a
 * catalogue of its emails (subject, text, body HTML and the variables each
 * may use); staff override any of them, and the layout around them, on the
 * plugin's Emails screen. Out of the box every email looks like EmDash's own
 * sign-in and invite emails: the subject as a heading, the body, a button,
 * a grey footnote.
 *
 * Template syntax, the same in subject, text and HTML:
 *   {{name}}             a variable (HTML-escaped in HTML)
 *   {{{name}}}           a variable as HTML, only for variables the email marks `html`
 *   {{#name}}…{{/name}}  shown only when the variable isn't empty
 *   {{^name}}…{{/name}}  shown only when it is
 * Every email can also use {{siteName}}, {{siteUrl}} and {{year}}; the layout
 * gets {{{content}}} (the rendered body) and {{subject}}.
 */

export interface EmailVar {
	/** What it holds, for the Emails screen. */
	description: string;
	/** Example value for previews and test sends. */
	example: string;
	/** Already-safe HTML the plugin builds (a list, a table): may be used as {{{name}}}. */
	html?: boolean;
}

export interface EmailDef {
	key: string;
	/** Name on the Emails screen: "Sign-in link". */
	label: string;
	/** When it's sent and to whom. */
	description: string;
	vars: Record<string, EmailVar>;
	subject: string;
	text: string;
	/** Body HTML (no layout). Without it, the text becomes paragraphs, with `button` as EmDash's button. */
	html?: string;
	/** A call to action for the default HTML: the label and the variable that holds its URL. */
	button?: { label: string; url: string };
	/** A small grey line under the default HTML's button. */
	footnote?: string;
}

export type EmailCatalogue = EmailDef[];

export interface EmailOverride {
	subject?: string;
	text?: string;
	html?: string;
	updatedAt?: string;
	by?: string | null;
}

export interface RenderedEmail {
	subject: string;
	text: string;
	html: string;
}

/** Marks the body inside the layout, so a site-wide layout can find and re-wrap it. */
export const CONTENT_START = "<!--email:content-->";
export const CONTENT_END = "<!--/email:content-->";

/** EmDash's own email layout (@emdash-cms/auth's sign-in and invite emails), as a template. */
export const DEFAULT_LAYOUT = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>{{subject}}</title>
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; line-height: 1.5; color: #333; max-width: 600px; margin: 0 auto; padding: 20px;">
  {{{content}}}
</body>
</html>`;

const BUTTON_STYLE = "background-color: #0066cc; color: white; padding: 12px 24px; text-decoration: none; border-radius: 6px; display: inline-block;";

export function escapeHtml(s: string): string {
	return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

type Vars = Record<string, string | number | null | undefined>;
const str = (v: Vars[string]) => (v === null || v === undefined ? "" : String(v));

/**
 * Fill a template. `mode` says how a {{name}} is written: escaped for HTML,
 * as is for text, on one line for a subject. {{{name}}} is raw only in HTML
 * and only for names in `rawOk`; anywhere else it is treated like {{name}}.
 */
export function fill(template: string, vars: Vars, mode: "html" | "text" | "subject", rawOk: ReadonlySet<string> = new Set()): string {
	// Sections first, innermost out, so a section's body can hold variables and other sections.
	let out = template;
	const section = /\{\{([#^])\s*([\w.]+)\s*\}\}([\s\S]*?)\{\{\/\s*\2\s*\}\}/;
	for (let guard = 0; guard < 200 && section.test(out); guard++) {
		out = out.replace(section, (_m, kind: string, name: string, body: string) => {
			const present = str(vars[name]).trim() !== "";
			return (kind === "#") === present ? body : "";
		});
	}
	const write = (name: string, raw: boolean) => {
		const v = str(vars[name]);
		if (mode === "html") return raw && rawOk.has(name) ? v : escapeHtml(v);
		return mode === "subject" ? v.replace(/\s+/g, " ").trim() : v;
	};
	out = out.replace(/\{\{\{\s*([\w.]+)\s*\}\}\}/g, (_m, name: string) => write(name, true));
	out = out.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_m, name: string) => write(name, false));
	return mode === "subject" ? out.replace(/\s+/g, " ").trim() : out;
}

/**
 * The default body HTML for an email with no `html`: EmDash's heading, the text as paragraphs, the button where
 * the text has its link on a line of its own (after the text when it hasn't), and the footnote.
 */
export function defaultHtml(def: EmailDef): string {
	const button = def.button ? `<p style="margin: 30px 0;">\n    <a href="{{${def.button.url}}}" style="${BUTTON_STYLE}">${def.button.label}</a>\n  </p>` : "";
	let placed = false;
	const blocks = def.text
		.trim()
		.split(/\n{2,}/)
		.map((p) => {
			if (button && !placed && p.trim() === `{{${def.button!.url}}}`) {
				placed = true;
				return button;
			}
			return `<p>${p.trim().replace(/\n/g, "<br>")}</p>`;
		});
	if (button && !placed) blocks.push(button);
	if (def.footnote) blocks.push(`<p style="color: #666; font-size: 14px;">${def.footnote}</p>`);
	return `<h1 style="font-size: 24px; margin-bottom: 20px;">{{subject}}</h1>\n  ${blocks.join("\n  ")}`;
}

export interface SiteInfo {
	name: string;
	url: string;
}

/** Render one email: the override's parts where it has them, the catalogue's otherwise, in the layout. */
export function renderEmail(def: EmailDef, vars: Vars, opts: { override?: EmailOverride | null; layout?: string | null; site?: SiteInfo; now?: Date } = {}): RenderedEmail {
	const o = opts.override ?? {};
	const all: Vars = { siteName: opts.site?.name ?? "", siteUrl: opts.site?.url ?? "", year: (opts.now ?? new Date()).getUTCFullYear(), ...vars };
	const rawOk = new Set(Object.entries(def.vars).filter(([, v]) => v.html).map(([k]) => k));
	const subject = fill(o.subject || def.subject, all, "subject");
	const text = fill(o.text || def.text, all, "text");
	// With no HTML of its own, the body follows the text, the override's when the site changed only that.
	const body = fill(o.html || def.html || defaultHtml({ ...def, text: o.text || def.text }), { ...all, subject }, "html", rawOk);
	const html = fill(opts.layout || DEFAULT_LAYOUT, { ...all, subject, content: `${CONTENT_START}\n${body}\n${CONTENT_END}` }, "html", new Set(["content"]));
	return { subject, text, html };
}

/** Example values for every variable, for previews and test sends. */
export const examples = (def: EmailDef): Vars => Object.fromEntries(Object.entries(def.vars).map(([k, v]) => [k, v.example]));

// ── Stored overrides (plugin KV) ───────────────────────────────────────────

const tplKey = (key: string) => `email:tpl:${key}`;
const LAYOUT_KEY = "email:layout";

export async function loadOverride(ctx: PluginContext, key: string): Promise<EmailOverride | null> {
	return (await ctx.kv.get<EmailOverride>(tplKey(key))) ?? null;
}

export async function saveOverride(ctx: PluginContext, key: string, o: EmailOverride, by: string | null): Promise<void> {
	const clean: EmailOverride = { updatedAt: new Date().toISOString(), by };
	for (const part of ["subject", "text", "html"] as const) if (o[part]?.trim()) clean[part] = o[part];
	if (!clean.subject && !clean.text && !clean.html) await ctx.kv.delete(tplKey(key));
	else await ctx.kv.set(tplKey(key), clean);
}

export async function loadLayout(ctx: PluginContext): Promise<string | null> {
	return (await ctx.kv.get<string>(LAYOUT_KEY)) ?? null;
}

export async function saveLayout(ctx: PluginContext, layout: string): Promise<void> {
	if (layout.trim()) await ctx.kv.set(LAYOUT_KEY, layout);
	else await ctx.kv.delete(LAYOUT_KEY);
}

/** Check a template before saving: unknown variables, {{{raw}}} on a variable that isn't HTML, unclosed sections. */
export function lintTemplate(def: EmailDef, template: string, part: "subject" | "text" | "html" | "layout"): string[] {
	const known = new Set([...Object.keys(def.vars), "siteName", "siteUrl", "year", ...(part === "html" || part === "layout" ? ["subject"] : []), ...(part === "layout" ? ["content"] : [])]);
	const problems: string[] = [];
	for (const m of template.matchAll(/\{\{\{?\s*([#^/]?)\s*([\w.]+)\s*\}?\}\}/g)) if (!known.has(m[2]!)) problems.push(`Unknown variable {{${m[2]}}}`);
	if (part === "html" || part === "layout")
		for (const m of template.matchAll(/\{\{\{\s*([\w.]+)\s*\}\}\}/g)) if (m[1] !== "content" && !def.vars[m[1]!]?.html) problems.push(`{{{${m[1]}}}} isn't HTML: use {{${m[1]}}}`);
	const opens = [...template.matchAll(/\{\{[#^]\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]);
	const closes = [...template.matchAll(/\{\{\/\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]);
	for (const name of new Set(opens)) if (opens.filter((n) => n === name).length !== closes.filter((n) => n === name).length) problems.push(`{{#${name}}} isn't closed with {{/${name}}}`);
	if (part === "layout" && !/\{\{\{\s*content\s*\}\}\}/.test(template)) problems.push("The layout needs {{{content}}} where each email's body goes");
	return [...new Set(problems)];
}

// ── Sending ────────────────────────────────────────────────────────────────

/**
 * Load one email's template once (two KV reads) and render it as often as
 * needed: for batches, where a read per recipient would spend the call budget.
 * `legacy` is an older settings-based override the plugin still honours; the
 * Emails screen's override wins over it part by part. Null when the email
 * isn't in the catalogue.
 */
export async function prepareEmail(ctx: PluginContext, catalogue: EmailCatalogue, key: string, legacy?: EmailOverride | null): Promise<((vars: Vars) => RenderedEmail) | null> {
	const def = catalogue.find((d) => d.key === key);
	if (!def) return null;
	const [stored, layout] = await Promise.all([loadOverride(ctx, key), loadLayout(ctx)]);
	const override: EmailOverride = { ...legacy, ...stored };
	const site = { name: ctx.site.name, url: ctx.site.url };
	return (vars) => renderEmail(def, vars, { override, layout, site });
}

/**
 * Send one of the plugin's emails, with the site's overrides. Two KV reads
 * and one send. Returns false when no email transport is installed or the
 * email isn't in the catalogue, so callers can say so.
 */
export async function sendEmail(
	ctx: PluginContext,
	catalogue: EmailCatalogue,
	key: string,
	to: string,
	vars: Vars,
	extra: { replyTo?: string; cc?: string[]; legacy?: EmailOverride | null } = {},
): Promise<boolean> {
	if (!ctx.email || !to) return false;
	const render = await prepareEmail(ctx, catalogue, key, extra.legacy);
	if (!render) return false;
	await ctx.email.send({ to, ...render(vars), ...(extra.replyTo ? { replyTo: extra.replyTo } : {}), ...(extra.cc?.length ? { cc: extra.cc } : {}) });
	return true;
}
