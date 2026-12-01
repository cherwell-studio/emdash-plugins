/**
 * The weekly summary and its alerts. On the chosen day the daily cron marks the summary due; the next
 * minute cron with room in its budget builds it from the daily totals, emails it (when the host has an
 * email transport) and sends each kind of alert as a webhook event. Off unless `weeklySummary` is on.
 */
import type { PluginContext } from "emdash/plugin";

import { type T, budgetOf, emit, escapeHtml, logFailure, money, prepareEmail, translator, when } from "@cherwell/emdash-kit";
import { allProgrammes, report } from "./core";
import { EMAILS } from "./emails";
import { ALERT_EVENTS, type Link, type Programme, type Settings, WEEKDAYS, day, isActive, stores } from "./model";
import { type Converted, type Row, metrics, periodOf, shift, totalsFor, totalsRows } from "./report";
import { strings } from "./strings";

/** A drop is only worth an alert from a week with at least this many clicks. */
export const DROP_FLOOR = 20;
/** Days ahead an ending programme is flagged. */
export const ENDING_DAYS = 14;
/** Most recipients per summary: one email each. */
export const MAX_RECIPIENTS = 5;

export interface Alerts {
	linkFailing: Array<{ slug: string; destination: string; status: number | null; checkedAt: string }>;
	programmeEnding: Array<{ id: string; name: string; ends: string }>;
	noConversions: Array<{ id: string; name: string; clicks: number; days: number }>;
	clicksDropped: { clicks: number; previous: number; change: number } | null;
}

export const alertCount = (a: Alerts) => a.linkFailing.length + a.programmeEnding.length + a.noConversions.length + (a.clicksDropped ? 1 : 0);

/** The `summaryTo` setting: addresses separated by commas, semicolons or lines; at most five. */
export function recipientsOf(text: string): string[] {
	const out: string[] = [];
	for (const a of String(text ?? "").split(/[\s,;]+/)) {
		const v = a.trim();
		if (/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(v) && v.length <= 254 && !out.includes(v) && out.length < MAX_RECIPIENTS) out.push(v);
	}
	return out;
}

/** Pure: alerts from the totals, programmes and managed links. */
export function alertsFrom(today: string, rows: { dayRows: Row[]; convRows: Row[] }, progs: Array<{ id: string; data: Programme }>, links: Link[], s: Pick<Settings, "quietDays" | "dropPercent">): Alerts {
	const networkOf = new Map(progs.map((p) => [p.id, p.data.network]));
	const linkFailing = links
		.filter((l) => !l.retiredAt && l.health && (l.health.status === null || l.health.status >= 400))
		.map((l) => ({ slug: l.slug, destination: l.destination, status: l.health!.status, checkedAt: l.health!.at }))
		.slice(0, 50);
	const soon = shift(today, ENDING_DAYS);
	const programmeEnding = progs.filter((p) => isActive(p.data, today) && p.data.ends && p.data.ends <= soon).map((p) => ({ id: p.id, name: p.data.name, ends: p.data.ends! }));
	const quiet = totalsFor(periodOf({ days: s.quietDays }, today), rows.dayRows, rows.convRows, networkOf);
	const started = shift(today, -s.quietDays);
	const noConversions = progs
		.filter((p) => isActive(p.data, today) && p.data.createdAt.slice(0, 10) <= started)
		.map((p) => ({ p, m: metrics(quiet.by.programme.get(p.id)) }))
		.filter(({ m }) => m.clicks > 0 && m.conversions === 0)
		.map(({ p, m }) => ({ id: p.id, name: p.data.name, clicks: m.clicks, days: s.quietDays }));
	// The last full week against the one before.
	const week = totalsFor({ from: shift(today, -7), to: shift(today, -1), days: 7 }, rows.dayRows, [], networkOf).total.clicks;
	const before = totalsFor({ from: shift(today, -14), to: shift(today, -8), days: 7 }, rows.dayRows, [], networkOf).total.clicks;
	const fall = before ? Math.round(((before - week) / before) * 1000) / 10 : 0;
	const clicksDropped = before >= DROP_FLOOR && fall >= s.dropPercent ? { clicks: week, previous: before, change: -fall } : null;
	return { linkFailing, programmeEnding, noConversions, clicksDropped };
}

