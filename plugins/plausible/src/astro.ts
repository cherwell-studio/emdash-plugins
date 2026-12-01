/**
 * Site side of Plausible Analytics.
 *
 * The proxy: Plausible's script and event endpoint on your own domain, so
 * ad blockers' lists of third-party hosts don't drop your visitors.
 *
 *   // src/pages/p/[...path].ts   (the path matches the plugin's "proxyPath" setting, /p by default)
 *   import { plausibleProxy } from "@cherwell/emdash-plausible/astro";
 *   export const prerender = false;
 *   export const { GET, HEAD, POST } = plausibleProxy();
 *
 * It answers two things only: GET <proxy>/js/<file>.js (Plausible's script,
 * cached for six hours) and POST <proxy>/api/event (passed on with the
 * visitor's IP address and user agent, which Plausible needs to count unique
 * visitors; it doesn't store either).
 *
 * The tag: the plugin adds it to every page when it runs in-process
 * (`plugins: [plausible]`). EmDash drops page fragments from sandboxed
 * plugins, so a sandboxed install draws it in the layout with `plausibleTag`.
 */
import { type PageInfo, PLAUSIBLE, fragments, fragmentsHtml } from "./tag";
import { SCRIPT_PATH, SETTINGS, tagConfig } from "./config";

interface RouteContext {
	params: Record<string, string | undefined>;
	request: Request;
	clientAddress?: string;
}

export interface PlausibleProxyOptions {
	/** Plausible's address, for a self-hosted Plausible CE. Default https://plausible.io. */
	host?: string;
	/** Seconds browsers and the CDN may keep the script. Default 21600 (six hours). */
	scriptMaxAge?: number;
	/** For tests. */
	fetch?: typeof fetch;
}

/** An event is a few hundred bytes; anything far larger isn't one. */
const MAX_EVENT = 8 * 1024;

const text = (status: number, body = "") => new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });

function clientIp(ctx: RouteContext): string | null {
	try {
		if (ctx.clientAddress) return ctx.clientAddress;
	} catch {
		// Astro throws on clientAddress when the adapter doesn't provide it.
	}
	return ctx.request.headers.get("cf-connecting-ip") ?? ctx.request.headers.get("x-real-ip");
}

export function plausibleProxy(opts: PlausibleProxyOptions = {}) {
	const host = (opts.host ?? PLAUSIBLE).replace(/\/+$/, "");
	const maxAge = Math.max(0, Math.floor(opts.scriptMaxAge ?? 21600));
	const go = opts.fetch ?? fetch;

	const script = async (ctx: RouteContext): Promise<Response> => {
		const path = `/${ctx.params.path ?? ""}`;
		if (!SCRIPT_PATH.test(path)) return text(404);
		try {
			const res = await go(`${host}${path}`, { headers: { accept: "application/javascript" } });
			if (!res.ok) return text(res.status === 404 ? 404 : 502);
			const body = ctx.request.method === "HEAD" ? null : await res.arrayBuffer();
			return new Response(body, {
				status: 200,
				headers: { "content-type": "application/javascript; charset=utf-8", "cache-control": `public, max-age=${maxAge}`, "x-content-type-options": "nosniff" },
			});
		} catch {
			return text(502);
		}
	};

	const event = async (ctx: RouteContext): Promise<Response> => {
		if ((ctx.params.path ?? "") !== "api/event") return text(404);
		const body = await ctx.request.text();
		if (!body || body.length > MAX_EVENT) return text(400);
		const headers: Record<string, string> = { "content-type": ctx.request.headers.get("content-type") ?? "application/json" };
		const ua = ctx.request.headers.get("user-agent");
		if (ua) headers["user-agent"] = ua.slice(0, 500);
		const ip = clientIp(ctx);
		if (ip) headers["x-forwarded-for"] = ip;
		try {
			const res = await go(`${host}/api/event`, { method: "POST", headers, body });
			return text(res.status, await res.text());
		} catch {
			return text(502);
		}
	};

	return { GET: script, HEAD: script, POST: event };
}

export interface PlausibleTagOptions {
	/** The plugin's settings, or the same values from your own config. */
	domain: string;
	scriptPath?: string;
	proxyPath?: string;
	skipPaths?: string;
	pageProps?: boolean;
	outbound?: boolean;
	fileDownloads?: boolean;
	/** The Content Security Policy nonce, if the site uses one. */
	nonce?: string;
}

/**
 * The same tag the plugin adds, as HTML, for a layout's <head> when the plugin
 * runs sandboxed: `<Fragment set:html={plausibleTag(opts, { path: Astro.url.pathname })} />`.
 */
export function plausibleTag(opts: PlausibleTagOptions, page: PageInfo): string {
	const c = tagConfig({ ...SETTINGS, ...Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined)) } as typeof SETTINGS);
	return fragmentsHtml(fragments(c, page), opts.nonce);
}

export type { PageInfo };
