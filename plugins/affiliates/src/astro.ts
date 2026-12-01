/**
 * Site side of Affiliates: mark links on render, show the disclosure, and
 * serve /go/.
 *
 *   // In a page or layout:
 *   import { affiliates } from "@cherwell/emdash-affiliates/astro";
 *   const aff = await affiliates(Astro);
 *   const { href, rel, attributes } = aff.decorate(entry.data.website, null, { placement: "hero" });
 *   <a href={href} rel={rel} {...attributes}>Book</a>
 *   const body = aff.decoratePortableText(entry.data.body, { placement: "inline" });   // rich text
 *   {aff.hasAffiliateLinks(entry.data) && <p class="disclosure">{aff.disclosure}</p>}
 *
 *   // src/pages/go/[...path].ts
 *   import { goRoute } from "@cherwell/emdash-affiliates/astro";
 *   export const { GET, HEAD } = goRoute({ key: import.meta.env.AFFILIATES_KEY });
 *
 * The config (active programmes' hosts and managed links) is read from the
 * plugin once a minute per Worker isolate, so marking links costs nothing
 * per render.
 *
 * Tracking stays cookie-free: a click carries its placement (`?pl=`) and,
 * with the optional `sourceScript`, the host that sent the visitor to the
 * page (`?ref=`); the /go/ route reads the page's UTM tags from its own
 * Referer. Nothing identifies the visitor, and neither parameter reaches
 * the merchant.
 */
import { type DecorateOptions, type Decorated, PLACEMENT_PARAM, type PublicConfig, hostOf, matcher, placementOf } from "./match";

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

	const decorate = (href: string | null | undefined, rel?: string | null, opts?: DecorateOptions): DecoratedLink => {
		const d = m.decorate(href ?? "", rel, opts);
		return { ...d, attributes: attributesOf(d) };
	};

	/**
	 * Portable Text: rewrite link mark hrefs and add rel, sponsored, programme, placement and the data
	 * attributes. Returns a new value; the stored entry is untouched.
	 */
	function decoratePortableText<T>(value: T, opts?: DecorateOptions): T {
		if (!Array.isArray(value)) return value;
		return value.map((block) => {
			if (!block || typeof block !== "object" || !Array.isArray((block as { markDefs?: unknown }).markDefs)) return block;
			const b = block as { markDefs: Array<Record<string, unknown>> };
			return { ...b, markDefs: b.markDefs.map((d) => (typeof d.href === "string" ? withDecoration(d, decorate(d.href, d.rel as string | undefined, opts)) : d)) };
		}) as T;
	}

	function withDecoration(def: Record<string, unknown>, d: DecoratedLink) {
		return d.isAffiliate ? { ...def, href: d.href, rel: d.rel, sponsored: true, programme: d.programme, placement: d.placement ?? null, attributes: d.attributes } : def;
	}

	return {
		/** `decorate(href, rel?, { placement? })`: the link as the site should render it, with `attributes` to spread on the `<a>`. */
		decorate,
		decoratePortableText,
		hasAffiliateLinks: (value: unknown) => m.hasAffiliateLinks(value),
		disclosure: config.disclosure,
		prefix: config.prefix,
		page,
		sourceScript,
	};
}

export interface DecoratedLink extends Decorated {
	/**
	 * Data attributes for the `<a>` of an affiliate link (empty for a plain one), so your own analytics
	 * script can send an event on a tracked click: `data-affiliate-programme` and, when given,
	 * `data-affiliate-placement`.
	 */
	attributes: Record<string, string>;
}

export function attributesOf(d: Decorated): Record<string, string> {
	if (!d.isAffiliate) return {};
	return { "data-affiliate-programme": d.programme ?? "", ...(d.placement ? { "data-affiliate-placement": d.placement } : {}) };
}

/**
 * Optional, first-party and cookie-free: on a tracked link's click, adds the host that sent the visitor to
 * this page (`ref`, never a path; `none` when there was none) and, when the link has no placement yet, the
 * `data-affiliate-placement` of its nearest marked ancestor (`pl`). Put it once in your layout:
 *
 *   <script is:inline set:html={aff.sourceScript} />
 *
 * Without it, a click from one of your pages counts as direct unless the page's URL has UTM tags.
 */
export const sourceScript = `(()=>{const f=e=>{const a=e.target instanceof Element?e.target.closest("a[data-affiliate-programme]"):null;if(!a)return;try{const u=new URL(a.href,location.href),q=u.searchParams;if(!q.has("ref")){let r="none";try{r=document.referrer?new URL(document.referrer).hostname:"none"}catch{}q.set("ref",r)}const p=a.closest("[data-affiliate-placement]")?.getAttribute("data-affiliate-placement");if(p&&/^[a-z0-9-]{1,40}$/.test(p)&&!q.has("${PLACEMENT_PARAM}"))q.set("${PLACEMENT_PARAM}",p);a.href=u.href}catch{}};addEventListener("pointerdown",f,true);addEventListener("click",f,true)})();`;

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

/**
 * The visitor's country, for a managed link's per-country destinations: Cloudflare's `request.cf.country`,
 * else its `CF-IPCountry` header (behind a Cloudflare proxy). Only the two-letter code is sent on; it picks
 * among the link's stored destinations and never supplies one.
 */
export function countryOf(req: Request): string | null {
	const cf = (req as Request & { cf?: { country?: unknown } }).cf;
	const raw = typeof cf?.country === "string" ? cf.country : req.headers.get("cf-ipcountry");
	const c = (raw ?? "").trim().toUpperCase();
	return /^[A-Z]{2}$/.test(c) && c !== "XX" ? c : null;
}

const UTM = ["source", "medium", "campaign"] as const;

/**
 * Where the click came from, from this request alone: the page (the Referer, when it's one of ours), the
 * link's placement (`pl`), the page's UTM tags (or the /go/ link's own), and the host that sent the visitor
 * to the page (`ref`, from `sourceScript`, or the Referer itself when another site links to /go/ directly).
 * Only the page's path and host names leave here: never a full referring URL.
 */
function where(ctx: Ctx) {
	const self = ctx.url.hostname.toLowerCase().replace(/^www\./, "");
	const q = ctx.url.searchParams;
	const header = ctx.request.headers.get("referer");
	const refHost = header ? hostOf(header) : null;
	const fromPage = refHost === self ? new URL(header!) : null;
	const out: Record<string, unknown> = { page: fromPage ? fromPage.pathname.slice(0, 300) : null };
	const placement = placementOf(q.get(PLACEMENT_PARAM));
	if (placement) out.placement = placement;
	const tags = (from: URLSearchParams) => Object.fromEntries(UTM.map((k) => [k, from.get(`utm_${k}`)?.slice(0, 300) ?? null]).filter(([, v]) => v));
	const utm = { ...(fromPage ? tags(fromPage.searchParams) : {}), ...tags(q) };
	if (Object.keys(utm).length) out.utm = utm;
	const hinted = (q.get("ref") ?? "").toLowerCase().replace(/^www\./, "");
	const sender = refHost && !fromPage ? refHost : /^[a-z0-9.-]{1,253}$/.test(hinted) && hinted !== "none" ? hinted : null;
	if (sender === self) out.internal = true;
	else if (sender) out.referrer = sender;
	return out;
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
		body.visitor = { human: human(ctx.request), ...where(ctx), country: countryOf(ctx.request), device: device(ctx.request) };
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
