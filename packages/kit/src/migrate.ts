import type { PluginContext } from "emdash/plugin";

/**
 * Stored-data versions. Each plugin lists its migrations in order; on
 * `plugin:activate` (and lazily before a route that needs the new shape)
 * the ones above the stored version run, one per call, so a slow
 * migration never blows the call budget. Migrations must be idempotent and
 * bounded; a migration that needs many rows keeps its own cursor in KV and
 * returns false until done.
 */

export type Migration = (ctx: PluginContext) => Promise<boolean>;

const KEY = "kit:schemaVersion";

export async function migrate(ctx: PluginContext, migrations: Migration[]): Promise<{ version: number; done: boolean }> {
	const current = (await ctx.kv.get<number>(KEY)) ?? 0;
	if (current >= migrations.length) return { version: current, done: true };
	const finished = await migrations[current]!(ctx);
	if (!finished) return { version: current, done: false };
	await ctx.kv.set(KEY, current + 1);
	return { version: current + 1, done: current + 1 >= migrations.length };
}

export async function schemaVersion(ctx: PluginContext) {
	return (await ctx.kv.get<number>(KEY)) ?? 0;
}
