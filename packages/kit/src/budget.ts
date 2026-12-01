import type { PluginContext } from "emdash/plugin";

/**
 * The call budget. In a Cloudflare sandbox every ctx.storage / kv / settings /
 * content / email / http call crosses a service binding and counts as a
 * subrequest; Worker Loader allows 30 per invocation by default. EmDash's
 * test hosts don't enforce that, so this does: every route, hook and cron
 * run goes through `budgeted()`, which counts host calls, and batch work
 * asks `remaining()` before taking on more.
 *
 * Going over is recorded in KV under `kit:over:<name>` (one write, on the
 * first overrun only) so tests can assert no path ever does.
 */

export const DEFAULT_BUDGET = 28;

const HOST_AREAS = ["storage", "kv", "settings", "content", "email", "http", "media", "schema", "taxonomies", "users", "comments", "redirects", "cron", "bylines"] as const;

export interface Budget {
	readonly used: number;
	readonly limit: number;
	remaining(): number;
	/** True when `n` more calls fit, keeping one spare for bookkeeping. */
	fits(n: number): boolean;
}

interface Counter {
	used: number;
	limit: number;
	over: boolean;
	name: string;
	raw: PluginContext;
}

const COUNTER = Symbol.for("cherwell.kit.budget");

function wrap<T extends object>(target: T, counter: Counter, depth = 0): T {
	return new Proxy(target, {
		get(obj, prop) {
			// Getters run against the real object: one with private fields (or a Map's size) refuses a Proxy.
			const value = Reflect.get(obj, prop);
			// A non-configurable, read-only property must come back as it is (a Proxy invariant), so a frozen
			// host object never throws; symbols (Symbol.iterator, toStringTag…) and Object.prototype's own
			// methods (toString, hasOwnProperty…) aren't host calls, so they pass through uncounted.
			const desc = Reflect.getOwnPropertyDescriptor(obj, prop);
			if (desc && !desc.configurable && desc.writable === false) return value;
			if (typeof prop === "symbol" || (prop in Object.prototype && value === (Object.prototype as Record<string, unknown>)[prop])) {
				return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(obj) : value;
			}
			if (typeof value === "function") {
				return (...args: unknown[]) => {
					counter.used++;
					if (counter.used > counter.limit && !counter.over) {
						counter.over = true;
						void counter.raw.kv.set(`kit:over:${counter.name}`, { used: counter.used, at: new Date().toISOString() }).catch(() => {});
						counter.raw.log.warn("Call budget exceeded", { name: counter.name, used: counter.used });
					}
					return (value as (...a: unknown[]) => unknown).apply(obj, args);
				};
			}
			// ctx.storage.<collection> is an object of methods: wrap one level down.
			if (value && typeof value === "object" && depth < 1) return wrap(value as object, counter, depth + 1);
			return value;
		},
	});
}

/** A context whose host calls are counted against the budget. */
export function budgeted(ctx: PluginContext, name: string, limit = DEFAULT_BUDGET): PluginContext {
	const counter: Counter = { used: 0, limit, over: false, name, raw: ctx };
	const out: Record<string | symbol, unknown> = { [COUNTER]: counter };
	for (const key of Object.keys(ctx) as Array<keyof PluginContext>) {
		const v = ctx[key];
		out[key] = HOST_AREAS.includes(key as (typeof HOST_AREAS)[number]) && v && typeof v === "object" ? wrap(v as object, counter) : v;
	}
	return out as unknown as PluginContext;
}

export function budgetOf(ctx: PluginContext): Budget {
	const c = (ctx as unknown as Record<symbol, Counter | undefined>)[COUNTER];
	const used = c?.used ?? 0;
	const limit = c?.limit ?? Number.MAX_SAFE_INTEGER;
	const remaining = () => (c?.limit ?? limit) - (c?.used ?? used);
	// Closures rather than `this`, so `const { fits } = budgetOf(ctx)` works too.
	return { used, limit, remaining, fits: (n: number) => remaining() - 1 >= n };
}

/**
 * Raise or lower the limit for the rest of this invocation, from a setting.
 * Sites running plugins in-process (no sandbox) or with a higher Worker
 * Loader limit can allow more per run, so batches finish sooner.
 */
export function setBudget(ctx: PluginContext, limit: number) {
	const c = (ctx as unknown as Record<symbol, Counter | undefined>)[COUNTER];
	if (c && Number.isFinite(limit) && limit >= 10) c.limit = Math.min(Math.floor(limit), 10_000);
}

type Handler<A extends unknown[], R> = (...args: [...A, PluginContext]) => Promise<R>;

/** Wrap a route or hook handler so its context is budgeted. The context is the last argument. */
export function guard<A extends unknown[], R>(name: string, handler: Handler<A, R>, limit?: number) {
	return (...args: [...A, PluginContext]): Promise<R> => {
		const ctx = args[args.length - 1] as PluginContext;
		const rest = args.slice(0, -1) as unknown as A;
		return handler(...rest, budgeted(ctx, name, limit));
	};
}
