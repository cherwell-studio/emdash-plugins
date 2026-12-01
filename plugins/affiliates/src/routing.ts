/**
 * Where a managed link sends one click: a destination for the visitor's country, else a split-test arm
 * chosen from the click's own ID, else the link's default destination. Pure: no cookie, no visitor ID and
 * nothing stored decides it, so the same click ID always lands on the same arm.
 */
import type { Link, Target, Variant } from "./model";

export const TAG = /^[a-z0-9][a-z0-9-]{0,29}$/;
export const MAX_TAGS = 10;
export const MAX_COUNTRIES = 50;
export const VARIANT_KEYS = ["a", "b", "c", "d"] as const;

/** Tags from a list or comma-separated text: lowercased, spaces as hyphens, invalid ones dropped, at most 10. */
export function tagsOf(v: unknown): string[] {
	const list = Array.isArray(v) ? v : String(v ?? "").split(/[,\n]/);
	const out: string[] = [];
	for (const x of list) {
		const t = String(x ?? "").trim().toLowerCase().replace(/\s+/g, "-");
		if (TAG.test(t) && !out.includes(t) && out.length < MAX_TAGS) out.push(t);
	}
	return out;
}

/** An ISO 3166 alpha-2 code, upper case (`UK` is taken as `GB`), or null. */
export function countryOf(v: unknown): string | null {
	const c = typeof v === "string" ? v.trim().toUpperCase() : "";
	if (!/^[A-Z]{2}$/.test(c) || c === "XX") return null;
	return c === "UK" ? "GB" : c;
}

/** `DE=https://…` lines (or `DE https://…`) into country → URL. Lines that can't be read are returned too. */
export function parseGeoText(text: string): { geo: Record<string, string>; problems: string[] } {
	const geo: Record<string, string> = {};
	const problems: string[] = [];
	for (const line of String(text ?? "").split("\n")) {
		const l = line.trim();
		if (!l) continue;
		const m = /^([A-Za-z]{2})\s*[=:\s]\s*(\S+)$/.exec(l);
		const c = m ? countryOf(m[1]) : null;
		if (!m || !c) problems.push(l.slice(0, 60));
		else geo[c] = m[2]!;
	}
	return { geo, problems };
}

/** `50 https://…` lines (the weight is optional, default 1) into split-test arms. */
export function parseVariantsText(text: string): { variants: Array<{ url: string; weight: number }>; problems: string[] } {
	const variants: Array<{ url: string; weight: number }> = [];
	const problems: string[] = [];
	for (const line of String(text ?? "").split("\n")) {
		const l = line.trim();
		if (!l) continue;
		const m = /^(?:(\d{1,3})%?\s+)?(\S+)$/.exec(l);
		if (!m) problems.push(l.slice(0, 60));
		else variants.push({ url: m[2]!, weight: m[1] ? Number(m[1]) : 1 });
	}
	return { variants, problems };
}

const ALPHABET = "abcdefghijklmnopqrstuvwxyz234567";

/** A number from the click ID's first four characters (20 random bits), for choosing an arm. */
export function bucketOf(click: string): number {
	let n = 0;
	for (const ch of click.slice(0, 4)) n = n * 32 + Math.max(0, ALPHABET.indexOf(ch));
	return n;
}

/** The arm a click ID lands on, in proportion to the weights. */
export function variantFor(click: string, variants: Variant[]): Variant {
	const total = variants.reduce((n, v) => n + Math.max(1, v.weight), 0);
	let x = bucketOf(click) % total;
	// x is below the total, so it falls within some arm by the last one.
	for (const v of variants.slice(0, -1)) {
		x -= Math.max(1, v.weight);
		if (x < 0) return v;
	}
	return variants[variants.length - 1]!;
}

export interface Chosen extends Target {
	/** `geo:DE`, `split2:b`, `default` (a geo link's other countries), or null for a plain link. */
	served: string | null;
}

/** Where this click goes. */
export function pickTarget(link: Pick<Link, "destination" | "programmeId" | "geo" | "split">, country: string | null, click: string): Chosen {
	const c = countryOf(country);
	const geo = link.geo && c ? link.geo[c] : undefined;
	if (geo) return { ...geo, served: `geo:${c}` };
	if (link.split?.variants.length) {
		const v = variantFor(click, link.split.variants);
		return { url: v.url, programmeId: v.programmeId, served: `split${link.split.id}:${v.key}` };
	}
	return { url: link.destination, programmeId: link.programmeId, served: link.geo && Object.keys(link.geo).length ? "default" : null };
}

/** For people: `DE`, `test 2, B` or `default`. */
export function servedLabel(served: string): string {
	if (served.startsWith("geo:")) return served.slice(4);
	const m = /^split(\d+):([a-d])$/.exec(served);
	if (m) return `test ${m[1]}, ${m[2]!.toUpperCase()}`;
	return served;
}