/** The summary of the last full week (UTC), with alerts. About six host calls. */
export async function weeklySummary(ctx: PluginContext, s: Settings, today = day()) {
	const [progs, rows, links] = await Promise.all([allProgrammes(ctx), totalsRows(ctx), stores(ctx).links.query({ where: { retiredAt: null }, orderBy: { createdAt: "desc" }, limit: 100 })]);
	const r = await report(ctx, s, { from: shift(today, -7), to: shift(today, -1), top: 5 }, progs, rows);
	const commission = (e: Record<string, { commission: number }>) => Object.fromEntries(Object.entries(e).map(([c, v]) => [c, v.commission]));
	return {
		from: r.from,
		to: r.to,
		previous: { from: r.previous.from, to: r.previous.to, clicks: r.previous.clicks, conversions: r.previous.conversions, commission: commission(r.previous.earnings) },
		clicks: r.totals.clicks,
		conversions: r.totals.conversions,
		commission: commission(r.totals.earnings),
		change: r.change,
		converted: r.converted,
		topPages: r.breakdowns.page.filter((x) => x.label).map((x) => ({ page: x.key, clicks: x.clicks, conversions: x.conversions, commission: commission(x.earnings) })),
		topProgrammes: r.breakdowns.programme.filter((x) => x.label).map((x) => ({ id: x.key, name: x.label!, clicks: x.clicks, conversions: x.conversions, commission: commission(x.earnings) })),
		alerts: alertsFrom(today, rows, progs, links.items.map((l) => l.data), s),
	};
}

export type Summary = Awaited<ReturnType<typeof weeklySummary>>;

const amounts = (m: Record<string, number>) =>
	Object.entries(m)
		.filter(([, n]) => n)
		.map(([c, n]) => money(n, c))
		.join(" + ") || "0";
const pct = (n: number | null | undefined) => (n === null || n === undefined ? "" : ` (${n > 0 ? "+" : ""}${n}%)`);

export function convertedLine(t: T, c: Converted | null) {
	if (!c) return "";
	const rates = Object.entries(c.rates)
		.filter(([k]) => k !== c.currency)
		.map(([k, v]) => `${k} ${v}`)
		.join(", ");
	return t("convert.line", { amount: money(c.commission, c.currency), rates: rates || "—", date: c.ratesDate ? when(c.ratesDate) : t("convert.noDate") }) + (c.missing.length ? ` ${t("convert.missing", { codes: c.missing.join(", ") })}` : "");
}

/** The summary as plain text, for the email. */
export function summaryText(t: T, site: string, x: Summary, prefix: string): string {
	const out = [t("mail.heading", { site, from: when(x.from), to: when(x.to) }), ""];
	out.push(`${t("report.clicks")}: ${x.clicks}${pct(x.change.clicks)}`, `${t("report.conversions")}: ${x.conversions}${pct(x.change.conversions)}`, `${t("report.commission")}: ${amounts(x.commission)}`);
	const conv = convertedLine(t, x.converted);
	if (conv) out.push(conv);
	if (x.topPages.length) out.push("", t("mail.topPages"), ...x.topPages.map((p) => `  ${p.page}: ${t("mail.row", { clicks: p.clicks, commission: amounts(p.commission) })}`));
	if (x.topProgrammes.length) out.push("", t("mail.topProgrammes"), ...x.topProgrammes.map((p) => `  ${p.name}: ${t("mail.row", { clicks: p.clicks, commission: amounts(p.commission) })}`));
	const lines = alertLines(t, x.alerts, prefix);
	out.push("", t("mail.alerts"), ...(lines.length ? lines.map((l) => `- ${l}`) : [`  ${t("mail.noAlerts")}`]));
	return out.join("\n");
}

/** The summary as HTML, for the email's {{{summaryHtml}}}: the same lines as the text, escaped. */
export function summaryHtml(t: T, site: string, x: Summary, prefix: string): string {
	const p = (s: string) => `<p>${escapeHtml(s)}</p>`;
	const h = (s: string) => `<h2 style="font-size: 18px; margin: 24px 0 8px;">${escapeHtml(s)}</h2>`;
	const ul = (items: string[]) => `<ul>${items.map((i) => `<li>${escapeHtml(i)}</li>`).join("")}</ul>`;
	const out = [p(t("mail.heading", { site, from: when(x.from), to: when(x.to) }))];
	out.push(ul([`${t("report.clicks")}: ${x.clicks}${pct(x.change.clicks)}`, `${t("report.conversions")}: ${x.conversions}${pct(x.change.conversions)}`, `${t("report.commission")}: ${amounts(x.commission)}`]));
	const conv = convertedLine(t, x.converted);
	if (conv) out.push(p(conv));
	if (x.topPages.length) out.push(h(t("mail.topPages")), ul(x.topPages.map((r) => `${r.page}: ${t("mail.row", { clicks: r.clicks, commission: amounts(r.commission) })}`)));
	if (x.topProgrammes.length) out.push(h(t("mail.topProgrammes")), ul(x.topProgrammes.map((r) => `${r.name}: ${t("mail.row", { clicks: r.clicks, commission: amounts(r.commission) })}`)));
	const lines = alertLines(t, x.alerts, prefix);
	out.push(h(t("mail.alerts")), lines.length ? ul(lines) : p(t("mail.noAlerts")));
	return out.join("\n");
}

