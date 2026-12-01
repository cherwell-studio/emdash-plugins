import type { TagConfig } from "./config";

/**
 * Plausible's script tag for one page.
 *
 * Two kinds of snippet exist. A site added to Plausible since late 2025 gets
 * its own script, /js/pa-<id>.js, set up with `plausible.init({...})`; its
 * outbound-link and download tracking are switched on in Plausible's site
 * settings. Older sites use /js/script.js, with extensions named in the file
 * (script.file-downloads.outbound-links.js) and the domain in data-domain.
 */

export const PLAUSIBLE = "https://plausible.io";

/** The part of a page the tag needs. EmDash's PublicPageContext has all of it. */
export interface PageInfo {
	path: string;
	pageType?: string | null;
	content?: { collection: string } | null;
}

export type Fragment =
	| { kind: "external-script"; placement: "head"; src: string; async?: boolean; defer?: boolean; attributes?: Record<string, string>; key: string }
	| { kind: "inline-script"; placement: "head"; code: string; key: string };

const isPerSite = (path: string) => /\/pa-[A-Za-z0-9_-]+\.js$/.test(path);

/** Custom properties sent with each pageview: what kind of page it is. */
export function pageProps(page: PageInfo): Record<string, string> {
	const out: Record<string, string> = {};
	if (page.pageType) out.page_type = String(page.pageType).slice(0, 60);
	if (page.content?.collection) out.collection = String(page.content.collection).slice(0, 60);
	return out;
}

/** Whether a page is tracked at all. */
export function tracked(c: TagConfig, page: PageInfo): boolean {
	if (!c.domain) return false;
	const path = page.path || "/";
	return !c.skip.some((p) => path === p || path.startsWith(p.endsWith("/") ? p : `${p}/`));
}

/** The legacy script with the extensions the settings ask for, unless the file already names its own. */
function legacyFile(c: TagConfig, props: boolean): string {
	if (!/\/script\.js$/.test(c.scriptPath)) return c.scriptPath;
	const ext = [c.fileDownloads && "file-downloads", c.outbound && "outbound-links", props && "pageview-props"].filter(Boolean);
	return ext.length ? c.scriptPath.replace(/script\.js$/, `script.${ext.join(".")}.js`) : c.scriptPath;
}

/** JSON that can sit inside a <script> element: no "</script>" or "<!--" can be formed. */
const scriptJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c");

export function fragments(c: TagConfig, page: PageInfo): Fragment[] {
	if (!tracked(c, page)) return [];
	const base = c.proxyPath || PLAUSIBLE;
	const endpoint = c.proxyPath ? `${c.proxyPath}/api/event` : null;
	const props = c.pageProps ? pageProps(page) : {};
	const hasProps = Object.keys(props).length > 0;

	if (isPerSite(c.scriptPath)) {
		const options: Record<string, unknown> = {};
		if (endpoint) options.endpoint = endpoint;
		if (hasProps) options.customProperties = props;
		return [
			{ kind: "external-script", placement: "head", src: `${base}${c.scriptPath}`, async: true, key: "plausible" },
			{
				kind: "inline-script",
				placement: "head",
				key: "plausible-init",
				code: `window.plausible=window.plausible||function(){(plausible.q=plausible.q||[]).push(arguments)},plausible.init=plausible.init||function(i){plausible.o=i||{}};plausible.init(${scriptJson(options)})`,
			},
		];
	}

	const attributes: Record<string, string> = { "data-domain": c.domain };
	if (endpoint) attributes["data-api"] = endpoint;
	for (const [k, v] of Object.entries(props)) attributes[`event-${k}`] = v;
	return [{ kind: "external-script", placement: "head", src: `${base}${legacyFile(c, hasProps)}`, defer: true, attributes, key: "plausible" }];
}

const escAttr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The same tag as HTML, for a site whose plugin runs sandboxed (EmDash drops sandboxed page fragments). */
export function fragmentsHtml(list: Fragment[], nonce?: string): string {
	const n = nonce ? ` nonce="${escAttr(nonce)}"` : "";
	return list
		.map((f) => {
			if (f.kind === "inline-script") return `<script${n}>${f.code}</script>`;
			const attrs = Object.entries(f.attributes ?? {})
				.map(([k, v]) => ` ${k}="${escAttr(v)}"`)
				.join("");
			return `<script${f.async ? " async" : ""}${f.defer ? " defer" : ""}${n} src="${escAttr(f.src)}"${attrs}></script>`;
		})
		.join("");
}
