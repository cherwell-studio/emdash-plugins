/**
 * The plugin's settings and the cleaned tag configuration. Plain code with no
 * imports, so the site helper (src/astro.ts) can share it.
 */

/** "a, b ,c" → ["a","b","c"] */
const list = (s: unknown): string[] =>
	String(s ?? "")
		.split(",")
		.map((x) => x.trim())
		.filter(Boolean);

export const SETTINGS = {
	domain: "",
	tracking: "script",
	scriptPath: "/js/script.js",
	proxyPath: "/p",
	skipPaths: "/_emdash",
	pageProps: true,
	outbound: true,
	fileDownloads: true,
	apiKey: "",
	cacheMinutes: 15,
	dashboardUrl: "",
};

export type Settings = typeof SETTINGS;

/** The settings a page needs to draw the tag, cleaned so nothing odd reaches the HTML. */
export interface TagConfig {
	domain: string;
	scriptPath: string;
	proxyPath: string;
	skip: string[];
	pageProps: boolean;
	outbound: boolean;
	fileDownloads: boolean;
}

/** A Plausible script file: /js/<name>.js, nothing else. */
export const SCRIPT_PATH = /^\/js\/[A-Za-z0-9._-]{1,120}\.js$/;
/** A same-site path for the proxy: /seg/seg, letters, numbers, - and _ only. */
const PROXY_PATH = /^(\/[A-Za-z0-9_-]{1,40}){1,4}$/;

/** "https://www.Example.com/" → "www.example.com". Plausible's site id is the bare host. */
export function cleanDomain(raw: unknown): string {
	const s = String(raw ?? "")
		.trim()
		.toLowerCase()
		.replace(/^https?:\/\//, "")
		.replace(/\/.*$/, "");
	return /^[a-z0-9.-]{1,253}$/.test(s) && s.includes(".") ? s : "";
}

export function tagConfig(s: Settings): TagConfig {
	const proxy = String(s.proxyPath ?? "")
		.trim()
		.replace(/\/+$/, "");
	return {
		domain: cleanDomain(s.domain),
		scriptPath: SCRIPT_PATH.test(s.scriptPath) ? s.scriptPath : SETTINGS.scriptPath,
		proxyPath: PROXY_PATH.test(proxy) ? proxy : "",
		skip: list(s.skipPaths).filter((p) => p.startsWith("/")),
		pageProps: s.pageProps,
		outbound: s.outbound,
		fileDownloads: s.fileDownloads,
	};
}
