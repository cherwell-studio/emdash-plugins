/** RFC 4180 CSV: quoted fields, embedded commas, quotes and newlines. */

export function parseCsv(text: string): Array<Record<string, string>> {
	const rows: string[][] = [];
	let row: string[] = [];
	let field = "";
	let quoted = false;
	const src = text.replace(/^﻿/, "");
	for (let i = 0; i < src.length; i++) {
		const c = src[i]!;
		if (quoted) {
			if (c === '"' && src[i + 1] === '"') {
				field += '"';
				i++;
			} else if (c === '"') quoted = false;
			else field += c;
		} else if (c === '"' && field === "") quoted = true;
		else if (c === ",") {
			row.push(field);
			field = "";
		} else if (c === "\n" || c === "\r") {
			if (c === "\r" && src[i + 1] === "\n") i++;
			row.push(field);
			rows.push(row);
			row = [];
			field = "";
		} else field += c;
	}
	if (field || row.length) {
		row.push(field);
		rows.push(row);
	}
	const [head, ...body] = rows.filter((r) => r.some((f) => f.trim()));
	if (!head) return [];
	const keys = head.map((h) => h.trim().toLowerCase().replace(/[\s-]+/g, "_"));
	return body.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? "").trim()])));
}

/**
 * Spreadsheet-safe: text that starts with = + - @ (or a tab or CR) is prefixed, so it can't run as a
 * formula. Numbers are left alone: -5 can't be a formula.
 */
function cell(v: unknown): string {
	let s = v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
	if (typeof v !== "number" && typeof v !== "bigint" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
	return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(columns: string[], rows: Array<Record<string, unknown>>): string {
	return [columns.map(cell).join(","), ...rows.map((r) => columns.map((c) => cell(r[c])).join(","))].join("\r\n") + "\r\n";
}
