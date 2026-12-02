import { defineConfig } from "tsdown";

// The published build: plain JavaScript with type declarations, so the package loads in Node and any bundler.
// Inside this repository, plugins import the TypeScript source (package.json `exports`); npm gets dist/
// (`publishConfig.exports`, which pnpm swaps in when it packs).
export default defineConfig({
	entry: { index: "src/index.ts", testing: "src/testing.ts" },
	outDir: "dist",
	format: "esm",
	dts: true,
	clean: true,
	platform: "neutral",
	external: [/^emdash/, /^@emdash-cms\//, /^zod/, /^node:/],
});
