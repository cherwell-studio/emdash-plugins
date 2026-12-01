import { describe, expect, it } from "vitest";

import { type FieldDef, erasePersonal, fieldDefs, fieldInputs, fromForm, validateFields } from "../src/fields";

const ALL: FieldDef[] = [
	{ key: "vat", label: "VAT number", type: "text", required: true },
	{ key: "notes", label: "Notes", type: "longtext" },
	{ key: "staff", label: "Staff", type: "number" },
	{ key: "founded", label: "Founded", type: "date", personal: true },
	{ key: "sector", label: "Sector", type: "select", options: ["Retail", "Food"] },
	{ key: "tags", label: "Tags", type: "multiselect", options: ["a", "b"] },
	{ key: "member", label: "Member", type: "boolean" },
	{ key: "contact", label: "Contact", type: "email", personal: true },
	{ key: "site", label: "Website", type: "url" },
	{ key: "phone", label: "Phone", type: "phone", personal: true },
];

describe("fieldDefs", () => {
	it("drops invalid definitions, never failing", () => {
		const defs = fieldDefs(
			JSON.stringify([
				{ key: "vat", label: "VAT number", type: "text", required: true },
				{ key: "bad key", label: "x", type: "text" },
				{ key: "x", label: "", type: "text" },
				{ key: "y", label: "Y", type: "colour" },
				{ key: "z", label: "Z", type: "select", options: [""] },
				"nonsense",
			]),
		);
		expect(defs.map((d) => d.key)).toEqual(["vat"]);
		expect(fieldDefs(null)).toEqual([]);
		expect(fieldDefs("")).toEqual([]);
		expect(fieldDefs("{not json")).toEqual([]);
		expect(fieldDefs('{"key":"a"}')).toEqual([]);
	});

	it("keeps the first of repeated keys, and at most 40", () => {
		const defs = fieldDefs(
			JSON.stringify([
				{ key: "a", label: "First", type: "text" },
				{ key: "a", label: "Second", type: "number" },
			]),
		);
		expect(defs).toEqual([{ key: "a", label: "First", type: "text" }]);
		const many = fieldDefs(JSON.stringify(Array.from({ length: 60 }, (_, i) => ({ key: `f${i}`, label: `F${i}`, type: "text" }))));
		expect(many).toHaveLength(40);
	});
});

describe("validateFields", () => {
	it("accepts good values of every type, normalising them", () => {
		expect(
			validateFields(ALL, {
				vat: "  GB123 ",
				notes: "line\nline",
				staff: "12",
				founded: "2020-02-29",
				sector: "Food",
				tags: "a; b",
				member: "on",
				contact: " Sam@Example.COM ",
				site: "https://example.com/x",
				phone: "+44 1295 000000",
				unknown: "ignored",
			}),
		).toEqual({
			values: { vat: "GB123", notes: "line\nline", staff: 12, founded: "2020-02-29", sector: "Food", tags: ["a", "b"], member: true, contact: "sam@example.com", site: "https://example.com/x", phone: "+44 1295 000000" },
			errors: {},
		});
	});

	it("reports invalid values by key", () => {
		expect(
			validateFields(ALL, {
				vat: "x".repeat(401),
				notes: "x".repeat(4001),
				staff: "twelve",
				founded: "2021-02-29",
				sector: "Toys",
				tags: ["a", "c"],
				contact: "not-an-email",
				site: "ftp://example.com",
			}).errors,
		).toEqual({ vat: "invalid", notes: "invalid", staff: "invalid", founded: "invalid", sector: "invalid", tags: "invalid", contact: "invalid", site: "invalid" });
		expect(validateFields(ALL, { vat: "x", site: "javascript:alert(1)" }).errors).toEqual({ site: "invalid" });
		expect(validateFields(ALL, { vat: "x", staff: "Infinity" }).errors).toEqual({ staff: "invalid" });
	});

	it("rejects dates that match the pattern but aren't real days", () => {
		const date: FieldDef[] = [{ key: "d", label: "D", type: "date" }];
		for (const bad of ["2026-02-30", "2026-13-01", "2026-00-10", "2026-04-31", "1990-02-30x", "26-01-01"]) expect(validateFields(date, { d: bad }).errors, bad).toEqual({ d: "invalid" });
		expect(validateFields(date, { d: "2024-02-29" }).values).toEqual({ d: "2024-02-29" });
	});

	it("treats empty and whitespace-only values as unset, which a required field refuses", () => {
		for (const blank of [undefined, null, "", "   ", []]) {
			expect(validateFields(ALL, { vat: blank, staff: blank, tags: blank })).toEqual({ values: {}, errors: { vat: "required" } });
		}
	});

	it("reads booleans from form values; anything else is false", () => {
		const b: FieldDef[] = [{ key: "b", label: "B", type: "boolean" }];
		for (const v of [true, "true", "on", "yes"]) expect(validateFields(b, { b: v }).values.b).toBe(true);
		for (const v of [false, "false", "off", "no", 0]) expect(validateFields(b, { b: v }).values.b).toBe(false);
	});

	it("refuses every value for a select without options", () => {
		const s: FieldDef[] = [{ key: "s", label: "S", type: "select" }, { key: "m", label: "M", type: "multiselect" }];
		expect(validateFields(s, { s: "x", m: "x" }).errors).toEqual({ s: "invalid", m: "invalid" });
	});
});

