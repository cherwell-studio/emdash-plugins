import { describe, expect, it } from "vitest";

import { NETWORKS, SettingsError, buildLink, canMove, currencyOf, networkKeys, parseWhen, pick, statusOf, toMinor, validHost } from "../../src/networks";

const d = new URL("https://www.example-merchant.com/hotel/a?x=1");
const click = "abcdefghijklmnop";
const build = (network: string, account: Record<string, string> = {}, programme: Record<string, string> = {}) => buildLink(network, { destination: d, click, account, programme });

describe("tracked links", () => {
	it("puts the click id where each network expects it", () => {
		expect(build("awin", { publisher_id: "5" }, { advertiser_id: "9" }).searchParams.get("clickref")).toBe(click);
		const impact = build("impact", { media_partner_id: "11" }, { tracking_domain: "Brand.SJV.io", ad_id: "22", campaign_id: "33" });
		expect(impact.toString()).toMatch(/^https:\/\/brand\.sjv\.io\/c\/11\/22\/33\?subId1=abcdefghijklmnop&u=/);
		expect(build("cj", { website_id: " 100 " }, { ad_id: "200", tracking_domain: "www.jdoqocy.com" }).toString()).toMatch(/^https:\/\/www\.jdoqocy\.com\/click-100-200\?sid=/);
		expect(build("partnerize", {}, { camref: "1101l3" }).pathname).toContain(`/pubref:${click}/destination:`);
		expect(build("booking", { aid: "123" }).searchParams.get("label")).toBe(click);
		expect(build("getyourguide", { partner_id: "P" }).searchParams.get("cmp")).toBe(click);
		const viator = build("viator", { pid: "P1", mcid: "M1" });
		expect([viator.searchParams.get("campaign"), viator.searchParams.get("medium")]).toEqual([click, "link"]);
		expect(build("tiqets", { partner: "t1" }).searchParams.get("tq_click_id")).toBe(click);
		expect(build("tracked").toString()).toBe(d.toString());
		expect(build("direct").searchParams.get("ref")).toBe(click);
		expect(build("direct", {}, { click_param: "sub" }).searchParams.get("sub")).toBe(click);
		const tpl = build("direct", {}, { template: "https://partner.example/out?to={url}&c={click}" });
		expect(tpl.searchParams.get("to")).toBe(d.toString());
		expect(tpl.searchParams.get("c")).toBe(click);
	});

	it("names the first missing or unusable setting", () => {
		const err = (fn: () => unknown) => {
			try {
				fn();
			} catch (e) {
				expect(e).toBeInstanceOf(SettingsError);
				return (e as Error).message;
			}
			return null;
		};
		expect(err(() => build("nope"))).toBe("network");
		expect(err(() => build("awin", { publisher_id: "1" }))).toBe("programme.advertiser_id");
		expect(err(() => build("awin", { publisher_id: " " }, { advertiser_id: "1" }))).toBe("account.publisher_id");
		expect(err(() => build("cj", { website_id: "1" }, { ad_id: "2", tracking_domain: "bad host" }))).toBe("tracking_domain");
		expect(err(() => build("partnerize", {}, { camref: "a/b" }))).toBe("camref");
		expect(err(() => build("direct", {}, { template: "http://x.example/{url}{click}" }))).toBe("template");
		expect(err(() => build("direct", {}, { template: "https://x.example/{url}" }))).toBe("template");
		expect(err(() => buildLink("tracked", { destination: new URL("ftp://files.example/x"), click, account: {}, programme: {} }))).toBe("protocol");
	});

	it("knows every network", () => {
		expect(networkKeys).toEqual(Object.keys(NETWORKS));
		expect(validHost("booking.com")).toBe(true);
		expect(validHost("localhost")).toBe(false);
		expect(validHost("a..b")).toBe(false);
	});
});

describe("reading reports", () => {
	it("maps status words, network codes first", () => {
		expect(statusOf("awin", "2")).toBe("declined");
		expect(statusOf("booking", "No-show")).toBe("declined");
		expect(statusOf("viator", "Travelled")).toBe("approved");
		expect(statusOf("tiqets", "used")).toBe("approved");
		expect(statusOf("impact", "REVERSED")).toBe("declined");
		expect(statusOf("impact", "paid")).toBe("paid");
		expect(statusOf("impact", null)).toBe("pending");
		expect(statusOf("unknown", "approved")).toBe("approved");
	});

	it("only moves statuses forward", () => {
		expect(canMove("pending", "pending")).toBe(true);
		expect(canMove("approved", "paid")).toBe(true);
		expect(canMove("paid", "approved")).toBe(false);
		expect(canMove("declined", "approved")).toBe(false);
		expect(canMove("pending", "declined")).toBe(true);
	});

	it("picks a column by any of its headings", () => {
		expect(pick({ "Transaction_ID": "T1" }, ["transaction id"])).toBe("T1");
		expect(pick({ "commission-amount": "" , commission: "3" }, ["commission amount", "commission"])).toBe("3");
		expect(pick({}, ["x"])).toBeNull();
	});

	it("reads money in the formats exports use", () => {
		expect(toMinor(null)).toBeNull();
		expect(toMinor("")).toBeNull();
		expect(toMinor("-")).toBeNull();
		expect(toMinor("12")).toBe(1200);
		expect(toMinor("12.5")).toBe(1250);
		expect(toMinor("€ 1.234,5")).toBe(123450);
		expect(toMinor("1,234")).toBe(123400);
		expect(toMinor("1,5")).toBe(150);
		expect(toMinor("1.234.567")).toBe(123456700);
		expect(toMinor("3.20-")).toBe(-320);
		expect(toMinor("12.00 EUR")).toBe(1200);
		expect(toMinor("1.2349")).toBe(123);
	});

	it("reads currencies", () => {
		expect(currencyOf(" eur ")).toBe("EUR");
		expect(currencyOf("$")).toBe("USD");
		expect(currencyOf("pounds")).toBeNull();
		expect(currencyOf(null)).toBeNull();
	});

	it("reads dates as UTC, slash dates in the configured order", () => {
		expect(parseWhen("2026-11-02")).toBe("2026-11-02T00:00:00.000Z");
		expect(parseWhen("2026-11-02 14:30")).toBe("2026-11-02T14:30:00.000Z");
		expect(parseWhen("2026-11-02T14:30:00+01:00")).toBe("2026-11-02T13:30:00.000Z");
		expect(parseWhen("02/11/2026")).toBe("2026-02-11T00:00:00.000Z");
		expect(parseWhen("02/11/2026 09:05:07", "dmy")).toBe("2026-11-02T09:05:07.000Z");
		expect(parseWhen("31.12.2026", "dmy")).toBe("2026-12-31T00:00:00.000Z");
		expect(parseWhen("31/12/2026", "mdy")).toBeNull();
		expect(parseWhen("not a date")).toBeNull();
		expect(parseWhen("  ")).toBeNull();
		expect(parseWhen(undefined)).toBeNull();
	});
});
