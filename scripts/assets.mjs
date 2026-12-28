#!/usr/bin/env node
/**
 * Listing images for every plugin, drawn as SVG and rendered with sharp:
 *
 *   plugins/<slug>/assets/icon.svg, icon.png   512×512, the registry icon and README badge
 *   plugins/<slug>/assets/banner.png           1280×640, the registry banner and social preview
 *   assets/social-preview.png                  1280×640, the repository's GitHub social preview
 *
 * One family: a rounded tile in the plugin's colour with a white line glyph on a 24-unit grid.
 * Text uses the system sans-serif (rendered once and committed, so CI doesn't need the fonts).
 *
 *   node scripts/assets.mjs
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

import { parseJsonc } from "./jsonc.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** Colour and glyph per plugin. Glyphs are 24×24 line drawings (stroke 2, round caps), like the admin's icon set. */
const PLUGINS = {
	affiliates: {
		colour: "#0F766E",
		deep: "#134E4A",
		// A price tag with a link through its hole.
		glyph: `<path d="M3 12.6V4.5A1.5 1.5 0 0 1 4.5 3h8.1a1.5 1.5 0 0 1 1.06.44l7.4 7.4a1.5 1.5 0 0 1 0 2.12l-8.1 8.1a1.5 1.5 0 0 1-2.12 0l-7.4-7.4A1.5 1.5 0 0 1 3 12.6Z"/><circle cx="8" cy="8" r="1.6"/><path d="M10.5 15.5l4-4"/>`,
	},
	crm: {
		colour: "#4338CA",
		deep: "#312E81",
		// Two people: a member and an organisation's contact.
		glyph: `<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><path d="M15.5 4.9a3.2 3.2 0 0 1 0 6.2"/><path d="M18 14.4c1.8.9 3 2.9 3 5.1"/>`,
	},
	newsletter: {
		colour: "#B45309",
		deep: "#78350F",
		// An envelope with a confirmation tick.
		glyph: `<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 6.5 12 13l8.5-6.5"/>`,
	},
	shortlinks: {
		colour: "#BE123C",
		deep: "#881337",
		// QR finder squares and a short arrow.
		glyph: `<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><path d="M14 20l6-6"/><path d="M15.5 14H20v4.5"/>`,
	},
	memberships: {
		colour: "#15803D",
		deep: "#14532D",
		// A membership card with a renewal arrow.
		glyph: `<rect x="2.5" y="5" width="15" height="11" rx="2"/><path d="M6 9.5h5"/><path d="M6 12.5h3"/><path d="M21.5 14a5 5 0 0 1-8.6 3.5"/><path d="M21.5 18.5V14H17"/>`,
	},
	plausible: {
		// Plausible's indigo, and a P with a rising line through its bowl: Plausible, and analytics.
		colour: "#5850EC",
		deep: "#3730A3",
		glyph: `<path d="M7 21V3h6a5 5 0 0 1 0 10H7"/><path d="M10 10l2.5-2.5 2 2 3-3"/>`,
	},
	wealth: {
		// Ink-slate, and a rising projection line: calm, financial planning.
		colour: "#334155",
		deep: "#0F172A",
		glyph: `<path d="M3 20V4"/><path d="M3 20h18"/><path d="M7 15l4-5 3 3 5-7"/><path d="M15 6h4v4"/>`,
	},
};

/** Labels under the social preview tiles, where the full names would collide. */
const SHORT = { affiliates: "Affiliates", crm: "CRM", memberships: "Memberships", newsletter: "Newsletter", shortlinks: "Short Links", plausible: "Plausible", wealth: "Wealth" };

const FONT = "'Inter', 'Helvetica Neue', Helvetica, Arial, sans-serif";
const escXml = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** The tile: a rounded square in the plugin's colour, a soft inner highlight, the glyph in white. */
function tile(p, size, { x = 0, y = 0, id = "t" } = {}) {
	const r = size * 0.22;
	const pad = size * 0.2;
	const scale = (size - pad * 2) / 24;
	return `<g transform="translate(${x} ${y})">
  <defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${p.colour}"/><stop offset="1" stop-color="${p.deep}"/></linearGradient></defs>
  <rect width="${size}" height="${size}" rx="${r}" fill="url(#${id})"/>
  <rect x="1" y="1" width="${size - 2}" height="${size - 2}" rx="${r - 1}" fill="none" stroke="#fff" stroke-opacity=".14" stroke-width="2"/>
  <g transform="translate(${pad} ${pad}) scale(${scale})" fill="none" stroke="#fff" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">${p.glyph}</g>
</g>`;
}

