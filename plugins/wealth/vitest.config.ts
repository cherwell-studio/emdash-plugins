import { emdashPluginTest } from "@emdash-cms/plugin-test/config";
import { defineConfig } from "vitest/config";

// Two projects:
// - sandbox: the built plugin through EmDash's real host and sandbox on workerd (tests/*.test.ts).
// - unit: the source imported directly in Node against @cherwell/emdash-kit/testing's in-memory context
//   (tests/unit/**), which is what coverage measures (`pnpm coverage`).
export default defineConfig({
	test: {
		projects: [
			{ plugins: [emdashPluginTest()], test: { name: "sandbox", include: ["tests/*.test.ts"], testTimeout: 60_000, hookTimeout: 60_000 } },
			{ test: { name: "unit", include: ["tests/unit/**/*.test.ts"], environment: "node" } },
		],
		coverage: {
			provider: "v8",
			include: ["src/**/*.ts"],
			reporter: ["text-summary", "json-summary", "html"],
			thresholds: { lines: 100, statements: 100, functions: 100, branches: 100 },
		},
	},
});