describe("fieldInputs", () => {
	it("builds one prefixed input per definition, marking required ones", () => {
		const inputs = fieldInputs(ALL) as unknown as Array<Record<string, any>>;
		expect(inputs.map((i) => i.type)).toEqual(["text_input", "text_input", "number_input", "date_input", "select", "checkbox", "toggle", "text_input", "text_input", "text_input"]);
		expect(inputs.map((i) => i.action_id)).toEqual(ALL.map((d) => `cf_${d.key}`));
		expect(inputs[0]!.label).toBe("VAT number *");
		expect(inputs[1]!.multiline).toBe(true);
		expect(inputs[0]!.multiline).toBe(false);
		expect((inputs[4]!.options as Array<{ value: string }>).map((o) => o.value)).toEqual(["", "Retail", "Food"]);
		expect(inputs[4]!.initial_value).toBe("");
	});

	it("prefills current values of the right type only", () => {
		const current = { vat: "GB1", notes: null, staff: 5, founded: "2020-01-01", sector: "Food", tags: ["a"], member: true, phone: 123 };
		const inputs = fieldInputs(ALL, current, "x_") as unknown as Array<Record<string, any>>;
		expect(inputs.map((i) => i.initial_value)).toEqual(["GB1", undefined, 5, "2020-01-01", "Food", ["a"], true, undefined, undefined, "123"]);
		expect(inputs[0]!.action_id).toBe("x_vat");
		const wrong = fieldInputs(ALL, { staff: "5", founded: 3, sector: 1, tags: "a", member: "yes" }) as unknown as Array<Record<string, any>>;
		expect([wrong[2], wrong[3], wrong[5]].map((i) => i!.initial_value)).toEqual([undefined, undefined, undefined]);
		expect(wrong[4]!.initial_value).toBe("");
		expect(wrong[6]!.initial_value).toBe(false);
		const noOptions = fieldInputs([{ key: "s", label: "S", type: "select" }, { key: "m", label: "M", type: "multiselect" }]) as unknown as Array<Record<string, any>>;
		expect(noOptions[0]!.options).toEqual([{ label: "—", value: "" }]);
		expect(noOptions[1]!.options).toEqual([]);
	});
});

describe("round trip and erasure", () => {
	it("reads prefixed values back from a submitted form and validates them", () => {
		const submitted = { name: "Org", cf_vat: "GB1", cf_tags: ["a", "b"], cf_member: true, cf_staff: "3" };
		const values = fromForm(submitted);
		expect(values).toEqual({ vat: "GB1", tags: ["a", "b"], member: true, staff: "3" });
		expect(validateFields(ALL, values)).toEqual({ values: { vat: "GB1", tags: ["a", "b"], member: true, staff: 3 }, errors: {} });
		expect(fromForm({ x_a: 1, cf_b: 2 }, "x_")).toEqual({ a: 1 });
	});

	it("blanks out personal fields only", () => {
		expect(erasePersonal(ALL, { vat: "GB1", founded: "2020-01-01", contact: "a@example.com", phone: "1", staff: 3 })).toEqual({ vat: "GB1", staff: 3 });
		expect(erasePersonal([], { a: 1 })).toEqual({ a: 1 });
	});
});