/** One line per alert, for the email and the Performance screen. */
export function alertLines(t: T, a: Alerts, prefix: string): string[] {
	return [
		...a.linkFailing.map((l) => t("alert.linkFailing", { path: `${prefix}${l.slug}`, status: l.status ?? t("alert.noAnswer"), when: when(l.checkedAt) })),
		...a.programmeEnding.map((p) => t("alert.programmeEnding", { name: p.name, ends: when(p.ends) })),
		...a.noConversions.map((p) => t("alert.noConversions", { name: p.name, clicks: p.clicks, days: p.days })),
		...(a.clicksDropped ? [t("alert.clicksDropped", { change: -a.clicksDropped.change, previous: a.clicksDropped.previous, clicks: a.clicksDropped.clicks })] : []),
	];
}

/** Daily cron: mark the summary due on the chosen weekday. One call, and only when it's on. */
export async function scheduleSummary(ctx: PluginContext, s: Settings, now = new Date()) {
	if (!s.weeklySummary || WEEKDAYS[(now.getUTCDay() + 6) % 7] !== s.summaryDay) return false;
	await ctx.kv.set("summary:due", day(now));
	return true;
}

/**
 * Minute cron: send a due summary once (the mark is cleared first, so a failure never sends it twice).
 * Emails go only when the host has an email transport; alerts go as webhook events either way.
 */
export async function runSummary(ctx: PluginContext, s: Settings) {
	// 22 for the summary and its webhooks, 2 for the email's template (kit prepareEmail).
	if (!budgetOf(ctx).fits(24)) return null;
	const due = await ctx.kv.get<string>("summary:due");
	if (!due) return null;
	await ctx.kv.delete("summary:due");
	if (!s.weeklySummary) return null;
	const x = await weeklySummary(ctx, s, due);
	const t = translator(strings, ctx.site.locale);
	let sent = 0;
	const to = recipientsOf(s.summaryTo);
	const render = ctx.email && to.length ? await prepareEmail(ctx, EMAILS, "weekly-summary") : null;
	if (ctx.email && render) {
		const site = ctx.site.name || ctx.site.url;
		const mail = render({
			site,
			from: when(x.from),
			to: when(x.to),
			clicks: `${x.clicks}${pct(x.change.clicks)}`,
			conversions: `${x.conversions}${pct(x.change.conversions)}`,
			commission: amounts(x.commission),
			alertCount: alertCount(x.alerts) || "",
			summary: summaryText(t, site, x, s.prefix),
			summaryHtml: summaryHtml(t, site, x, s.prefix),
		});
		for (const address of to) {
			try {
				await ctx.email.send({ to: address, ...mail });
				sent++;
			} catch (err) {
				logFailure(ctx.log, "summary:email", err);
			}
		}
	}
	const { alerts, ...summary } = x;
	await emit(ctx, "affiliates.summary.weekly", { ...summary, alerts: alertCount(alerts) });
	const [failing, ending, quiet, dropped] = ALERT_EVENTS;
	if (alerts.linkFailing.length) await emit(ctx, failing, { links: alerts.linkFailing });
	if (alerts.programmeEnding.length) await emit(ctx, ending, { programmes: alerts.programmeEnding });
	if (alerts.noConversions.length) await emit(ctx, quiet, { programmes: alerts.noConversions });
	if (alerts.clicksDropped) await emit(ctx, dropped, { ...alerts.clicksDropped, from: x.from, to: x.to });
	await ctx.kv.set("summary:last", { at: new Date().toISOString(), from: x.from, to: x.to, emails: sent, alerts: alertCount(alerts) });
	return { sent, alerts: alertCount(alerts) };
}

