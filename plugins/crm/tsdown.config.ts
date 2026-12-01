import { defineConfig } from "tsdown";

// The site helpers (imported by your Astro site, not the sandbox), compiled to JS with types.
// emdash-plugin build writes the plugin itself (dist/plugin.mjs, dist/index.mjs) first.
export default defineConfig({
	entry: {"assertion":"src/assertion.ts","astro":"src/astro.ts"},
	outDir: "dist/helpers",
	format: "esm",
	dts: true,
	clean: true,
	platform: "neutral",
	external: [/^emdash/, /^astro/, /^@emdash-cms\//],
});
