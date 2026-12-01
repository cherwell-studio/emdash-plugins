/**
 * The affiliate networks: the publisher's account settings on each, a
 * programme's settings, how a tracked link is built from a destination and a
 * click id, which hosts a travel network is itself the merchant for, and how
 * its transaction export or postback reads.
 *
 * Parameter names were checked against each network's public documentation
 * (Impact, Awin, Viator, Tiqets, Booking.com) in October 2026; export column
 * names are the less certain part, so each mapping lists the likely headings.
 * Pure functions only: the site helper imports this file too.
 */

export type Status = "pending" | "approved" | "paid" | "declined";

export interface Param {
	key: string;
	label: string;
	help?: string;
	required?: boolean;
}

export interface Mapping {
	id: string[];
	click: string[];
	status: string[];
	amount: string[];
	commission: string[];
	currency: string[];
	occurredAt: string[];
	/** Network status words (lowercased) mapped to ours; anything unknown is pending. */
	statuses?: Record<string, Status>;
}

export interface BuildInput {
	destination: URL;
	click: string;
	account: Record<string, string>;
	programme: Record<string, string>;
}

export interface Network {
	key: string;
	name: string;
	doc: string;
	/** Hosts the network itself is the merchant for (travel networks). */
	hosts?: string[];
	account: Param[];
	programme: Param[];
	build(l: BuildInput): URL;
	report: Mapping;
}

export class SettingsError extends Error {}

const HOST = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export const validHost = (h: string) => HOST.test(h);

function withQuery(u: URL, ...pairs: string[]): URL {
	const out = new URL(u);
	for (let i = 0; i < pairs.length; i += 2) out.searchParams.set(pairs[i]!, pairs[i + 1]!);
	return out;
}

const CANONICAL: Mapping = { id: ["id"], click: ["click"], status: ["status"], amount: ["amount"], commission: ["commission"], currency: ["currency"], occurredAt: ["occurred_at"] };

const COMMON_STATUSES: Record<string, Status> = {
	pending: "pending",
	open: "pending",
	new: "pending",
	approved: "approved",
	confirmed: "approved",
	locked: "approved",
	paid: "paid",
	declined: "declined",
	rejected: "declined",
	reversed: "declined",
	cancelled: "declined",
	canceled: "declined",
	deleted: "declined",
};

