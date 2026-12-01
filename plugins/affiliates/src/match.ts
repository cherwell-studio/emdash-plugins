/**
 * Which links are affiliate links. Pure, so the site helper and the plugin
 * share it. In order:
 *
 * 1. a managed link written as its path (/go/<slug>), while its programme is active;
 * 2. a managed link's exact destination (host without www, case and trailing
 *    slash ignored), which becomes /go/<slug>;
 * 3. any link to an active programme's host (or a subdomain, most specific
 *    host winning) when the programme tracks its hosts; it becomes
 *    /go/u?to=<url>. The redirect checks the host again, so /go/u is never
 *    an open redirect.
 *
 * Nothing stored changes: pausing a programme turns its links back into plain
 * links on the next render.
 */

export interface PublicProgramme {
	id: string;
	name: string;
	network: string;
	hosts: string[];
	autoLink: boolean;
	active: boolean;
}

export interface PublicLink {
	slug: string;
	programmeId: string;
	destination: string;
}

export interface PublicConfig {
	programmes: PublicProgramme[];
	links: PublicLink[];
	prefix: string;
	disclosure: string;
}

export interface Decorated {
	href: string;
	rel: string;
	isAffiliate: boolean;
	programme: string | null;
	/** Where on the page the link sits (`hero`, `inline`…), when given and valid. */
	placement?: string | null;
}

/** A placement key: lowercase letters, digits and hyphens, at most 40. Anything else is dropped. */
export const PLACEMENT = /^[a-z0-9-]{1,40}$/;
export const placementOf = (v: unknown): string | null => (typeof v === "string" && PLACEMENT.test(v) ? v : null);

/** The query parameter a tracked link carries its placement in. It stops at /go/: the merchant never sees it. */
export const PLACEMENT_PARAM = "pl";

export function hostOf(url: string): string | null {
	try {
		return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
	} catch {
		return null;
	}
}

/** Host without www, path without trailing slash, no fragment; query kept. */
export function normalise(url: string): string | null {
	try {
		const u = new URL(url);
		if (u.protocol !== "https:" && u.protocol !== "http:") return null;
		return `${u.hostname.toLowerCase().replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "")}${u.search}`;
	} catch {
		return null;
	}
}

/** The active programme covering a host, most specific host first. */
export function programmeForHost(programmes: PublicProgramme[], host: string, autoOnly = false): PublicProgramme | null {
	let best: PublicProgramme | null = null;
	let bestLen = -1;
	for (const p of programmes) {
		if (!p.active || (autoOnly && !p.autoLink)) continue;
		for (const h of p.hosts) {
			if ((host === h || host.endsWith(`.${h}`)) && h.length > bestLen) {
				best = p;
				bestLen = h.length;
			}
		}
	}
	return best;
}

export interface DecorateOptions {
	/** Where on the page the link sits. Must match `^[a-z0-9-]{1,40}$`, else it's left off. */
	placement?: string | null;
}

export interface Matcher {
	decorate(href: string, rel?: string | null, opts?: DecorateOptions): Decorated;
	hasAffiliateLinks(value: unknown): boolean;
}

export function matcher(config: PublicConfig, ownHosts: string[] = []): Matcher {
	const prefix = config.prefix.replace(/\/?$/, "/");
	const byId = new Map(config.programmes.map((p) => [p.id, p]));
	const bySlug = new Map(config.links.map((l) => [l.slug, l]));
	const byDest = new Map<string, PublicLink>();
	for (const l of config.links) {
		const n = normalise(l.destination);
		if (n) byDest.set(n, l);
	}
	const own = new Set(ownHosts.map((h) => h.toLowerCase().replace(/^www\./, "")));
	const addRel = (rel: string | null | undefined) => [...new Set([...(rel ?? "").split(/\s+/).filter(Boolean), "sponsored", "noopener"])].join(" ");
	const plain = (href: string, rel?: string | null): Decorated => ({ href, rel: rel ?? "", isAffiliate: false, programme: null });

	function decorate(href: string, rel?: string | null, opts: DecorateOptions = {}): Decorated {
		if (!href) return plain(href, rel);
		const asked = placementOf(opts.placement);
		const tracked = (to: string, programme: string, given: string | null = null): Decorated => {
			const placement = asked ?? given;
			return { href: placement ? `${to}${to.includes("?") ? "&" : "?"}${PLACEMENT_PARAM}=${placement}` : to, rel: addRel(rel), isAffiliate: true, programme, placement };
		};
		// 1. A managed link written as its path, relative or on our own host (a placement already on it is kept).
		let path: string | null = null;
		let query = "";
		if (href.startsWith(prefix)) [path, query = ""] = href.split("?") as [string, string?];
		else {
			try {
				const u = new URL(href);
				if (own.has(u.hostname.toLowerCase().replace(/^www\./, "")) && u.pathname.startsWith(prefix)) [path, query] = [u.pathname, u.search.slice(1)];
			} catch {
				/* not absolute */
			}
		}
		if (path) {
			const link = bySlug.get(path.slice(prefix.length).replace(/\/$/, ""));
			const p = link ? byId.get(link.programmeId) : null;
			return p?.active ? tracked(path, p.name, placementOf(new URLSearchParams(query).get(PLACEMENT_PARAM))) : plain(href, rel);
		}
		const n = normalise(href);
		if (!n) return plain(href, rel);
		// 2. A managed link's exact destination.
		const managed = byDest.get(n);
		const mp = managed ? byId.get(managed.programmeId) : null;
		if (managed && mp?.active) return tracked(`${prefix}${managed.slug}`, mp.name);
		// 3. Any link to an active programme's host.
		const host = hostOf(href)!;
		if (own.has(host)) return plain(href, rel);
		const p = programmeForHost(config.programmes, host, true);
		if (!p) return plain(href, rel);
		return tracked(`${prefix}u?to=${encodeURIComponent(href)}`, p.name);
	}

	function hasAffiliateLinks(value: unknown, depth = 0): boolean {
		if (depth > 14) return false;
		if (typeof value === "string") return /^(https?:\/\/|\/)/.test(value) && decorate(value).isAffiliate;
		if (Array.isArray(value)) return value.some((v) => hasAffiliateLinks(v, depth + 1));
		if (value && typeof value === "object") return Object.values(value).some((v) => hasAffiliateLinks(v, depth + 1));
		return false;
	}

	return { decorate, hasAffiliateLinks: (v) => hasAffiliateLinks(v) };
}

/** Every http(s) href in an entry's data (Portable Text link marks and URL fields). */
export function hrefsIn(value: unknown, out = new Set<string>(), depth = 0): Set<string> {
	if (depth > 12 || out.size > 300) return out;
	if (typeof value === "string") {
		if (/^https?:\/\//i.test(value) && value.length < 2048) out.add(value);
	} else if (Array.isArray(value)) {
		for (const v of value) hrefsIn(v, out, depth + 1);
	} else if (value && typeof value === "object") {
		for (const v of Object.values(value)) hrefsIn(v, out, depth + 1);
	}
	return out;
}
