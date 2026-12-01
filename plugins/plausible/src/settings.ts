import type { PluginContext } from "emdash/plugin";

import { loadSettings } from "@cherwell/emdash-kit";
import { SETTINGS, type Settings } from "./config";

export { SETTINGS, SCRIPT_PATH, type Settings, type TagConfig, cleanDomain, tagConfig } from "./config";

export const settings = (ctx: PluginContext) => loadSettings(ctx, SETTINGS, { cacheMinutes: { min: 1, max: 1440 } });

/**
 * Pages are drawn far more often than settings change, so the page hook keeps
 * them for a short while in the isolate instead of reading them on every page.
 */
const KEEP_MS = 30_000;
let kept: { at: number; s: Settings } | null = null;

export async function pageSettings(ctx: PluginContext, now = Date.now()): Promise<Settings> {
	if (kept && now - kept.at < KEEP_MS) return kept.s;
	const s = await settings(ctx);
	kept = { at: now, s };
	return s;
}

/** For tests, and after the settings change. */
export function forgetSettings() {
	kept = null;
}
