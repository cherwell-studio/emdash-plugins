/**
 * Message catalogues. Each plugin defines `{ en: {...}, fr: {...} }`; English
 * is complete and the fallback. `{name}` placeholders are filled from vars.
 * The admin locale comes from `routeCtx.ui.locale` (host-attested).
 */

export type Catalogue = Record<string, string>;
export type Catalogues = { en: Catalogue } & Record<string, Catalogue>;

/**
 * Plurals: a key whose value is `"{n} click|{n} clicks"` picks by
 * Intl.PluralRules for the locale: one|other, or zero|one|two|few|many|other
 * when six forms are given. The count is the `n` variable.
 */
const FORMS = ["zero", "one", "two", "few", "many", "other"] as const;

export function translator(catalogues: Catalogues, locale?: string | null) {
	const lang = (locale ?? "en").toLowerCase();
	const chain = [catalogues[lang], catalogues[lang.split("-")[0]!], catalogues.en].filter(Boolean) as Catalogue[];
	let rules: Intl.PluralRules;
	try {
		rules = new Intl.PluralRules(lang);
	} catch {
		rules = new Intl.PluralRules("en");
	}
	return (key: string, vars: Record<string, string | number> = {}): string => {
		// Own keys only: "constructor" or "toString" must not find Object.prototype's.
		let template = chain.find((c) => Object.hasOwn(c, key) && typeof c[key] === "string")?.[key] ?? key;
		if (template.includes("|") && typeof vars.n === "number") {
			const forms = template.split("|");
			const rule = rules.select(vars.n);
			template = forms.length === 6 ? forms[FORMS.indexOf(rule)]! : rule === "one" ? forms[0]! : forms[forms.length - 1]!;
		}
		return template.replace(/\{(\w+)\}/g, (_, k: string) => (Object.hasOwn(vars, k) ? String(vars[k]) : `{${k}}`));
	};
}

export type T = ReturnType<typeof translator>;

/** The locale a route was called with, when the host says. */
export function localeOf(routeCtx: { ui?: { locale?: string } } | undefined): string {
	return routeCtx?.ui?.locale ?? "en";
}

/**
 * Format money from minor units, by currency and locale. Minor units follow the currency (ISO 4217): pence
 * and cents are hundredths, yen have none, dinars are thousandths.
 */
export function money(minor: number, currency: string, locale = "en-GB"): string {
	try {
		const format = new Intl.NumberFormat(locale, { style: "currency", currency });
		// A currency format always resolves its fraction digits.
		const digits = format.resolvedOptions().maximumFractionDigits!;
		return format.format(minor / 10 ** digits);
	} catch {
		return `${(minor / 100).toFixed(2)} ${currency}`;
	}
}

/**
 * A date (`YYYY-MM-DD`) or timestamp for people. A plain date is a calendar day, so it's shown as that day
 * whatever the runtime's time zone; a timestamp is shown in `timeZone` (default: the runtime's, which is UTC
 * in a Worker).
 */
export function when(iso: string | null | undefined, locale = "en-GB", timeZone?: string): string {
	if (!iso) return "";
	try {
		const dateOnly = iso.length <= 10;
		const zone = dateOnly ? "UTC" : timeZone;
		return new Intl.DateTimeFormat(locale, { dateStyle: "medium", ...(dateOnly ? {} : { timeStyle: "short" }), ...(zone ? { timeZone: zone } : {}) }).format(new Date(iso));
	} catch {
		return iso.slice(0, 16).replace("T", " ");
	}
}