const iconSvg = (p) => `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">${tile(p, 512)}</svg>\n`;

/** Wraps text to lines of at most `max` characters. */
function wrap(text, max) {
	const lines = [];
	let line = "";
	for (const w of text.split(/\s+/)) {
		if ((line + " " + w).trim().length > max) {
			lines.push(line);
			line = w;
		} else line = (line + " " + w).trim();
	}
	if (line) lines.push(line);
	return lines;
}

function bannerSvg(p, name, description) {
	const lines = wrap(description, 50).slice(0, 3);
	return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="640" viewBox="0 0 1280 640">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FAFAF7"/><stop offset="1" stop-color="#F1EFE8"/></linearGradient>
    <radialGradient id="glow" cx="1" cy="0" r="1"><stop offset="0" stop-color="${p.colour}" stop-opacity=".18"/><stop offset=".7" stop-color="${p.colour}" stop-opacity="0"/></radialGradient>
  </defs>
  <rect width="1280" height="640" fill="url(#bg)"/>
  <rect width="1280" height="640" fill="url(#glow)"/>
  <rect x="0" y="0" width="12" height="640" fill="${p.colour}"/>
  ${tile(p, 200, { x: 96, y: 96, id: "bt" })}
  <text x="96" y="390" font-family="${FONT}" font-size="76" font-weight="700" fill="#1C1917" letter-spacing="-1.5">${escXml(name)}</text>
  ${lines.map((l, i) => `<text x="96" y="${446 + i * 42}" font-family="${FONT}" font-size="30" fill="#44403C">${escXml(l)}</text>`).join("\n  ")}
  <text x="1184" y="140" text-anchor="end" font-family="${FONT}" font-size="26" font-weight="600" fill="${p.deep}">EmDash plugin</text>
  <text x="1184" y="608" text-anchor="end" font-family="${FONT}" font-size="22" fill="#78716C">Cherwell Studio · MIT · github.com/cherwell-studio/emdash-plugins</text>
</svg>\n`;
}

function socialSvg(plugins) {
	const size = 132;
	const gap = 56;
	const total = plugins.length * size + (plugins.length - 1) * gap;
	const x0 = (1280 - total) / 2;
	return `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="640" viewBox="0 0 1280 640">
  <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#FAFAF7"/><stop offset="1" stop-color="#EFEDE6"/></linearGradient></defs>
  <rect width="1280" height="640" fill="url(#bg)"/>
  <text x="640" y="170" text-anchor="middle" font-family="${FONT}" font-size="72" font-weight="700" fill="#1C1917" letter-spacing="-1.5">EmDash plugins</text>
  <text x="640" y="228" text-anchor="middle" font-family="${FONT}" font-size="30" fill="#57534E">Open-source, sandboxed plugins for EmDash CMS, by Cherwell Studio</text>
  ${plugins.map((pl, i) => tile(PLUGINS[pl.slug], size, { x: x0 + i * (size + gap), y: 300, id: `s${i}` })).join("\n  ")}
  ${plugins.map((pl, i) => `<text x="${x0 + i * (size + gap) + size / 2}" y="${300 + size + 44}" text-anchor="middle" font-family="${FONT}" font-size="22" font-weight="600" fill="#292524">${escXml(SHORT[pl.slug] ?? pl.name)}</text>`).join("\n  ")}
  <text x="640" y="590" text-anchor="middle" font-family="${FONT}" font-size="24" fill="#78716C">MIT · github.com/cherwell-studio/emdash-plugins</text>
</svg>\n`;
}

const png = (svg, file) => sharp(Buffer.from(svg), { density: 144 }).resize({ width: Number(/width="(\d+)"/.exec(svg)[1]) }).png({ compressionLevel: 9, palette: false }).toFile(file);

const listed = [];
for (const [slug, p] of Object.entries(PLUGINS)) {
	const dir = join(root, "plugins", slug);
	const m = parseJsonc(readFileSync(join(dir, "emdash-plugin.jsonc"), "utf8"));
	const out = join(dir, "assets");
	mkdirSync(out, { recursive: true });
	const icon = iconSvg(p);
	writeFileSync(join(out, "icon.svg"), icon);
	await png(icon, join(out, "icon.png"));
	await png(bannerSvg(p, m.name ?? slug, m.description), join(out, "banner.png"));
	listed.push({ slug, name: m.name ?? slug });
	console.log(`plugins/${slug}/assets: icon.svg, icon.png, banner.png`);
}
mkdirSync(join(root, "assets"), { recursive: true });
await png(socialSvg(listed), join(root, "assets/social-preview.png"));
console.log("assets/social-preview.png");
