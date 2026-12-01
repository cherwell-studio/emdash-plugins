/**
 * Site side of Affiliates: mark links on render, show the disclosure, and
 * serve /go/.
 *
 *   // In a page or layout:
 *   import { affiliates } from "@cherwell/emdash-affiliates/astro";
 *   const aff = await affiliates(Astro);
 *   const { href, rel } = aff.decorate(entry.data.website);   // link fields
 *   const body = aff.decoratePortableText(entry.data.body);   // rich text
 *   {aff.hasAffiliateLinks(entry.data) && <p class="disclosure">{aff.disclosure}</p>}
 *
 *   // src/pages/go/[...path].ts
 *   import { goRoute } from "@cherwell/emdash-affiliates/astro";
 *   export const { GET, HEAD } = goRoute({ key: import.meta.env.AFFILIATES_KEY });
 *
 * The config (active programmes' hosts and managed links) is read from the
 * plugin once a minute per Worker isolate, so marking links costs nothing
 * per render.
 */
import { type Decorated, type PublicConfig, hostOf, matcher } from "./match";

type Call = (id: string, method: string, path: string, req: Request) => Promise<unknown>;
interface Ctx {
	request: Request;
	url: URL;
	params?: Record<string, string | undefined>;
	locals: Record<string, unknown> & { emdash?: { handlePublicPluginApiRoute?: Call } };
}

const EMPTY: PublicConfig = { programmes: [], links: [], prefix: "/go/", disclosure: "" };
let cache: { at: number; config: PublicConfig } | null = null;

async function loadConfig(ctx: Ctx, pluginId: string): Promise<PublicConfig> {
	if (cache && Date.now() - cache.at < (cache.config.programmes.length ? 60_000 : 5_000)) return cache.config;
	const fn = ctx.locals.emdash?.handlePublicPluginApiRoute;
	if (!fn) return EMPTY;
	try {
		const url = new URL(ctx.request.url);
		url.pathname = `/_emdash/api/plugins/${pluginId}/config`;
		url.search = "";
		const res = (await fn(pluginId, "GET", "/config", new Request(url))) as { data?: { ok?: boolean; config?: PublicConfig } };
		const config = res?.data?.ok && res.data.config ? res.data.config : EMPTY;
		cache = { at: Date.now(), config };
		return config;
	} catch {
		return cache?.config ?? EMPTY;
	}
}

export interface AffiliatesOptions {
	pluginId?: string;
	/** Your own hosts, so /go/ links written as absolute URLs are recognised. Defaults to the request's host. */
	hosts?: string[];
}

export async function affiliates(ctx: Ctx, opts: AffiliatesOptions = {}) {
	const config = await loadConfig(ctx, opts.pluginId ?? "affiliates");
	const m = matcher(config, opts.hosts ?? [ctx.url.hostname]);
	const page = ctx.url.pathname;

	/** Portable Text: rewrite link mark hrefs and add rel. Returns a new value; the stored entry is untouched. */
	function decoratePortableText<T>(value: T): T {
		if (!Array.isArray(value)) return value;
		return value.map((block) => {
			if (!block || typeof block !== "object" || !Array.isArray((block as { markDefs?: unknown }).markDefs)) return block;
			const b = block as { markDefs: Array<Record<string, unknown>> };
			return { ...b, markDefs: b.markDefs.map((d) => (typeof d.href === "string" ? withDecoration(d, m.decorate(d.href, d.rel as string | undefined)) : d)) };
		}) as T;
	}

	function withDecoration(def: Record<string, unknown>, d: Decorated) {
		return d.isAffiliate ? { ...def, href: d.href, rel: d.rel, sponsored: true, programme: d.programme } : def;
	}

	return {
		decorate: (href: string | null | undefined, rel?: string | null): Decorated => m.decorate(href ?? "", rel),
		decoratePortableText,
		hasAffiliateLinks: (value: unknown) => m.hasAffiliateLinks(value),
		disclosure: config.disclosure,
		prefix: config.prefix,
		page,
	};
}

// ── The /go/ route ─────────────────────────────────────────────────────────

const BOT = /bot|crawl|spider|slurp|facebookexternalhit|whatsapp|slack|discord|telegram|twitter|linkedin|preview|embedly|headless|lighthouse|monitor|curl|wget|python-requests|go-http|scanner|safelinks|proofpoint|mimecast|barracuda/i;

function human(req: Request): boolean {
	const ua = req.headers.get("user-agent");
	const purpose = `${req.headers.get("sec-purpose") ?? ""}${req.headers.get("purpose") ?? ""}`.toLowerCase();
	return req.method === "GET" && !!ua && !BOT.test(ua) && !purpose.includes("prefetch") && !purpose.includes("prerender");
}

function device(req: Request): "mobile" | "tablet" | "desktop" | null {
	const ua = req.headers.get("user-agent") ?? "";
	if (!ua) return null;
	if (/ipad|tablet/i.test(ua)) return "tablet";
	return /mobile|android|iphone/i.test(ua) ? "mobile" : "desktop";
}

export interface GoRouteOptions {
	/** The plugin's server key (its "Server key" setting). */
	key: string | undefined;
	pluginId?: string;
}

/**
 * /go/<slug> and /go/u?to=<url>. Answers 302 to the network's tracked link
 * (or the merchant, untracked, for a retired link or paused programme), and
 * 404 for anything the plugin doesn't recognise, so it is never an open
 * redirect. Mount it at src/pages/go/[...path].ts.
 */
export function goRoute(opts: GoRouteOptions) {
	const pluginId = opts.pluginId ?? "affiliates";
	const notFound = () => new Response("Not found", { status: 404, headers: { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
	const handler = async (ctx: Ctx): Promise<Response> => {
		const fn = ctx.locals.emdash?.handlePublicPluginApiRoute;
		if (!opts.key || !fn) return notFound();
		const path = (ctx.params?.path ?? "").replace(/\/$/, "").toLowerCase();
		const body: Record<string, unknown> = {};
		if (path === "u") body.to = ctx.url.searchParams.get("to") ?? "";
		else if (/^[a-z0-9][a-z0-9-]{1,60}$/.test(path)) body.slug = path;
		else return notFound();
		const ref = ctx.request.headers.get("referer");
		const own = ref && hostOf(ref) === ctx.url.hostname.replace(/^www\./, "") ? new URL(ref).pathname.slice(0, 300) : null;
		const cf = (ctx.request as Request & { cf?: { country?: string } }).cf;
		body.visitor = { human: human(ctx.request), page: own, country: cf?.country ?? null, device: device(ctx.request) };
		const url = new URL(ctx.request.url);
		url.pathname = `/_emdash/api/plugins/${pluginId}/click`;
		url.search = "";
		let location: string | null = null;
		try {
			const res = (await fn(pluginId, "POST", "/click", new Request(url, { method: "POST", headers: { "content-type": "application/json", "x-server-key": opts.key }, body: JSON.stringify(body) }))) as { data?: { ok?: boolean; url?: string } };
			const u = res?.data?.ok ? res.data.url : null;
			if (u && /^https?:\/\//i.test(u)) location = u;
		} catch {
			location = null;
		}
		if (!location) return notFound();
		return new Response(null, { status: 302, headers: { Location: location, "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "Referrer-Policy": "no-referrer-when-downgrade" } });
	};
	return { GET: handler, HEAD: handler };
}
