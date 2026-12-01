import type { PluginContext } from "emdash/plugin";

const TRUE = new Set(["true", "1", "on", "yes"]);

/**
 * All of a plugin's settings in one host call, with typed defaults. Read it
 * once per invocation and pass it down, rather than calling settings.get per
 * key (each get is a subrequest in the sandbox).
 */
export type SettingBounds<T> = Partial<Record<keyof T, { min?: number; max?: number }>>;

/**
 * `bounds` clamps numeric settings into range (the host doesn't range-check values saved through its
 * API): `loadSettings(ctx, { auditDays: 365 }, { auditDays: { min: 1, max: 3650 } })`. Without bounds,
 * nothing is clamped. A value that isn't a number keeps the default.
 */
export async function loadSettings<T extends Record<string, unknown>>(ctx: PluginContext, defaults: T, bounds?: SettingBounds<T>): Promise<T> {
	let rows: Array<{ key: string; value: unknown }>;
	try {
		rows = await ctx.settings.list();
	} catch {
		// One undecodable value (e.g. a secret setting a later version no longer
		// declares) makes list() throw for all of them. Fall back to reading the
		// declared keys one by one, skipping any that fail. Never remove a
		// secret setting from a manifest: deprecate it instead.
		rows = [];
		for (const key of Object.keys(defaults)) {
			try {
				const value = await ctx.settings.get(key);
				if (value !== null && value !== undefined) rows.push({ key, value });
			} catch {
				/* unreadable: use the default */
			}
		}
		ctx.log.warn("Plugin settings couldn't all be read; using per-key reads", {});
	}
	const out: Record<string, unknown> = { ...defaults };
	for (const { key, value } of rows) {
		const k = key.startsWith("settings:") ? key.slice("settings:".length) : key;
		if (!(k in defaults) || value === null || value === undefined || value === "") continue;
		const d = defaults[k];
		if (typeof d === "number") {
			// Only numbers and numeric strings: Number("  "), Number(true) and Number([]) would all pass as 0 or 1.
			const n = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value.trim()) : Number.NaN;
			const range = (bounds as Record<string, { min?: number; max?: number } | undefined> | undefined)?.[k];
			const min = Number.isFinite(range?.min) ? range!.min! : -Infinity;
			const max = Number.isFinite(range?.max) ? range!.max! : Infinity;
			if (Number.isFinite(n)) out[k] = Math.min(Math.max(n, min), max);
		} else if (typeof d === "boolean") out[k] = value === true || value === 1 || (typeof value === "string" && TRUE.has(value.trim().toLowerCase()));
		else if (typeof d === "string" && (typeof value === "number" || typeof value === "boolean")) out[k] = String(value);
		else out[k] = value;
	}
	return out as T;
}

/** "a, b ,c" → ["a","b","c"] */
export const list = (s: unknown): string[] =>
	String(s ?? "")
		.split(",")
		.map((x) => x.trim())
		.filter(Boolean);

export function json<T>(raw: unknown, fallback: T): T {
	if (typeof raw !== "string" || !raw.trim()) return fallback;
	try {
		return JSON.parse(raw) as T;
	} catch {
		return fallback;
	}
}
