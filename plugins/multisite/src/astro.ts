/**
 * Site side of Multisite: resolve the request host to a site, keep pages to
 * that site's content, and give each host its own sitemap and robots.txt.
 *
 *   // src/middleware.ts
 *   import { multisite } from "@cherwell/emdash-multisite/astro";
 *   export const onRequest = multisite({ dev: import.meta.env.DEV });
 *
 *   // a page
 *   const site = Astro.locals.site;
 *   await getEmDashCollection("listing", { where: siteWhere(site) });
 *
 * Sites come from the plugin's admin (cached a minute per isolate), or pass
 * `sites: defineSites([...])` to keep them in code.
 */

export interface SiteDefinition {
	key: string;
	name: string;
	/** Hostnames; the first is canonical. Include the port for local hosts. */
	domains: string[];
	/** Default language (first of `locales`). */
	locale?: string | null;
	/** Languages this site publishes in, default first. */
	locales?: string[];
	/** Per-language fallback order, e.g. { cy: ["en-GB"] }. */
	fallbacks?: Record<string, string[]>;
	/** Put the default language in URLs too. */
	prefixDefault?: boolean;
	/** Per-site values set in the admin (brand, analytics id, contact…). */
	fields?: Record<string, unknown>;
}

export interface Sites {
	all: SiteDefinition[];
	byHost: Map<string, SiteDefinition>;
	byKey: Map<string, SiteDefinition>;
}

export function defineSites(list: SiteDefinition[]): Sites {
	const byHost = new Map<string, SiteDefinition>();
	for (const site of list) {
		for (const d of site.domains) {
			const host = d.toLowerCase();
			if (byHost.has(host)) throw new Error(`multisite: ${host} is listed on two sites`);
			byHost.set(host, site);
		}
	}
	return { all: list, byHost, byKey: new Map(list.map((s) => [s.key, s])) };
}

// ── Configuration from the plugin ──────────────────────────────────────────

interface Handlers {
	handlePublicPluginApiRoute?: (id: string, method: string, path: string, req: Request) => Promise<{ data?: unknown }>;
}

let cached: { at: number; sites: Sites } | null = null;
const TTL = 60_000;
/** An empty list (a new install, mid-setup) is only trusted briefly. */
const EMPTY_TTL = 5_000;

/** Sites from the plugin's public config route, cached per isolate. */
export async function loadSites(locals: { emdash?: Handlers }, origin: string, pluginId = "multisite"): Promise<Sites | null> {
	if (cached && Date.now() - cached.at < (cached.sites.all.length ? TTL : EMPTY_TTL)) return cached.sites;
	const call = locals.emdash?.handlePublicPluginApiRoute;
	if (!call) return cached?.sites ?? null;
	try {
		const res = await call(pluginId, "GET", "config", new Request(`${origin}/_emdash/api/plugins/${pluginId}/config`));
		const data = res?.data as { ok?: boolean; sites?: SiteDefinition[] } | undefined;
		if (!data?.ok || !data.sites) return cached?.sites ?? null;
		cached = { at: Date.now(), sites: defineSites(data.sites) };
		return cached.sites;
	} catch {
		return cached?.sites ?? null;
	}
}

/** For tests and admin changes that must show at once. */
export function clearSiteCache() {
	cached = null;
}

// ── Resolution ─────────────────────────────────────────────────────────────

export interface ResolveOptions {
	/** Local development: allow `?site=key` and a cookie to pick a site on any host. Never in production. */
	dev?: boolean;
	/** Site to use on an unknown host in development. */
	fallbackKey?: string;
	cookieName?: string;
}

export function resolveSite(sites: Sites, url: URL, cookie: string | null | undefined, opts: ResolveOptions = {}): { site: SiteDefinition | null; remember?: string } {
	const host = url.host.toLowerCase();
	const exact = sites.byHost.get(host) ?? sites.byHost.get(url.hostname.toLowerCase());
	if (exact && !opts.dev) return { site: exact };
	if (opts.dev) {
		const asked = url.searchParams.get("site");
		if (asked && sites.byKey.has(asked)) return { site: sites.byKey.get(asked)!, remember: asked };
		if (exact) return { site: exact };
		return { site: (cookie && sites.byKey.get(cookie)) || (opts.fallbackKey && sites.byKey.get(opts.fallbackKey)) || sites.all[0] || null };
	}
	return { site: null };
}

