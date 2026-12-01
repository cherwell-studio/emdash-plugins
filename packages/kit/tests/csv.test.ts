import { describe, expect, it } from "vitest";

import { parseCsv, toCsv } from "../src/csv";

describe("parseCsv", () => {
	it("reads headers as snake_case keys and trims values", () => {
		expect(parseCsv("Name, Email Address ,Post-code\nThe Crown , a@example.com,OX15 4AB\n")).toEqual([{ name: "The Crown", email_address: "a@example.com", post_code: "OX15 4AB" }]);
	});

	it("handles quoted commas, quotes and newlines, CRLF, lone CR and a BOM", () => {
		const text = '﻿name,note\r\n"The ""Crown"", Bloxham","line one\r\nline two"\r"Plain",x';
		expect(parseCsv(text)).toEqual([
			{ name: 'The "Crown", Bloxham', note: "line one\r\nline two" },
			{ name: "Plain", note: "x" },
		]);
	});

	it("skips blank lines, fills missing cells and keeps a trailing empty one", () => {
		expect(parseCsv("a,b,c\n\n1\n , \n2,3,\n")).toEqual([
			{ a: "1", b: "", c: "" },
			{ a: "2", b: "3", c: "" },
		]);
	});

	it("reads a last line without a newline, and an empty quoted field", () => {
		expect(parseCsv('a,b\n"",x')).toEqual([{ a: "", b: "x" }]);
		expect(parseCsv("a\nlast")).toEqual([{ a: "last" }]);
	});

	it("keeps a quote in the middle of an unquoted field as text", () => {
		expect(parseCsv('a,b\n5" screen,x"y')).toEqual([{ a: '5" screen', b: 'x"y' }]);
	});

	it("returns nothing for empty input or a header alone", () => {
		expect(parseCsv("")).toEqual([]);
		expect(parseCsv("\n\n")).toEqual([]);
		expect(parseCsv("a,b")).toEqual([]);
	});
});

describe("toCsv", () => {
	it("writes CRLF rows, quoting where needed", () => {
		expect(toCsv(["a", "b"], [{ a: "x,y", b: 'say "hi"' }, { a: "line\nbreak", b: null }, { a: undefined, b: { k: 1 } }])).toBe('a,b\r\n"x,y","say ""hi"""\r\n"line\nbreak",\r\n,"{""k"":1}"\r\n');
		expect(toCsv(["a"], [])).toBe("a\r\n");
	});

	it("defuses text that a spreadsheet would run as a formula", () => {
		const out = toCsv(["v"], [{ v: "=HYPERLINK(1)" }, { v: "+1" }, { v: "-2+3" }, { v: "@SUM(A1)" }, { v: "\tx" }, { v: "\r=1" }, { v: "safe" }]);
		expect(out.split("\r\n").slice(1, -1)).toEqual(["'=HYPERLINK(1)", "'+1", "'-2+3", "'@SUM(A1)", "'\tx", "\"'\r=1\"", "safe"]);
	});

	it("leaves numbers alone: -5 can't be a formula", () => {
		expect(toCsv(["n", "s"], [{ n: -5, s: "-5" }, { n: 1.5, s: 0 }, { n: 10n, s: true }])).toBe("n,s\r\n-5,'-5\r\n1.5,0\r\n10,true\r\n");
	});

	it("escapes the header row too", () => {
		expect(toCsv(["name, full", "=cmd"], [])).toBe("\"name, full\",'=cmd\r\n");
	});

	it("round-trips through parseCsv", () => {
		const rows = [{ name: 'The "Crown", Bloxham', note: "line one\nline two", danger: "=HYPERLINK(1)" }];
		const out = toCsv(["name", "note", "danger"], rows);
		expect(parseCsv(`﻿${out}`)).toEqual([{ ...rows[0], danger: "'=HYPERLINK(1)" }]);
	});
});
