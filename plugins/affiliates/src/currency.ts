/**
 * Reporting currency: totals converted into one currency at rates the site owner enters by hand. Pure, and
 * never a network lookup. Original-currency totals stay the record; a converted total is a convenience,
 * always shown with its rates and their date.
 */

export interface Rates {
	/** The currency totals are converted into. */
	currency: string;
	/** Units of `currency` per one unit of each code. The reporting currency itself is 1. */
	rates: Record<string, number>;
	/** The date the rates are from, as entered (may be empty). */
	date: string;
	/** Lines or keys that couldn't be read, for the admin to fix. */
	problems: string[];
}

const CODE = /^[A-Z]{3}$/;

/**
 * The `exchangeRates` setting: `CODE=rate` lines (or separated by commas or semicolons), or a JSON object
 * `{ "EUR": 0.85 }`. A rate is how many units of the reporting currency one unit of CODE is worth. Rates
 * must be positive and finite; anything else is listed in `problems` and left out.
 */
export function parseRates(currency: string, text: string, date = ""): Rates | null {
	const target = String(currency ?? "").trim().toUpperCase();
	if (!CODE.test(target)) return null;
	const out: Rates = { currency: target, rates: { [target]: 1 }, date: String(date ?? "").trim(), problems: [] };
	const raw = String(text ?? "").trim();
	let pairs: Array<[string, unknown]> = [];
	if (raw.startsWith("{")) {
		try {
			// Starts with "{", so it parses to an object or not at all.
			pairs = Object.entries(JSON.parse(raw) as Record<string, unknown>);
		} catch {
			out.problems.push("The JSON can't be read");
		}
	} else {
		for (const line of raw.split(/[\n,;]/)) {
			const l = line.trim();
			if (!l) continue;
			const [k, v] = l.split(/[=:]/).map((x) => x.trim());
			if (v === undefined) out.problems.push(l.slice(0, 40));
			else pairs.push([k ?? "", v]);
		}
	}
	for (const [k, v] of pairs) {
		const code = k.trim().toUpperCase();
		const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v.trim()) : Number.NaN;
		if (!CODE.test(code) || !Number.isFinite(n) || n <= 0 || n > 1e6) {
			out.problems.push(`${k}`.slice(0, 40));
			continue;
		}
		if (code !== target) out.rates[code] = n;
	}
	return out;
}

/** A per-currency amount (minor units) in the reporting currency; `missing` lists currencies without a rate. */
export function convert(amounts: Record<string, number>, r: Rates): { amount: number; missing: string[] } {
	let amount = 0;
	const missing: string[] = [];
	for (const [cur, minor] of Object.entries(amounts)) {
		if (!minor) continue;
		const rate = r.rates[cur];
		if (rate === undefined) missing.push(cur);
		else amount += minor * rate;
	}
	return { amount: Math.round(amount), missing: missing.sort() };
}