type Next = () => Promise<Response>;
interface MiddlewareContext {
	url: URL;
	request: Request;
	locals: Record<string, unknown> & { emdash?: Handlers };
	cookies: { get(name: string): { value: string } | undefined; set(name: string, value: string, opts: Record<string, unknown>): void };
}

export interface MultisiteOptions extends ResolveOptions {
	/** Keep sites in code instead of the admin. */
	sites?: Sites;
	/** Redirect other domains of a site to its canonical (first) domain. Default true outside dev. */
	canonicalRedirect?: boolean;
	pluginId?: string;
}

const SKIP = /^\/(_emdash|_astro|_image|_server-islands)(\/|$)/;

/**
 * Astro middleware: sets `locals.site`, sends secondary domains to the
 * canonical one, leaves EmDash's own routes alone, and answers 404 on a host
 * that belongs to no site (production only).
 */
export function multisite(opts: MultisiteOptions = {}) {
	const cookieName = opts.cookieName ?? "ms_site";
	return async (context: MiddlewareContext, next: Next) => {
		if (SKIP.test(context.url.pathname)) return next();
		const sites = opts.sites ?? (await loadSites(context.locals, context.url.origin, opts.pluginId));
		if (!sites || !sites.all.length) return next();
		const { site, remember } = resolveSite(sites, context.url, context.cookies.get(cookieName)?.value, opts);
		if (!site) return new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store" } });
		const canonical = site.domains[0];
		if (!opts.dev && opts.canonicalRedirect !== false && canonical && context.url.host.toLowerCase() !== canonical.toLowerCase()) {
			const to = new URL(context.url);
			to.host = canonical;
			return new Response(null, { status: 301, headers: { Location: to.toString() } });
		}
		if (remember) context.cookies.set(cookieName, remember, { path: "/", sameSite: "lax", httpOnly: true, secure: context.url.protocol === "https:" });
		context.locals.site = site;
		const { locale } = localeFromPath(site, context.url.pathname);
		context.locals.locale = locale;
		const res = await next();
		// One path renders differently per host: caches must key on it.
		if (!res.headers.has("Vary")) res.headers.set("Vary", "Host");
		return res;
	};
}

// ── Pages ──────────────────────────────────────────────────────────────────

/** `where` for getEmDashCollection, keeping a page to the current site. */
export function siteWhere(site: SiteDefinition, extra: Record<string, unknown> = {}, taxonomy = "site"): Record<string, unknown> {
	return { ...extra, [taxonomy]: site.key };
}

/** True when an entry's site terms include this site. */
export function onSite(site: SiteDefinition, terms: Array<{ slug: string }>): boolean {
	return terms.some((t) => t.slug === site.key);
}

/**
 * The entry's data with this site's overrides on top, for the allowed
 * fields only, so an override can never change id, slug, status or SEO.
 */
export function withSiteOverrides<T extends Record<string, unknown>>(site: SiteDefinition, data: T, allowed: string[]): T {
	const all = data.site_overrides as Record<string, Record<string, unknown>> | null | undefined;
	const mine = all?.[site.key];
	if (!mine) return data;
	const out: Record<string, unknown> = { ...data };
	for (const f of allowed) if (mine[f] !== undefined && mine[f] !== null && mine[f] !== "") out[f] = mine[f];
	return out as T;
}

/** Canonical origin for a site. Local hosts get http. */
export function siteOrigin(site: SiteDefinition): string {
	const host = site.domains[0] ?? "";
	return `${/localhost(:\d+)?$|^127\.|^\[::1\]/.test(host) ? "http" : "https"}://${host}`;
}

export const siteUrl = (site: SiteDefinition, path: string) => `${siteOrigin(site)}${path.startsWith("/") ? path : `/${path}`}`;

/** Cache tags that name the site, so purging one site's pages never touches another's. */
export const cacheTags = (site: SiteDefinition, ...tags: string[]) => [`site:${site.key}`, ...tags.map((t) => `site:${site.key}:${t}`)];

/** `<link rel="alternate" hreflang>` entries for an entry that appears on several sites with different locales. */
export function alternates(sites: Sites, entrySiteKeys: string[], path: string) {
	return entrySiteKeys
		.map((k) => sites.byKey.get(k))
		.filter((x): x is SiteDefinition => !!x?.locale)
		.map((x) => ({ hreflang: x.locale!, href: siteUrl(x, path) }));
}

// ── Per-host sitemap and robots ────────────────────────────────────────────

