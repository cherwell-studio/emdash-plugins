import { createTestContext } from "@cherwell/emdash-kit/testing";
import { describe, expect, it } from "vitest";

import { Refusal } from "../src/result";
import { SERVICE_KEY_HEADER, crmService, pluginService } from "../src/service";

const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });

describe("pluginService", () => {
	it("posts to the plugin's service route with the key and returns the data without ok", async () => {
		const seen: Array<{ url: string; init?: RequestInit }> = [];
		const t = createTestContext({ site: { url: "https://example.com/" }, fetch: (url, init) => (seen.push({ url, init }), json({ data: { ok: true, person: { id: "per_1" } } })) });
		const crm = crmService(t.ctx, "k1");
		expect(await crm<{ person: { id: string } }>("person", { email: "a@b.co" })).toEqual({ person: { id: "per_1" } });
		expect(seen[0]!.url).toBe("https://example.com/_emdash/api/plugins/crm/service/person");
		expect(seen[0]!.init?.method).toBe("POST");
		expect((seen[0]!.init!.headers as Record<string, string>)[SERVICE_KEY_HEADER]).toBe("k1");
		expect(JSON.parse(String(seen[0]!.init?.body))).toEqual({ email: "a@b.co" });
		expect(t.calls.log).toEqual(["http.fetch"]);
	});

	it("accepts a bare result, keeps a result's own data field, and sends {} by default", async () => {
		let body = "";
		const t = createTestContext({ fetch: (_u, init) => ((body = String(init?.body)), json({ ok: true, data: { x: 1 } })) });
		expect(await pluginService(t.ctx, "other", "k", "x-key")("thing")).toEqual({ data: { x: 1 } });
		expect(body).toBe("{}");
	});

	it("sends {} for a null body", async () => {
		let body = "";
		const t = createTestContext({ fetch: (_u, init) => ((body = String(init?.body)), json({ ok: true })) });
		expect(await pluginService(t.ctx, "other", "k")("thing", null)).toEqual({});
		expect(body).toBe("{}");
	});

	it("throws the other side's refusal code", async () => {
		const t = createTestContext({ fetch: () => json({ data: { ok: false, error: "LAST_OWNER" } }) });
		await expect(crmService(t.ctx, "k")("link", {})).rejects.toMatchObject({ code: "LAST_OWNER" });
	});

	it("throws UNAVAILABLE without a key, without network, on a failed fetch or a strange answer", async () => {
		const unavailable = { code: "UNAVAILABLE" };
		await expect(crmService(createTestContext({ fetch: () => json({ ok: true }) }).ctx, "")("config")).rejects.toMatchObject(unavailable);
		await expect(crmService(createTestContext().ctx, "k")("config")).rejects.toMatchObject(unavailable);
		await expect(crmService(createTestContext({ fetch: () => Promise.reject(new Error("down")) }).ctx, "k")("config")).rejects.toMatchObject(unavailable);
		await expect(crmService(createTestContext({ fetch: () => new Response("<html>") }).ctx, "k")("config")).rejects.toMatchObject(unavailable);
		await expect(crmService(createTestContext({ fetch: () => json(null) }).ctx, "k")("config")).rejects.toMatchObject(unavailable);
		await expect(crmService(createTestContext({ fetch: () => json({ data: "x" }) }).ctx, "k")("config")).rejects.toBeInstanceOf(Refusal);
	});
});
