import type { PluginContext } from "emdash/plugin";

import type { Row } from "./core";

/**
 * Reporting-API connectors: Awin's transactions, Impact's actions and
 * Tiqets' orders and refunds, each read into the same rows a CSV import
 * makes, so matching, deduplication and forward-only statuses are the same
 * whichever way a conversion arrives.
 *
 * Booking.com's Demand API needs managed-partner status, GetYourGuide has no
 * reporting API and Viator's carries no amounts, so those stay on CSV.
 * Every request goes to the network's fixed host; errors never include the
 * request, which carries the secret.
 */

export interface Connector {
	network: string;
	/** The setting holding the API secret. */
	secret: "awinApiToken" | "impactAuthToken" | "tiqetsApiToken";
	/** At most this many requests per sync (each is one host call). */
	maxRequests: number;
	fetch(ctx: PluginContext, account: Record<string, string>, secret: string, from: Date, to: Date): Promise<{ rows: Row[]; problems: string[] }>;
}

export class ConnectorError extends Error {}

const text = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const amount = (v: unknown) => (typeof v === "number" ? v.toFixed(2) : typeof v === "string" ? v : "");
const iso = (d: Date) => d.toISOString().slice(0, 19);

async function getJson<T>(ctx: PluginContext, url: string, headers: Record<string, string>): Promise<T> {
	if (!ctx.http) throw new ConnectorError("Network access isn't available to this plugin.");
	const res = await ctx.http.fetch(url, { headers: { Accept: "application/json", ...headers } });
	if (res.status !== 200) {
		const body = (await res.text().catch(() => "")).trim().slice(0, 200);
		throw new ConnectorError(`${new URL(url).host} answered ${res.status}${body ? `: ${body}` : ""}`);
	}
	return (await res.json()) as T;
}

function row(id: unknown, click: unknown, status: string, sale: unknown, commission: unknown, currency: unknown, at: unknown): Row | string {
	const r: Row = { id: text(id).trim() || null, click: text(click).trim() || null, status, amount: amount(sale) || null, commission: amount(commission) || null, currency: text(currency) || null, occurredAt: text(at) || null };
	if (!r.id) return "no transaction id";
	if (r.commission === null) return `${r.id}: no commission`;
	return r;
}

const awin: Connector = {
	network: "awin",
	secret: "awinApiToken",
	maxRequests: 1,
	async fetch(ctx, account, secret, from, to) {
		const pub = (account.publisher_id ?? "").trim();
		if (!pub) throw new ConnectorError("Awin needs the publisher id (Networks) and an API token (settings).");
		const q = new URLSearchParams({ startDate: iso(from), endDate: iso(to), timezone: "UTC", dateType: "transaction" });
		const out = await getJson<Array<Record<string, any>>>(ctx, `https://api.awin.com/publishers/${encodeURIComponent(pub)}/transactions/?${q}`, { Authorization: `Bearer ${secret}` });
		const rows: Row[] = [];
		const problems: string[] = [];
		for (const t of Array.isArray(out) ? out : []) {
			const r = row(t.id, t.clickRefs?.clickRef, text(t.commissionStatus), t.saleAmount?.amount, t.commissionAmount?.amount, t.commissionAmount?.currency, t.transactionDate);
			if (typeof r === "string") problems.push(r);
			else rows.push(r);
		}
		return { rows, problems };
	},
};

/** Read by when each action last changed, so a reversal is picked up after the event. */
const impact: Connector = {
	network: "impact",
	secret: "impactAuthToken",
	maxRequests: 5,
	async fetch(ctx, account, secret, from, to) {
		const sid = (account.account_sid ?? "").trim();
		if (!sid) throw new ConnectorError("Impact needs the account SID (Networks) and an auth token (settings).");
		const auth = `Basic ${btoa(`${sid}:${secret}`)}`;
		let next: string | null = `/Mediapartners/${encodeURIComponent(sid)}/Actions?${new URLSearchParams({ StartDate: from.toISOString().slice(0, 19) + "Z", EndDate: to.toISOString().slice(0, 19) + "Z", PageSize: "1000" })}`;
		const rows: Row[] = [];
		const problems: string[] = [];
		for (let page = 0; next && page < this.maxRequests; page++) {
			// A next page is a path on the same host, never another host.
			if (!next.startsWith("/")) throw new ConnectorError("Impact's next page isn't a path.");
			const res: { Actions?: Array<Record<string, any>>; "@nextpageuri"?: string } = await getJson(ctx, `https://api.impact.com${next}`, { Authorization: auth });
			for (const a of res.Actions ?? []) {
				const r = row(a.Id, a.SubId1, text(a.State), a.Amount, a.Payout, a.Currency, a.EventDate);
				if (typeof r === "string") problems.push(r);
				else rows.push(r);
			}
			next = res["@nextpageuri"] || null;
		}
		if (next) problems.push("More actions than one sync reads; the rest come in the next sync.");
		return { rows, problems };
	},
};

/** Orders, then the refunds that reverse them (same reference, declined). */
const tiqets: Connector = {
	network: "tiqets",
	secret: "tiqetsApiToken",
	maxRequests: 6,
	async fetch(ctx, _account, secret, from, to) {
		const headers = { Authorization: `Token ${secret}` };
		const today = new Date().toISOString().slice(0, 10);
		const rows: Row[] = [];
		const problems: string[] = [];
		const read = async (path: string, each: (o: Record<string, any>) => void) => {
			for (let p = 1; p <= 3; p++) {
				const q = new URLSearchParams({ start_date: from.toISOString().slice(0, 10), end_date: to.toISOString().slice(0, 10), page: String(p), page_size: "100" });
				const page = await getJson<{ orders?: Array<Record<string, any>>; pagination?: { total?: number } }>(ctx, `https://api.tiqets.com${path}?${q}`, headers);
				for (const o of page.orders ?? []) each(o);
				if (!page.orders?.length || p * 100 >= Number(page.pagination?.total ?? 0)) return;
			}
			problems.push("More orders than one sync reads; the rest come in the next sync.");
		};
		await read("/v2/reports/orders", (o) => {
			// An order is a sale; its commission is final once the visit is.
			const status = text(o.visit_date) && text(o.visit_date) < today ? "approved" : "pending";
			const r = row(o.order_reference_id, o.click_id, status, o.sale_order_value_incl_vat, o.commission_excl_vat, o.currency, o.order_fulfilled_at);
			if (typeof r === "string") problems.push(r);
			else rows.push(r);
		});
		await read("/v2/reports/refunds", (o) => {
			const r = row(o.order_reference_id, "", "declined", o.sale_order_value_incl_vat, "0.00", o.currency, o.refunded_at);
			if (typeof r === "string") problems.push(r);
			else rows.push(r);
		});
		return { rows, problems };
	},
};

export const CONNECTORS: Record<string, Connector> = { awin, impact, tiqets };
