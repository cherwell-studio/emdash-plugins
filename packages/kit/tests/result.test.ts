import { describe, expect, it } from "vitest";
import { z } from "zod";

import { Refusal, fail, logFailure, ok, parse, safe } from "../src/result";

const logger = () => {
	const lines: Array<{ msg: string; data?: unknown }> = [];
	return { lines, error: (msg: string, data?: unknown) => void lines.push({ msg, data }) };
};

describe("ok and fail", () => {
	it("build the one response shape", () => {
		expect(ok()).toEqual({ ok: true });
		expect(ok({ id: "x", n: 1 })).toEqual({ ok: true, id: "x", n: 1 });
		expect(fail("NOT_FOUND")).toEqual({ ok: false, error: "NOT_FOUND" });
		expect("fields" in fail("NOT_FOUND")).toBe(false);
		expect(fail("INVALID_INPUT", { email: "invalid_format" })).toEqual({ ok: false, error: "INVALID_INPUT", fields: { email: "invalid_format" } });
	});
});

describe("parse", () => {
	const schema = z.object({ email: z.string().email(), age: z.number().int().min(18), tags: z.array(z.string()).optional(), nested: z.object({ name: z.string() }).optional() });

	it("returns the data when valid", () => {
		expect(parse(schema, { email: "a@example.com", age: 20 })).toEqual({ ok: true, data: { email: "a@example.com", age: 20 } });
	});

	it("maps zod issues to field codes, with dotted paths and _ for the root", () => {
		expect(parse(z.object({ email: z.string().email() }), { email: "x" })).toEqual({ ok: false, error: "INVALID_INPUT", fields: { email: "invalid_format" } });
		expect(parse(schema, { email: "a@example.com", age: 3, tags: ["a", 1], nested: { name: 2 } })).toEqual({
			ok: false,
			error: "INVALID_INPUT",
			fields: { age: "too_small", "tags.1": "invalid_type", "nested.name": "invalid_type" },
		});
		expect(parse(z.string(), 5)).toEqual({ ok: false, error: "INVALID_INPUT", fields: { _: "invalid_type" } });
	});

	it("treats missing input as an empty object", () => {
		expect(parse(z.object({ a: z.string().optional() }), undefined)).toEqual({ ok: true, data: {} });
		expect(parse(z.object({ a: z.string() }), null)).toEqual({ ok: false, error: "INVALID_INPUT", fields: { a: "invalid_type" } });
	});

	it("copes with symbol keys in an issue path", () => {
		const sym = Symbol("s");
		const custom = z.any().superRefine((_, c) => c.addIssue({ code: "custom", message: "x", path: [sym, 0] }));
		expect(parse(custom, {})).toEqual({ ok: false, error: "INVALID_INPUT", fields: { "Symbol(s).0": "custom" } });
	});
});

describe("safe", () => {
	it("returns the handler's result", async () => {
		const log = logger();
		expect(await safe(log, "route", async () => ok({ a: 1 }))).toEqual({ ok: true, a: 1 });
		expect(log.lines).toEqual([]);
	});

	it("turns a Refusal into its code, without logging", async () => {
		const log = logger();
		const r = new Refusal("RATE_LIMITED");
		expect(r).toBeInstanceOf(Error);
		expect(r.message).toBe("RATE_LIMITED");
		expect(
			await safe(log, "route", async () => {
				throw r;
			}),
		).toEqual({ ok: false, error: "RATE_LIMITED" });
		expect(log.lines).toEqual([]);
	});

	it("turns anything else into INTERNAL, logging only where and the error's name", async () => {
		const log = logger();
		expect(
			await safe(log, "subscribe", async () => {
				throw new TypeError("secret sam@example.com token=abc");
			}),
		).toEqual({ ok: false, error: "INTERNAL" });
		expect(log.lines).toEqual([{ msg: "Unexpected failure", data: { where: "subscribe", name: "TypeError" } }]);
		await safe(log, "x", async () => {
			throw "a string";
		});
		expect(log.lines[1]!.data).toEqual({ where: "x", name: "unknown" });
	});
});

describe("logFailure", () => {
	it("logs the name, a trimmed message with addresses masked, and the top frame", () => {
		const log = logger();
		const err = new RangeError(`Could not send to sam@example.com and jo.b+x@mail.example.org - ${"x".repeat(300)}`);
		logFailure(log, "send", err);
		const data = log.lines[0]!.data as { where: string; name: string; message: string; frame?: string };
		expect(log.lines[0]!.msg).toBe("Unexpected failure");
		expect(data.where).toBe("send");
		expect(data.name).toBe("RangeError");
		expect(data.message).toMatch(/^Could not send to <email> and <email> - x+$/);
		expect(data.message.length).toBe(200);
		expect(data.frame).toMatch(/^at /);
	});

	it("masks query strings, fragments and bearer tokens, which carry credentials", () => {
		const log = logger();
		logFailure(log, "fetch", new Error("GET https://api.example.com/v1/x?api_key=SECRET123&b=2 failed; Authorization: Bearer eyJhbGciOi.abc; see http://x.example/#token=T0K"));
		const { message } = log.lines[0]!.data as { message: string };
		expect(message).not.toMatch(/SECRET123|eyJhbGciOi|T0K/);
		expect(message).toContain("https://api.example.com/v1/x?<redacted>");
		expect(message).toContain("Bearer <redacted>");
	});

	it("handles non-errors and errors without a stack", () => {
		const log = logger();
		logFailure(log, "a", "plain string failure");
		expect(log.lines[0]!.data).toMatchObject({ name: "Error", message: "plain string failure" });
		const e = new Error("no stack");
		e.stack = undefined;
		logFailure(log, "b", e);
		expect((log.lines[1]!.data as { frame?: string }).frame).toBeUndefined();
		logFailure(log, "c", { toString: () => "obj" });
		expect(log.lines[2]!.data).toMatchObject({ message: "obj" });
	});
});
