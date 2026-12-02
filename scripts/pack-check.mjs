#!/usr/bin/env node
/**
 * Packs each plugin, and each library in packages/, as npm would publish it, then checks the tarball: the descriptor, the runtime bundle,
 * every exported entry and its types, the docs and images are there, and each site helper loads in plain
 * Node (no TypeScript, no bundler), as it will from a site's node_modules.
 *
 *   node scripts/pack-check.mjs   (after pnpm build)
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
let failed = 0;
const fail = (msg) => {
	failed++;
	console.error(`  ✖ ${msg}`);
};

for (const slug of readdirSync(join(root, "plugins")).sort()) {
	const dir = join(root, "plugins", slug);
	const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
	const tmp = mkdtempSync(join(tmpdir(), `pack-${slug}-`));
	console.log(pkg.name);
	try {
		execFileSync("pnpm", ["pack", "--pack-destination", tmp], { cwd: dir, stdio: "pipe" });
		const tgz = readdirSync(tmp).find((f) => f.endsWith(".tgz"));
		execFileSync("tar", ["-xzf", tgz], { cwd: tmp });
		const out = join(tmp, "package");
		const packed = JSON.parse(readFileSync(join(out, "package.json"), "utf8"));
		if (JSON.stringify(packed).includes("workspace:") || JSON.stringify(packed).includes("catalog:")) fail("package.json still has workspace: or catalog: versions");
		for (const f of ["README.md", "LICENSE", "CHANGELOG.md", "emdash-plugin.jsonc", "llms.txt", "dist/plugin.mjs", "dist/manifest.json", "assets/icon.png", "docs/reference.md"]) if (!existsSync(join(out, f))) fail(`missing ${f}`);
		for (const [entry, target] of Object.entries(packed.exports)) {
			const files = typeof target === "string" ? [target] : Object.values(target);
			for (const f of files) if (!existsSync(join(out, f))) fail(`export ${entry} points at missing ${f}`);
			if (entry === "." || entry === "./sandbox") continue;
			try {
				const mod = await import(pathToFileURL(join(out, typeof target === "string" ? target : target.import)).href);
				console.log(`  ✔ ${entry}: ${Object.keys(mod).sort().join(", ")}`);
			} catch (err) {
				fail(`export ${entry} doesn't load in Node: ${err.message.split("\n")[0]}`);
			}
		}
		const kb = readFileSync(join(out, "dist/plugin.mjs")).length / 1024;
		console.log(`  runtime bundle ${kb.toFixed(1)} KB${kb > 128 ? " (over the registry's 128 KB per-file limit)" : ""}`);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}
// The libraries (packages/*): npm gets their built dist/ (publishConfig.exports), never the TypeScript source.
for (const name of readdirSync(join(root, "packages")).sort()) {
	const dir = join(root, "packages", name);
	const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
	if (pkg.private) continue;
	const tmp = mkdtempSync(join(tmpdir(), `pack-${name}-`));
	console.log(pkg.name);
	try {
		execFileSync("pnpm", ["pack", "--pack-destination", tmp], { cwd: dir, stdio: "pipe" });
		const tgz = readdirSync(tmp).find((f) => f.endsWith(".tgz"));
		execFileSync("tar", ["-xzf", tgz], { cwd: tmp });
		const out = join(tmp, "package");
		const packed = JSON.parse(readFileSync(join(out, "package.json"), "utf8"));
		if (JSON.stringify(packed).includes("workspace:") || JSON.stringify(packed).includes("catalog:")) fail("package.json still has workspace: or catalog: versions");
		for (const f of ["README.md", "LICENSE"]) if (!existsSync(join(out, f))) fail(`missing ${f}`);
		if (existsSync(join(out, "src"))) fail("the TypeScript source is in the package; npm gets dist/");
		for (const [entry, target] of Object.entries(packed.exports)) {
			const files = typeof target === "string" ? [target] : Object.values(target);
			for (const f of files) if (!f.startsWith("./dist/") || !existsSync(join(out, f))) fail(`export ${entry} points at ${f}, not a built file`);
			// A library with peer dependencies (the kit: emdash, zod) only loads beside them, in a plugin's build.
			if (pkg.peerDependencies) continue;
			try {
				const mod = await import(pathToFileURL(join(out, typeof target === "string" ? target : target.import)).href);
				console.log(`  ✔ ${entry}: ${Object.keys(mod).length} exports load in Node`);
			} catch (err) {
				fail(`export ${entry} doesn't load in Node: ${err.message.split("\n")[0]}`);
			}
		}
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}

if (failed) {
	console.error(`\n${failed} packaging problem(s).`);
	process.exit(1);
}
