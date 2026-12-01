import { z } from "zod";

import { type FormField, elements as e } from "@emdash-cms/blocks/server";

/**
 * Custom fields: an install adds its own fields to a plugin's main records
 * through a JSON setting, without code. Values are validated on save, shown
 * in the admin form, and included in CSV export and subject-access exports.
 *
 *   [{ "key": "vatNumber", "label": "VAT number", "type": "text" },
 *    { "key": "sector", "label": "Sector", "type": "select", "options": ["Retail", "Food"] }]
 */

const FieldType = z.enum(["text", "longtext", "number", "date", "select", "multiselect", "boolean", "email", "url", "phone"]);

export const FieldDef = z.object({
	key: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,40}$/),
	label: z.string().min(1).max(80),
	type: FieldType,
	options: z.array(z.string().min(1).max(80)).max(50).optional(),
	required: z.boolean().optional(),
	/** Personal data: included in subject-access export and cleared on erasure. */
	personal: z.boolean().optional(),
	help: z.string().max(200).optional(),
});
export type FieldDef = z.infer<typeof FieldDef>;

/** Parse the setting; invalid definitions are dropped, never fatal. */
export function fieldDefs(raw: string | null | undefined): FieldDef[] {
	if (!raw) return [];
	try {
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		// A repeated key would give two form inputs with one id; the first definition wins.
		const seen = new Set<string>();
		return parsed
			.map((d) => FieldDef.safeParse(d))
			.filter((r) => r.success)
			.map((r) => r.data!)
			.filter((d) => !seen.has(d.key) && !!seen.add(d.key))
			.slice(0, 40);
	} catch {
		return [];
	}
}

function schemaFor(def: FieldDef) {
	switch (def.type) {
		case "number":
			return z.coerce.number().finite();
		case "boolean":
			return z.preprocess((v) => v === true || v === "true" || v === "on" || v === "yes", z.boolean());
		case "date":
			// A real calendar day: 2026-02-30 matches the pattern but isn't one.
			return z
				.string()
				.trim()
				.regex(/^\d{4}-\d{2}-\d{2}$/)
				.refine((v) => {
					const d = new Date(`${v}T00:00:00Z`);
					return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
				});
		case "email":
			return z.string().trim().toLowerCase().email();
		case "url":
			return z.string().trim().url().refine((u) => /^https?:/i.test(u));
		case "select":
			return z.enum((def.options ?? [""]) as [string, ...string[]]);
		case "multiselect":
			return z.preprocess((v) => (typeof v === "string" ? v.split(/\s*[,;]\s*/).filter(Boolean) : v), z.array(z.enum((def.options ?? [""]) as [string, ...string[]])));
		case "longtext":
			return z.string().trim().max(4000);
		default:
			return z.string().trim().max(400);
	}
}

/** Validate values against definitions. Unknown keys are ignored; empty means unset. */
export function validateFields(defs: FieldDef[], input: Record<string, unknown>): { values: Record<string, unknown>; errors: Record<string, string> } {
	const values: Record<string, unknown> = {};
	const errors: Record<string, string> = {};
	for (const def of defs) {
		const raw = input[def.key];
		// Whitespace is blank too: "  " would otherwise pass as 0 in a number field, or "" in a required one.
		const blank = raw === undefined || raw === null || (typeof raw === "string" && raw.trim() === "") || (Array.isArray(raw) && raw.length === 0);
		if (blank) {
			if (def.required) errors[def.key] = "required";
			continue;
		}
		const r = schemaFor(def).safeParse(raw);
		if (r.success) values[def.key] = r.data;
		else errors[def.key] = "invalid";
	}
	return { values, errors };
}

/** Admin form inputs for the definitions, prefilled. Keys are prefixed to avoid clashing with built-in fields. */
export function fieldInputs(defs: FieldDef[], current: Record<string, unknown> = {}, prefix = "cf_"): FormField[] {
	return defs.map((d): FormField => {
		const id = `${prefix}${d.key}`;
		const label = d.required ? `${d.label} *` : d.label;
		const v = current[d.key];
		switch (d.type) {
			case "boolean":
				return e.toggle(id, label, { initialValue: v === true });
			case "number":
				return e.numberInput(id, label, typeof v === "number" ? { initialValue: v } : {});
			case "date":
				return e.dateInput(id, label, typeof v === "string" ? { initialValue: v } : {});
			case "select":
				return e.select(id, label, [{ label: "—", value: "" }, ...(d.options ?? []).map((o) => ({ label: o, value: o }))], { initialValue: typeof v === "string" ? v : "" });
			case "multiselect":
				return e.checkbox(id, label, (d.options ?? []).map((o) => ({ label: o, value: o })), Array.isArray(v) ? { initialValue: v as string[] } : {});
			default:
				return e.textInput(id, label, { multiline: d.type === "longtext", ...(v !== undefined && v !== null ? { initialValue: String(v) } : {}) });
		}
	});
}

/** Pull prefixed custom-field values out of a submitted admin form. */
export function fromForm(values: Record<string, unknown>, prefix = "cf_"): Record<string, unknown> {
	return Object.fromEntries(Object.entries(values).filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v]));
}

/** Blank out personal custom fields, for erasure. */
export function erasePersonal(defs: FieldDef[], values: Record<string, unknown>): Record<string, unknown> {
	const personal = new Set(defs.filter((d) => d.personal).map((d) => d.key));
	return Object.fromEntries(Object.entries(values).filter(([k]) => !personal.has(k)));
}