/** XML for a list of absolute URLs on one site. */
export function sitemapXml(urls: Array<{ loc: string; lastmod?: string | Date | null }>): string {
	const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
	const items = urls
		.map((u) => {
			const lastmod = u.lastmod ? new Date(u.lastmod).toISOString().slice(0, 10) : null;
			return `<url><loc>${esc(u.loc)}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ""}</url>`;
		})
		.join("");
	return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${items}</urlset>`;
}

/** robots.txt for one site: its own sitemap, and anything extra you pass. */
export function robotsTxt(site: SiteDefinition, opts: { disallow?: string[]; extra?: string } = {}): string {
	const lines = ["User-agent: *", ...(opts.disallow ?? ["/_emdash/"]).map((d) => `Disallow: ${d}`), "", `Sitemap: ${siteUrl(site, "/sitemap.xml")}`];
	return `${lines.join("\n")}\n${opts.extra ?? ""}`;
}

// ── Languages ──────────────────────────────────────────────────────────────

const localesOf = (site: SiteDefinition) => (site.locales?.length ? site.locales : site.locale ? [site.locale] : []);
export const defaultLocale = (site: SiteDefinition) => localesOf(site)[0] ?? null;

/**
 * The language a path is in, and the path without its language prefix.
 * `/cy/places/x` → { locale: "cy", rest: "/places/x" }; an unprefixed path is
 * the site's default language.
 */
export function localeFromPath(site: SiteDefinition, pathname: string): { locale: string | null; rest: string; prefixed: boolean } {
	const locales = localesOf(site);
	const first = pathname.split("/")[1] ?? "";
	const match = locales.find((l) => l.toLowerCase() === first.toLowerCase());
	if (match) return { locale: match, rest: pathname.slice(first.length + 1) || "/", prefixed: true };
	return { locale: locales[0] ?? null, rest: pathname, prefixed: false };
}

/** A path in a language: prefixed unless it's the default language and the site doesn't prefix it. */
export function localisedPath(site: SiteDefinition, locale: string | null, path: string): string {
	const clean = path.startsWith("/") ? path : `/${path}`;
	if (!locale) return clean;
	if (locale === defaultLocale(site) && !site.prefixDefault) return clean;
	return `/${locale}${clean === "/" ? "" : clean}`;
}

/** The order to try languages in: the requested one, its fallbacks, then the site's default. */
export function localeChain(site: SiteDefinition, locale: string | null): string[] {
	const def = defaultLocale(site);
	const chain = [locale, ...(locale ? (site.fallbacks?.[locale] ?? []) : []), def].filter((l): l is string => !!l);
	return [...new Set(chain)];
}

/**
 * Fetch an entry in the best language this site has for it. Pass EmDash's
 * getEmDashEntry (or any fetcher taking a locale). `fellBack` tells the page
 * to say "This page isn't available in Welsh yet" and to set the right `lang`.
 *
 *   import { getEmDashEntry } from "emdash";
 *   const r = await entryInLocale((loc) => getEmDashEntry("listing", slug, { locale: loc }), site, Astro.locals.locale);
 */
export async function entryInLocale<E>(fetch: (locale: string) => Promise<{ entry: E | null }>, site: SiteDefinition, locale: string | null): Promise<{ entry: E | null; locale: string | null; fellBack: boolean }> {
	const chain = localeChain(site, locale);
	for (const [i, l] of chain.entries()) {
		const { entry } = await fetch(l);
		if (entry) return { entry, locale: l, fellBack: i > 0 };
	}
	return { entry: null, locale: null, fellBack: false };
}

/**
 * hreflang links for an entry across every site it's on and every language
 * each site has it in. `translations` comes from EmDash's getTranslations
 * (each with locale and slug); `pathFor` builds the path for a slug.
 */
export function alternatesFor(sites: Sites, entrySiteKeys: string[], translations: Array<{ locale: string | null; slug: string | null }>, pathFor: (slug: string) => string) {
	const out: Array<{ hreflang: string; href: string }> = [];
	for (const key of entrySiteKeys) {
		const site = sites.byKey.get(key);
		if (!site) continue;
		for (const tr of translations) {
			if (!tr.locale || !tr.slug || !localesOf(site).includes(tr.locale)) continue;
			out.push({ hreflang: tr.locale, href: siteUrl(site, localisedPath(site, tr.locale, pathFor(tr.slug))) });
		}
	}
	// One URL per language: the first site listed wins, so search engines see a single alternate.
	const seen = new Set<string>();
	return out.filter((a) => (seen.has(a.hreflang) ? false : (seen.add(a.hreflang), true)));
}
