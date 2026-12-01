import type { PluginContext } from "emdash/plugin";

/**
 * All of a plugin's settings in one host call, with typed defaults. Read it
 * once per invocation and pass it down, rather than calling settings.get per
 * key (each get is a subrequest in the sandbox).
 */
export async function loadSettings<T extends Record<string, unknown>>(ctx: PluginContext, defaults: T): Promise<T> {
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
			const n = Number(value);
			if (Number.isFinite(n)) out[k] = n;
		} else if (typeof d === "boolean") out[k] = value === true || value === "true";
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
