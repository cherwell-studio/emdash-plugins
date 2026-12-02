import { createTestContext, type StorageDecl, type TestContext, type TestContextOptions } from "@cherwell/emdash-kit/testing";
import { expect } from "vitest";

/** Storage as the plugins declare it for the kit's collections. */
export const KIT_STORAGE: StorageDecl = {
	audit: { indexes: ["at", "target", "actor", ["target", "at"]] },
	webhooks: { indexes: ["createdAt"] },
	deliveries: { indexes: ["status", "createdAt", ["status", "nextAt"]] },
	rate_limits: { indexes: ["expiresAt"] },
};

export function kitContext(opts: TestContextOptions = {}): TestContext {
	return createTestContext({ storage: KIT_STORAGE, ...opts });
}

/** What every plugin test asserts after it runs: no invocation went over its call budget. */
export function expectNoOverrun(t: TestContext) {
	expect(t.kv.keys("kit:over:")).toEqual([]);
}

/** Let fire-and-forget writes (the overrun record) land. */
export const settle = () => new Promise((r) => setTimeout(r, 0));