const LIST: Network[] = [
	{
		key: "awin",
		name: "Awin",
		doc: "The advertiser id is the merchant's id on its Awin programme page.",
		account: [{ key: "publisher_id", label: "Publisher id (awinaffid)", required: true }],
		programme: [{ key: "advertiser_id", label: "Advertiser id (awinmid)", required: true }],
		build: (l) => withQuery(new URL("https://www.awin1.com/cread.php"), "awinmid", l.programme.advertiser_id!, "awinaffid", l.account.publisher_id!, "clickref", l.click, "ued", l.destination.toString()),
		report: {
			id: ["transaction id", "id", "transaction"],
			click: ["click ref", "clickref", "click reference"],
			status: ["commission status", "status", "transaction status"],
			amount: ["sale amount", "order value", "sale value"],
			commission: ["commission amount", "commission", "total commission"],
			currency: ["sale currency", "currency", "commission currency"],
			occurredAt: ["transaction date", "date", "click date"],
			statuses: { "0": "pending", "1": "approved", "2": "declined" },
		},
	},
	{
		key: "impact",
		name: "Impact",
		doc: "Each brand has its own tracking domain and ad and campaign ids, on the brand's tracking link in the Impact dashboard.",
		account: [
			{ key: "media_partner_id", label: "Media partner id", help: "The first number in any of your Impact tracking links.", required: true },
			{ key: "account_sid", label: "Account SID (for the reporting API)", help: "Settings, API in the Impact dashboard. The auth token beside it goes in this plugin's settings." },
		],
		programme: [
			{ key: "tracking_domain", label: "Tracking domain", help: "The brand's tracking host, such as brand.sjv.io.", required: true },
			{ key: "ad_id", label: "Ad id", help: "The second number in the brand's tracking link.", required: true },
			{ key: "campaign_id", label: "Campaign id", help: "The third number in the brand's tracking link.", required: true },
		],
		build: (l) => {
			const domain = l.programme.tracking_domain!.trim().toLowerCase();
			if (!validHost(domain)) throw new SettingsError("tracking_domain");
			const u = new URL(`https://${domain}/c/${encodeURIComponent(l.account.media_partner_id!)}/${encodeURIComponent(l.programme.ad_id!)}/${encodeURIComponent(l.programme.campaign_id!)}`);
			return withQuery(u, "subId1", l.click, "u", l.destination.toString());
		},
		report: {
			id: ["action id", "id"],
			click: ["sub id 1", "subid1"],
			status: ["status", "state", "action status"],
			amount: ["sale amount", "amount", "intended amount"],
			commission: ["action earnings", "payout", "earnings", "commission"],
			currency: ["currency", "currency code"],
			occurredAt: ["action date", "event date", "created date", "date"],
		},
	},
	{
		key: "cj",
		name: "CJ",
		doc: "Commission Junction (Booking.com's smaller affiliates since June 2025). A link is click-<website id>-<ad id> on a CJ tracking domain.",
		account: [{ key: "website_id", label: "Website id (PID)", required: true }],
		programme: [
			{ key: "ad_id", label: "Ad id (AID)", required: true },
			{ key: "tracking_domain", label: "Tracking domain", help: "www.anrdoezrs.net when empty." },
		],
		build: (l) => {
			const domain = (l.programme.tracking_domain || "www.anrdoezrs.net").trim().toLowerCase();
			if (!validHost(domain)) throw new SettingsError("tracking_domain");
			const u = new URL(`https://${domain}/click-${encodeURIComponent(l.account.website_id!.trim())}-${encodeURIComponent(l.programme.ad_id!.trim())}`);
			return withQuery(u, "sid", l.click, "url", l.destination.toString());
		},
		report: {
			id: ["commission id", "original action id", "action id"],
			click: ["sid", "shopper id"],
			status: ["action status", "status"],
			amount: ["sale amount", "sale amount (usd)"],
			commission: ["publisher commission", "commission", "commission amount"],
			currency: ["currency", "publisher currency"],
			occurredAt: ["event date", "posting date", "date"],
			statuses: { new: "pending", extended: "pending", locked: "approved", closed: "approved", corrected: "approved" },
		},
	},
	{
		key: "partnerize",
		name: "Partnerize",
		doc: "Each programme has its own camref, on the link the Partnerize dashboard builds.",
		account: [],
		programme: [{ key: "camref", label: "Camref", required: true }],
		build: (l) => {
			const camref = l.programme.camref!.trim();
			if (/[/:?#]/.test(camref)) throw new SettingsError("camref");
			return new URL(`https://prf.hn/click/camref:${encodeURIComponent(camref)}/pubref:${encodeURIComponent(l.click)}/destination:${encodeURIComponent(l.destination.toString())}`);
		},
		report: {
			id: ["conversion_id", "conversion id"],
			click: ["publisher_reference", "publisher reference", "pubref"],
			status: ["conversion_status", "status"],
			amount: ["value", "order value"],
			commission: ["commission", "publisher commission"],
			currency: ["currency"],
			occurredAt: ["conversion_time", "conversion date", "date"],
		},
	},
	{
		key: "booking",
		name: "Booking.com",
		doc: "The Booking.com affiliate partner programme. The click id travels as the label.",
		hosts: ["booking.com"],
		account: [{ key: "aid", label: "Affiliate id (aid)", required: true }],
		programme: [],
		build: (l) => withQuery(l.destination, "aid", l.account.aid!, "label", l.click),
		report: {
			id: ["reservation id", "booking number", "reservation number", "reservation"],
			click: ["label", "affiliate label"],
			status: ["status", "reservation status", "booking status"],
			amount: ["price", "booking value", "gross booking value"],
			commission: ["commission", "your commission", "commission amount"],
			currency: ["currency", "commission currency"],
			occurredAt: ["booking date", "booked on", "created", "reservation date"],
			statuses: { stayed: "approved", booked: "pending", notyetconfirmed: "pending", noshow: "declined", cancelledbyguest: "declined", cancelledbyproperty: "declined", cancelledbyaccommodation: "declined" },
		},
	},
	{
		key: "getyourguide",
		name: "GetYourGuide",
		doc: "The click id travels as the campaign (cmp).",
		hosts: ["getyourguide.com", "getyourguide.co.uk", "getyourguide.de", "getyourguide.fr", "getyourguide.es", "getyourguide.it"],
		account: [{ key: "partner_id", label: "Partner id", required: true }],
		programme: [],
		build: (l) => withQuery(l.destination, "partner_id", l.account.partner_id!, "cmp", l.click),
		report: {
			id: ["booking id", "booking reference", "reference"],
			click: ["campaign", "cmp", "campaign id"],
			status: ["status", "booking status"],
			amount: ["booking value", "gross revenue", "price"],
			commission: ["commission", "partner commission", "earnings"],
			currency: ["currency"],
			occurredAt: ["booking date", "date", "created"],
		},
	},
	{
		key: "viator",
		name: "Viator",
		doc: "pid and mcid are on your affiliate account; the click id travels as the campaign.",
		hosts: ["viator.com"],
		account: [
			{ key: "pid", label: "Partner id (pid)", required: true },
			{ key: "mcid", label: "Marketing channel id (mcid)", required: true },
		],
		programme: [],
		build: (l) => withQuery(l.destination, "pid", l.account.pid!, "mcid", l.account.mcid!, "medium", "link", "campaign", l.click),
		report: {
			id: ["booking reference", "itinerary id", "booking id"],
			click: ["campaign", "campaign value"],
			status: ["booking status", "status"],
			amount: ["booking value", "gross booking value", "price"],
			commission: ["commission", "commission earned", "earnings"],
			currency: ["currency"],
			occurredAt: ["booking date", "date"],
			statuses: { travelled: "approved", traveled: "approved" },
		},
	},
	{
		key: "tiqets",
		name: "Tiqets",
		doc: "The click id travels as tq_click_id, which Tiqets' reporting returns as click_id.",
		hosts: ["tiqets.com"],
		account: [{ key: "partner", label: "Partner id", required: true }],
		programme: [],
		build: (l) => withQuery(l.destination, "partner", l.account.partner!, "tq_campaign", "site", "tq_click_id", l.click),
		report: {
			id: ["order_reference_id", "order id", "order reference"],
			click: ["click_id", "tq click id"],
			status: ["status", "order status"],
			amount: ["sale_order_value_incl_vat", "order value", "revenue"],
			commission: ["commission_excl_vat", "commission", "earnings"],
			currency: ["currency"],
			occurredAt: ["order_fulfilled_at", "order date", "date"],
			statuses: { used: "approved" },
		},
	},
	{
		key: "tracked",
		name: "Tracked link",
		doc: "Links built in the network's own dashboard (Expedia Group): add each as a managed link whose destination is the tracked link. It carries no click id of ours.",
		account: [],
		programme: [],
		build: (l) => new URL(l.destination),
		report: CANONICAL,
	},
	{
		key: "direct",
		name: "Direct deal",
		doc: "A deal with one business. The click id is added as a parameter, or placed by the business's own template with {url} and {click}.",
		account: [],
		programme: [
			{ key: "click_param", label: "Click parameter", help: "ref when empty." },
			{ key: "template", label: "Link template", help: "Optional. An https URL with {url} and {click}." },
		],
		build: (l) => {
			const t = (l.programme.template ?? "").trim();
			if (t) {
				if (!t.startsWith("https://") || !t.includes("{url}") || !t.includes("{click}")) throw new SettingsError("template");
				return new URL(t.replaceAll("{url}", encodeURIComponent(l.destination.toString())).replaceAll("{click}", encodeURIComponent(l.click)));
			}
			return withQuery(l.destination, (l.programme.click_param ?? "").trim() || "ref", l.click);
		},
		report: CANONICAL,
	},
];

export const NETWORKS: Record<string, Network> = Object.fromEntries(LIST.map((n) => [n.key, n]));
export const networkKeys = LIST.map((n) => n.key);

/** A network's name; a key no longer listed (stored by an older version) shows as itself. */
export const networkName = (key: string) => NETWORKS[key]?.name ?? key;

/** A programme's hosts: its own, else the network's (a travel network is itself the merchant). */
export const hostsOf = (p: { hosts: string[]; network: string }) => (p.hosts.length ? p.hosts : (NETWORKS[p.network]?.hosts ?? []));

/** Build the tracked link, checking required settings. Throws SettingsError naming the first missing one. */
export function buildLink(networkKey: string, l: BuildInput): URL {
	const n = NETWORKS[networkKey];
	if (!n) throw new SettingsError("network");
	for (const p of n.account) if (p.required && !l.account[p.key]?.trim()) throw new SettingsError(`account.${p.key}`);
	for (const p of n.programme) if (p.required && !l.programme[p.key]?.trim()) throw new SettingsError(`programme.${p.key}`);
	const out = n.build(l);
	if (out.protocol !== "https:" && out.protocol !== "http:") throw new SettingsError("protocol");
	return out;
}

/** Map a network status word to ours. */
export function statusOf(networkKey: string, raw: string | null | undefined): Status {
	const word = (raw ?? "").trim().toLowerCase().replace(/[\s_-]+/g, "");
	const map = NETWORKS[networkKey]?.report.statuses ?? {};
	return map[word] ?? map[(raw ?? "").trim().toLowerCase()] ?? COMMON_STATUSES[word] ?? "pending";
}

/** Statuses only move forward; a decline can follow anything but paid. */
const RANK: Record<Status, number> = { pending: 0, approved: 1, paid: 2, declined: 1 };
export function canMove(from: Status, to: Status): boolean {
	if (from === to) return true;
	if (from === "paid") return false;
	if (from === "declined") return false;
	if (to === "declined") return true;
	return RANK[to] > RANK[from];
}

/** Read one value from a row by the mapping's candidate headings (case, spaces, underscores and hyphens ignored). */
const norm = (k: string) => k.trim().toLowerCase().replace(/[\s_-]+/g, " ");
export function pick(row: Record<string, string>, names: string[]): string | null {
	const lower = new Map(Object.entries(row).map(([k, v]) => [norm(k), v]));
	for (const n of names) {
		const v = lower.get(norm(n));
		if (v !== undefined && v !== "") return v;
	}
	return null;
}

/** Largest amount taken, in minor units: anything bigger is a misread column, not a sale. */
const MAX_MINOR = 1e13;

/**
 * "1,234.50", "£12.00", "-3.20", "1.234,56", "(3.20)" → minor units. Null when it isn't a number.
 * The last separator followed by one or two digits (or three, with no other separator) is the decimal point.
 */
export function toMinor(raw: string | null): number | null {
	if (raw === null) return null;
	let t = raw.trim();
	if (/\d[eE][+-]?\d/.test(t)) return null;
	const negative = /^\(.*\)$/.test(t) || /^-|-$/.test(t.replace(/[^0-9.,-]/g, ""));
	t = t.replace(/[^0-9.,]/g, "");
	if (!/[0-9]/.test(t)) return null;
	const lastDot = t.lastIndexOf(".");
	const lastComma = t.lastIndexOf(",");
	let decimal: "." | "," | null = null;
	if (lastDot >= 0 && lastComma >= 0) decimal = lastDot > lastComma ? "." : ",";
	else if (lastComma >= 0) decimal = /^\d{1,3}(,\d{3})+$/.test(t) ? null : ",";
	else if (lastDot >= 0) decimal = /^\d{1,3}(\.\d{3}){2,}$/.test(t) ? null : ".";
	const [whole, frac = ""] = decimal ? [t.slice(0, t.lastIndexOf(decimal)), t.slice(t.lastIndexOf(decimal) + 1)] : [t, ""];
	const digits = whole.replace(/[.,]/g, "");
	// Exact decimal rounding, half away from zero, without binary floating point.
	const padded = `${frac}000`;
	let minor = Number(digits || "0") * 100 + Number(padded.slice(0, 2));
	if (Number(padded[2]) >= 5) minor += 1;
	if (!Number.isSafeInteger(minor) || minor > MAX_MINOR) return null;
	return negative ? -minor : minor;
}

const SYMBOLS: Record<string, string> = { "£": "GBP", "€": "EUR", $: "USD", "US$": "USD", "¥": "JPY", "A$": "AUD", "C$": "CAD" };

/** An ISO 4217 code from a network's currency field ("gbp", "£"); null when it can't be read. */
export function currencyOf(raw: string | null | undefined): string | null {
	const t = (raw ?? "").trim();
	if (/^[A-Za-z]{3}$/.test(t)) return t.toUpperCase();
	return SYMBOLS[t] ?? null;
}

/**
 * A network's date as an ISO timestamp, or null. A date-time without a zone is UTC (the APIs are asked for
 * UTC, and a server's own zone must not shift it); "dd/mm/yyyy" or "mm/dd/yyyy" follows `order`.
 */
export function parseWhen(raw: string | null | undefined, order: "mdy" | "dmy" = "mdy"): string | null {
	let t = (raw ?? "").trim();
	if (!t) return null;
	const slash = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(t);
	if (slash) {
		const [, a, b, y, h = "0", mi = "0", sec = "0"] = slash;
		const [m, d] = order === "dmy" ? [Number(b), Number(a)] : [Number(a), Number(b)];
		const ms = Date.UTC(Number(y), m - 1, d, Number(h), Number(mi), Number(sec));
		const out = new Date(ms);
		return out.getUTCMonth() === m - 1 && out.getUTCDate() === d ? out.toISOString() : null;
	}
	if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(t)) t = `${t.replace(" ", "T")}Z`;
	const ms = Date.parse(t);
	return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}
