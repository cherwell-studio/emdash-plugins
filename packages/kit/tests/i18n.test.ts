import { describe, expect, it } from "vitest";

import { localeOf, money, translator, when } from "../src/i18n";

describe("translator", () => {
	it("falls back from region to language to English, and fills placeholders", () => {
		const t = translator({ en: { hi: "Hello {name}", bye: "Bye" }, fr: { hi: "Bonjour {name}" } }, "fr-CA");
		expect(t("hi", { name: "Sam" })).toBe("Bonjour Sam");
		expect(t("bye")).toBe("Bye");
		expect(t("missing")).toBe("missing");
		expect(t("hi")).toBe("Bonjour {name}");
		expect(t("hi", { name: 0 })).toBe("Bonjour 0");
	});

	it("prefers an exact regional catalogue, matches case-insensitively, and defaults to English", () => {
		const cats = { en: { colour: "colour" }, "en-us": { colour: "color" } };
		expect(translator(cats, "en-US")("colour")).toBe("color");
		expect(translator(cats, "en-GB")("colour")).toBe("colour");
		expect(translator(cats)("colour")).toBe("colour");
		expect(translator(cats, null)("colour")).toBe("colour");
	});

	it("picks plural forms by the locale's rules", () => {
		const p = translator({ en: { clicks: "{n} click|{n} clicks" } }, "en-GB");
		expect([p("clicks", { n: 1 }), p("clicks", { n: 0 }), p("clicks", { n: 3 })]).toEqual(["1 click", "0 clicks", "3 clicks"]);
		// Six forms, by CLDR category: Arabic uses all of them.
		const ar = translator({ en: { n: "x" }, ar: { n: "zero|one|two|few|many|other" } }, "ar");
		expect([0, 1, 2, 3, 11, 100].map((n) => ar("n", { n }))).toEqual(["zero", "one", "two", "few", "many", "other"]);
		// Without a numeric n no form is picked.
		expect(p("clicks", { n: "1" })).toBe("1 click|1 clicks");
		expect(p("clicks")).toBe("{n} click|{n} clicks");
	});

	it("survives an invalid locale tag", () => {
		const t = translator({ en: { c: "{n} cat|{n} cats" } }, "not a locale!");
		expect(t("c", { n: 1 })).toBe("1 cat");
	});

	it("ignores inherited keys in catalogues and variables", () => {
		const t = translator({ en: { hi: "Hi {constructor} {toString}" } });
		expect(t("constructor")).toBe("constructor");
		expect(t("toString")).toBe("toString");
		expect(t("hi")).toBe("Hi {constructor} {toString}");
		expect(t("hi", { toString: "x" })).toBe("Hi {constructor} x");
	});
});

describe("localeOf", () => {
	it("reads the host's UI locale", () => {
		expect(localeOf({ ui: { locale: "fr" } })).toBe("fr");
		expect(localeOf({ ui: {} })).toBe("en");
		expect(localeOf({})).toBe("en");
		expect(localeOf(undefined)).toBe("en");
	});
});

describe("money", () => {
	it("formats minor units by currency and locale", () => {
		expect(money(1234, "GBP")).toBe("£12.34");
		expect(money(-50, "GBP")).toBe("-£0.50");
		expect(money(1234, "EUR", "fr-FR").replace(/\s/g, " ")).toBe("12,34 €");
		expect(money(1234, "USD", "en-US")).toBe("$12.34");
	});

	it("follows the currency's minor unit: none for yen, thousandths for dinars", () => {
		expect(money(1234, "JPY", "en-GB")).toBe("JP¥1,234");
		expect(money(1234, "KWD", "en-GB").replace(/\s/g, " ")).toBe("KWD 1.234");
	});

	it("falls back to plain text for an unknown currency code", () => {
		expect(money(1234, "notacode")).toBe("12.34 notacode");
	});
});

describe("when", () => {
	it("formats dates and timestamps", () => {
		expect(when("2026-03-01")).toBe("1 Mar 2026");
		expect(when("2026-03-01T14:05:00Z", "en-GB", "UTC")).toBe("1 Mar 2026, 14:05");
		expect(when("2026-03-01T14:05:00Z", "en-GB", "Europe/Paris")).toBe("1 Mar 2026, 15:05");
		expect(when("2026-03-01T14:05:00Z", "en-US", "UTC").replace(/\s/g, " ")).toBe("Mar 1, 2026, 2:05 PM");
	});

	it("shows a plain date as that calendar day whatever the time zone", () => {
		expect(when("2026-03-01", "en-GB", "America/Los_Angeles")).toBe("1 Mar 2026");
		expect(when("2026-03-01", "en-GB", "Pacific/Kiritimati")).toBe("1 Mar 2026");
	});

	it("returns nothing for nothing, and the raw value for junk", () => {
		expect(when(null)).toBe("");
		expect(when(undefined)).toBe("");
		expect(when("")).toBe("");
		expect(when("not-a-dateTsomething")).toBe("not-a-date somet");
		expect(when("2026-03-01T10:00:00Z", "en-GB", "Not/AZone")).toBe("2026-03-01 10:00");
	});
});
