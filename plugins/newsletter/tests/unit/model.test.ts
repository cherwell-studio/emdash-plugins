import { createTestContext } from "@cherwell/emdash-kit/testing";
import { describe, expect, it } from "vitest";

import { SETTINGS, network, oneLine, originFor, parseSendAt, settings, validTimeZone } from "../../src/model";

const dir = new URL("../..", import.meta.url).pathname;
const load = (values: Record<string, unknown>) => settings(createTestContext({ dir, settings: values }).ctx);

describe("settings", () => {
	it("default to the manifest's values", async () => {
		expect(await load({})).toEqual(SETTINGS);
	});

	it("keep numbers within the manifest's ranges", async () => {
		const s = await load({ batchSize: 9999, softBounceLimit: 0, pendingDays: 500, confirmDays: 0, signupsPerIp: -5, auditDays: 1, callBudget: 50 });
		expect(s).toMatchObject({ batchSize: 500, softBounceLimit: 1, pendingDays: 90, confirmDays: 1, signupsPerIp: 1, auditDays: 30, callBudget: 50 });
		expect((await load({ batchSize: 2.7 })).batchSize).toBe(2);
	});

	it("keep paths on the site", async () => {
		expect(await load({ confirmPath: "join/confirm", managePath: "//evil.example/x", thanksPath: "/\\evil.example" })).toMatchObject({ confirmPath: "/join/confirm", managePath: "/newsletter/manage", thanksPath: "/newsletter/thanks" });
		expect((await load({ thanksPath: "   " })).thanksPath).toBe("/newsletter/thanks");
	});

	it("drop an unusable reply-to and time zone, and keep names and subjects to one line", async () => {
		const s = await load({ replyTo: "x@y.example\r\nBcc: z@example.net", timeZone: "Mars/Olympus", senderName: "A\nB", postalAddress: "1 High St\n\nTown", confirmSubject: "Hi\r\nthere", unsubscribeText: "\n", digestSubject: " " });
		expect(s).toMatchObject({ replyTo: "", timeZone: "UTC", senderName: "A B", postalAddress: "1 High St Town", confirmSubject: "Hi there", unsubscribeText: SETTINGS.unsubscribeText, digestSubject: SETTINGS.digestSubject });
		expect((await load({ replyTo: " news@example.com ", timeZone: "Europe/London" })).replyTo).toBe("news@example.com");
	});
});

describe("helpers", () => {
	it("shorten network addresses", () => {
		expect(network(null)).toBeNull();
		expect(network("203.0.113.9")).toBe("203.0.113.0");
		expect(network("2001:db8:a:b:c:d:e:f")).toBe("2001:db8:a:b::");
	});

	it("pick an allowed origin for links", () => {
		const { ctx } = createTestContext({ dir, site: { url: "https://example.com/" } });
		const s = { ...SETTINGS, publicOrigins: "south.example" };
		expect(originFor(ctx, s)).toBe("https://example.com");
		expect(originFor(ctx, s, "https://south.example/p")).toBe("https://south.example");
		expect(originFor(ctx, s, "https://north.example/p")).toBe("https://example.com");
		expect(originFor(ctx, s, "nonsense")).toBe("https://example.com");
	});

	it("clean text to one line", () => {
		expect(oneLine(" a\r\n\tb  c ")).toBe("a b c");
		expect(validTimeZone("Europe/London")).toBe(true);
		expect(validTimeZone("Nowhere/Special")).toBe(false);
	});
});

describe("send times", () => {
	it("take zones and offsets as given", () => {
		expect(parseSendAt("2027-01-05T09:00:00Z")).toBe("2027-01-05T09:00:00.000Z");
		expect(parseSendAt("2027-01-05T09:00+01:00")).toBe("2027-01-05T08:00:00.000Z");
		expect(parseSendAt("2027-01-05T09:00:30-0500")).toBe("2027-01-05T14:00:30.000Z");
		// What toISOString() gives (fractions of a second are dropped).
		expect(parseSendAt("2027-01-05T09:00:30.123Z")).toBe("2027-01-05T09:00:30.000Z");
	});

	it("read bare times in the site's zone, across daylight saving", () => {
		expect(parseSendAt("2027-01-05 09:00", "Europe/London")).toBe("2027-01-05T09:00:00.000Z");
		expect(parseSendAt("2027-07-05 09:00", "Europe/London")).toBe("2027-07-05T08:00:00.000Z");
		expect(parseSendAt("2027-07-05T09:00", "America/New_York")).toBe("2027-07-05T13:00:00.000Z");
		expect(parseSendAt("2027-07-05T09:00")).toBe("2027-07-05T09:00:00.000Z");
	});

	it("refuse anything that isn't a real date and time", () => {
		for (const v of ["", "tomorrow", "5 Jan 2027", "2027-02-30 09:00", "2027-01-05 24:00", "2027-01-05 09:60", "2027-01-05 09:00:61", "2027-01-05"]) expect(parseSendAt(v)).toBeNull();
	});
});
