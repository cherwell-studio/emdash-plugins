import type { ZodType } from "zod";

/**
 * One response shape for every route: `{ ok: true, ...data }` or
 * `{ ok: false, error: CODE, fields? }`. Codes are stable and documented;
 * messages for people come from the i18n catalogue, never from exceptions.
 */

export type Ok<T> = { ok: true } & T;
export type Fail = { ok: false; error: string; fields?: Record<string, string> };
export type Result<T = Record<string, never>> = Ok<T> | Fail;

export const ok = <T extends object>(data: T = {} as T): Ok<T> => ({ ok: true, ...data });
export const fail = (error: string, fields?: Record<string, string>): Fail => ({ ok: false, error, ...(fields ? { fields } : {}) });

/** Parse input with zod; on failure, a field-by-field INVALID_INPUT. */
export function parse<T>(schema: ZodType<T>, input: unknown): { ok: true; data: T } | Fail {
	const r = schema.safeParse(input ?? {});
	if (r.success) return { ok: true, data: r.data };
	const fields: Record<string, string> = {};
	for (const issue of r.error.issues) fields[issue.path.map(String).join(".") || "_"] = issue.code;
	return fail("INVALID_INPUT", fields);
}

/** Thrown inside a handler to stop with a stable code; caught by `safe`. */
export class Refusal extends Error {
	constructor(readonly code: string) {
		super(code);
	}
}

/** Run a handler; anything unexpected becomes INTERNAL without leaking its message. */
export async function safe<T>(log: { error(msg: string, data?: unknown): void }, where: string, fn: () => Promise<T>): Promise<T | Fail> {
	try {
		return await fn();
	} catch (err) {
		if (err instanceof Refusal) return fail(err.code);
		log.error("Unexpected failure", { where, name: err instanceof Error ? err.name : "unknown" });
		return fail("INTERNAL");
	}
}

/**
 * Log an unexpected failure for operators: the error's type, a trimmed
 * message with anything address-shaped, URL query strings and bearer tokens masked, and the top stack frame.
 * Never the input.
 */
export function logFailure(log: { error(msg: string, data?: unknown): void }, where: string, err: unknown) {
	const e = err instanceof Error ? err : new Error(String(err));
	const message = String(e.message ?? "")
		// Query strings and fragments carry tokens and keys; bearer tokens are credentials.
		.replace(/(\bhttps?:\/\/[^\s?#]*)[?#]\S*/gi, "$1?<redacted>")
		.replace(/\b(bearer|basic)\s+\S+/gi, "$1 <redacted>")
		.replace(/[^\s@]+@[^\s@]+/g, "<email>")
		.slice(0, 200);
	const frame = (e.stack ?? "").split("\n").find((l) => l.trim().startsWith("at "))?.trim().slice(0, 200);
	log.error("Unexpected failure", { where, name: e.name, message, frame });
}
