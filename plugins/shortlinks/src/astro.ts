/**
 * Site side of Short Links: the /s/<code> route.
 *
 *   // src/pages/s/[code].ts
 *   import { shortlinkRoute } from "@cherwell/emdash-shortlinks/astro";
 *   export const { GET, HEAD } = shortlinkRoute({ key: import.meta.env.SHORTLINKS_KEY });
 *
 * When one install serves several sites, pass the site so codes can be scoped per site:
 *   shortlinkRoute({ key, scope: (ctx) => ctx.locals.site?.key })
 *
 * EmDash won't let a plugin route redirect off-site, so this route asks the
 * plugin (in-process, with a server key) and redirects itself.
 */

interface RouteContext {
	params: Record<string, string | undefined>;
	request: Request;
	url: URL;
	locals: Record<string, unknown> & { emdash?: { handlePublicPluginApiRoute?: (id: string, method: string, path: string, req: Request) => Promise<{ data?: unknown }> } };
	clientAddress?: string;
}

export interface ShortlinkRouteOptions {
	/** The plugin's server key (same value as its "Server key" setting). */
	key: string | undefined;
	/** Site key for per-site codes, when one install serves several sites. */
	scope?: (ctx: RouteContext) => string | undefined | null;
	/** Where to go if the plugin can't be reached. */
	fallback?: string;
	/** Plugin id, if installed under another one. */
	pluginId?: string;
}

const BOT = /bot|crawl|spider|slurp|facebookexternalhit|whatsapp|slack|discord|telegram|twitter|linkedin|preview|embedly|headless|lighthouse|monitor|curl|wget|python-requests|go-http|scanner|safelinks|proofpoint|mimecast|barracuda/i;

function human(req: Request): boolean {
	const ua = req.headers.get("user-agent");
	const purpose = `${req.headers.get("sec-purpose") ?? ""}${req.headers.get("purpose") ?? ""}`.toLowerCase();
	return !!ua && !BOT.test(ua) && !purpose.includes("prefetch") && !purpose.includes("prerender");
}

/** Only redirect to http(s) URLs or same-site paths. */
function safeLocation(url: unknown, fallback: string): string {
	if (typeof url !== "string" || !url) return fallback;
	if (url.startsWith("/") && !url.startsWith("//")) return url;
	try {
		const u = new URL(url);
		return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : fallback;
	} catch {
		return fallback;
	}
}

export function shortlinkRoute(opts: ShortlinkRouteOptions) {
	const fallback = opts.fallback ?? "/";
	const pluginId = opts.pluginId ?? "shortlinks";
	const handler = async (ctx: RouteContext): Promise<Response> => {
		const code = (ctx.params.code ?? "").toLowerCase();
		const call = ctx.locals.emdash?.handlePublicPluginApiRoute;
		let location = fallback;
		let status = "missing";
		if (opts.key && call && /^[a-z0-9][a-z0-9-]{2,31}$/.test(code)) {
			const url = new URL(ctx.request.url);
			url.pathname = `/_emdash/api/plugins/${pluginId}/resolve`;
			url.search = "";
			const cf = (ctx.request as Request & { cf?: { country?: string } }).cf;
			const body = {
				code,
				scope: opts.scope?.(ctx) ?? "",
				query: ctx.url.search.slice(1),
				method: ctx.request.method,
				visitor: {
					userAgent: ctx.request.headers.get("user-agent"),
					ip: ctx.clientAddress ?? ctx.request.headers.get("cf-connecting-ip"),
					referer: ctx.request.headers.get("referer"),
					country: cf?.country ?? ctx.request.headers.get("cf-ipcountry"),
					human: human(ctx.request),
				},
			};
			try {
				const res = await call(pluginId, "POST", "resolve", new Request(url, { method: "POST", headers: { "content-type": "application/json", "x-server-key": opts.key }, body: JSON.stringify(body) }));
				const data = res?.data as { status?: string; url?: string; entry?: boolean } | undefined;
				status = data?.status ?? "missing";
				let target = safeLocation(data?.url, fallback);
				// An entry's address comes from the core site URL; serve it on this host instead.
				if (data?.entry && /^https?:/.test(target)) {
					const t = new URL(target);
					target = `${t.pathname}${t.search}${t.hash}`;
				}
				location = target;
			} catch {
				location = fallback;
			}
		}
		return new Response(null, {
			status: 302,
			headers: { Location: location, "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow", "X-Shortlink": status },
		});
	};
	return { GET: handler, HEAD: handler };
}
