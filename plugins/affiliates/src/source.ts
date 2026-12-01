/**
 * Where a click's visitor came from, as a channel, worked out from the click's own request and nothing
 * stored about the visitor: no cookie, no visitor ID, no IP address.
 *
 * In order:
 * 1. `campaign` when the page URL (or the /go/ link itself) carries utm_source, utm_medium or utm_campaign;
 * 2. `internal` when the page was reached from another page of this site;
 * 3. the referring host's channel: a search engine, social network or webmail host from the lists below
 *    (or the `sourceHosts` setting, which wins), else `referral`;
 * 4. `direct` when nothing says where the visitor came from.
 */

export const CHANNELS = ["search", "social", "email", "referral", "internal", "direct", "campaign"] as const;
export type Channel = (typeof CHANNELS)[number];

export interface Utm {
	source: string | null;
	medium: string | null;
	campaign: string | null;
}

/** What the site's /go/ route knows about where the visitor came from. */
export interface SourceHint {
	/** The host that sent the visitor to the page (no path), when it was another site. */
	referrer?: string | null;
	/** The visitor reached the page from another page of this site. */
	internal?: boolean;
	utm?: Partial<Utm> | null;
}

/** `name.*` matches the name under any country domain (google.co.uk, google.de). */
const BUILT_IN: Record<string, Exclude<Channel, "referral" | "internal" | "direct" | "campaign">> = {};
const add = (channel: (typeof BUILT_IN)[string], hosts: string) => {
	for (const h of hosts.split(" ")) BUILT_IN[h] = channel;
};
add("search", "google.* bing.com duckduckgo.com yahoo.* search.yahoo.com yandex.* baidu.com ecosia.org qwant.com startpage.com search.brave.com kagi.com naver.com seznam.cz ask.com");
add("social", "facebook.com fb.com instagram.com threads.net t.co twitter.com x.com linkedin.com lnkd.in pinterest.* pin.it reddit.com tiktok.com youtube.com youtu.be bsky.app mastodon.social tumblr.com quora.com snapchat.com whatsapp.com t.me vk.com nextdoor.* flipboard.com");
add("email", "mail.google.com outlook.live.com outlook.office.com outlook.office365.com mail.yahoo.com mail.aol.com mail.proton.me mail.zoho.com fastmail.com app.fastmail.com icloud.com gmx.* web.de");

const HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/;

/** A bare host name, lowercased and without www, or null. */
export function cleanHost(v: unknown): string | null {
	if (typeof v !== "string") return null;
	const h = v.trim().toLowerCase().replace(/^www\./, "");
	return h.length <= 253 && h.includes(".") && HOST.test(h) ? h : null;
}

/** One UTM value: trimmed, control characters removed, at most 100 characters. */
export function cleanUtmValue(v: unknown): string | null {
	if (typeof v !== "string") return null;
	// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
	const s = v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 100);
	return s || null;
}

export function cleanUtm(v: Partial<Utm> | null | undefined): Utm | null {
	if (!v) return null;
	const out = { source: cleanUtmValue(v.source), medium: cleanUtmValue(v.medium), campaign: cleanUtmValue(v.campaign) };
	return out.source || out.medium || out.campaign ? out : null;
}

/** The `sourceHosts` setting: one `host=channel` per line (or separated by commas). Unknown channels are skipped. */
export function parseSourceHosts(text: string): Record<string, Channel> {
	const out: Record<string, Channel> = {};
	for (const line of String(text ?? "").split(/[\n,]/)) {
		const [h, c] = line.split("=").map((x) => x.trim().toLowerCase());
		const host = h?.endsWith(".*") ? h : cleanHost(h);
		if (host && /^[a-z0-9.*-]+$/.test(host) && (CHANNELS as readonly string[]).includes(c ?? "")) out[host] = c as Channel;
	}
	return out;
}

/** A rule's length, so the most specific rule wins (mail.google.com over google.*). */
export function matchLength(host: string, rule: string): number {
	if (rule.endsWith(".*")) {
		const name = rule.slice(0, -2);
		const m = new RegExp(`(?:^|\\.)${name.replace(/[.-]/g, "\\$&")}\\.([a-z]{2,6}(?:\\.[a-z]{2})?)$`).exec(host);
		return m ? name.length + 1 : -1;
	}
	return host === rule || host.endsWith(`.${rule}`) ? rule.length : -1;
}

function lookup(host: string, rules: Record<string, Channel>): Channel | null {
	let best: Channel | null = null;
	let len = -1;
	for (const [rule, channel] of Object.entries(rules)) {
		const l = matchLength(host, rule);
		if (l > len) {
			best = channel;
			len = l;
		}
	}
	return best;
}

/** The channel of a referring host: the site's own rules first, then the built-in lists, else referral. */
export function channelOfHost(host: string, own: string[] = [], overrides: Record<string, Channel> = {}): Channel {
	if (own.includes(host)) return "internal";
	return lookup(host, overrides) ?? lookup(host, BUILT_IN) ?? "referral";
}

export interface Source {
	channel: Channel;
	referrer: string | null;
	utm: Utm | null;
}

/** A click's source from the /go/ route's hint. */
export function sourceOf(hint: SourceHint | null | undefined, own: string[] = [], overrides: Record<string, Channel> = {}): Source {
	const utm = cleanUtm(hint?.utm);
	const referrer = cleanHost(hint?.referrer);
	const ownHosts = own.map((h) => h.toLowerCase().replace(/^www\./, ""));
	const internal = hint?.internal === true || (referrer !== null && ownHosts.includes(referrer));
	const channel: Channel = utm ? "campaign" : internal ? "internal" : referrer ? channelOfHost(referrer, ownHosts, overrides) : "direct";
	return { channel, referrer: internal ? null : referrer, utm };
}
