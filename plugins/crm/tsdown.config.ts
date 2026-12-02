import { defineConfig } from "tsdown";

// The fake CRM service for other plugins' tests (`@cherwell/emdash-crm/testing`), compiled to JS with types.
// emdash-plugin build writes the plugin itself (dist/plugin.mjs, dist/index.mjs) first.
export default defineConfig({
	entry: { testing: "src/testing.ts" },
	outDir: "dist/helpers",
	format: "esm",
	dts: true,
	clean: true,
	platform: "neutral",
});
