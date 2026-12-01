/**
 * An in-memory EmDash `PluginContext` for unit tests that import a plugin's source directly (in Node, so
 * coverage can see it). It follows the host's documented semantics where tests depend on them:
 *
 * - storage refuses `where` and `orderBy` on fields the manifest doesn't index (as the host does);
 * - `query` orders by the given fields (nulls after values ascending, before them descending), then by id,
 *   pages with an opaque cursor, and clamps `limit` to 1–100 (default 50);
 * - `compareAndSet`/`compareAndDelete`/`updateIf` use revisions and guards like the host;
 * - every host call is counted, so a test can assert a route stays within the sandbox's call budget.
 *
 * The sandbox tests (`tests/plugin.test.ts`, run through EmDash's real host on workerd) stay the source of
 * truth for host behaviour; these tests are for covering the plugin's own logic quickly and thoroughly.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Json = unknown;
type WhereValue = string | number | boolean | null | { gt?: number | string; gte?: number | string; lt?: number | string; lte?: number | string } | { in: Array<string | number> } | { startsWith: string };
type Where = Record<string, WhereValue>;
type Index = string | string[];
export type StorageDecl = Record<string, { indexes?: Index[]; uniqueIndexes?: Index[] }>;

export interface TestContextOptions {
	/** The plugin's folder: storage declarations and id/version are read from its emdash-plugin.jsonc. */
	dir?: string;
	/** Or give the storage declarations directly. */
	storage?: StorageDecl;
	id?: string;
	version?: string;
	settings?: Record<string, unknown>;
	site?: { name?: string; url?: string; locale?: string };
	/** Answers `ctx.http.fetch`. Leave out to make the plugin run without network access. */
	fetch?: (url: string, init?: RequestInit) => Promise<Response> | Response;
	/** Give the context `ctx.email` (captures messages in `sent`). Default true. */
	email?: boolean;
	/** Entries `ctx.content` serves, by collection. */
	content?: Record<string, Array<Record<string, unknown> & { id: string }>>;
	/** Public addresses `ctx.content.getPublicUrl` returns, keyed `collection:id`. */
	publicUrls?: Record<string, string>;
	/** Give the context `ctx.schema` (as `schema:read` does): its collections are those in `content`. Default false. */
	schema?: boolean;
	/** Fix the clock for revision and cursor ordering. Defaults to a counter. */
	now?: () => number;
}

/** JSONC → JSON for reading manifests (comments and trailing commas). */
export function parseJsonc(text: string): any {
	let out = "";
	for (let i = 0; i < text.length; i++) {
		const c = text[i]!;
		if (c === '"') {
			let j = i + 1;
			while (j < text.length && text[j] !== '"') j += text[j] === "\\" ? 2 : 1;
			out += text.slice(i, j + 1);
			i = j;
		} else if (c === "/" && text[i + 1] === "/") {
			while (i < text.length && text[i] !== "\n") i++;
			out += "\n";
		} else if (c === "/" && text[i + 1] === "*") i = text.indexOf("*/", i + 2) + 1;
		else out += c;
	}
	return JSON.parse(out.replace(/,(\s*[}\]])/g, "$1"));
}

export function readManifest(dir: string): any {
	return parseJsonc(readFileSync(join(dir, "emdash-plugin.jsonc"), "utf8"));
}

export class StorageQueryError extends Error {}

const clone = <T>(v: T): T => (v === undefined ? v : structuredClone(v));
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The comparable value of a field, as SQLite's json_extract would give it. */
const fieldOf = (doc: Json, field: string): unknown => {
	let cur: unknown = doc;
	for (const part of field.split(".")) cur = isObj(cur) ? cur[part] : undefined;
	return cur === undefined ? null : cur;
};

function cmp(a: unknown, b: unknown): number {
	if (typeof a === "number" && typeof b === "number") return a - b;
	if (typeof a === "boolean" || typeof b === "boolean") return Number(a) - Number(b);
	const x = String(a);
	const y = String(b);
	return x < y ? -1 : x > y ? 1 : 0;
}

export function matches(doc: Json, where: Where): boolean {
	for (const [field, cond] of Object.entries(where)) {
		const v = fieldOf(doc, field);
		if (cond === null) {
			if (v !== null) return false;
		} else if (typeof cond !== "object") {
			if (v === null || v !== cond) return false;
		} else if ("in" in cond) {
			if (!cond.in.some((x) => x === v)) return false;
		} else if ("startsWith" in cond) {
			if (typeof v !== "string" || !v.startsWith(cond.startsWith)) return false;
		} else {
			if (v === null) return false;
			if (cond.gt !== undefined && !(cmp(v, cond.gt) > 0)) return false;
			if (cond.gte !== undefined && !(cmp(v, cond.gte) >= 0)) return false;
			if (cond.lt !== undefined && !(cmp(v, cond.lt) < 0)) return false;
			if (cond.lte !== undefined && !(cmp(v, cond.lte) <= 0)) return false;
		}
	}
	return true;
}

export class Calls {
	count = 0;
	readonly log: string[] = [];
	hit(name: string) {
		this.count++;
		this.log.push(name);
	}
	reset() {
		this.count = 0;
		this.log.length = 0;
	}
}

interface Row {
	data: Json;
	revision: number;
	created: number;
}

export class MemoryCollection<T = Json> {
	readonly rows = new Map<string, Row>();
	private readonly indexed: Set<string>;
	private readonly unique: string[][];

	constructor(
		readonly name: string,
		decl: { indexes?: Index[]; uniqueIndexes?: Index[] },
		private readonly calls: Calls,
		private readonly clock: () => number,
	) {
		this.indexed = new Set([...(decl.indexes ?? []), ...(decl.uniqueIndexes ?? [])].flatMap((i) => (Array.isArray(i) ? i : [i])));
		this.unique = (decl.uniqueIndexes ?? []).map((i) => (Array.isArray(i) ? i : [i]));
	}

	private checkWhere(where: Where | undefined) {
		for (const f of Object.keys(where ?? {})) if (!this.indexed.has(f)) throw new StorageQueryError(`Cannot query on non-indexed field '${f}' in ${this.name}.`);
	}

	private checkUnique(id: string, data: Json) {
		for (const fields of this.unique) {
			const key = fields.map((f) => JSON.stringify(fieldOf(data, f))).join("|");
			if (fields.every((f) => fieldOf(data, f) === null)) continue;
			for (const [other, row] of this.rows) if (other !== id && fields.map((f) => JSON.stringify(fieldOf(row.data, f))).join("|") === key) throw new Error(`UNIQUE constraint failed: ${this.name}.${fields.join("+")}`);
		}
	}

	private write(id: string, data: Json) {
		this.checkUnique(id, data);
		const prev = this.rows.get(id);
		this.rows.set(id, { data: clone(data), revision: (prev?.revision ?? 0) + 1, created: prev?.created ?? this.clock() });
		return this.rows.get(id)!;
	}

	async get(id: string): Promise<T | null> {
		this.calls.hit(`storage.${this.name}.get`);
		const r = this.rows.get(id);
		return r ? (clone(r.data) as T) : null;
	}
	async put(id: string, data: T): Promise<void> {
		this.calls.hit(`storage.${this.name}.put`);
		this.write(id, data);
	}
	async delete(id: string): Promise<boolean> {
		this.calls.hit(`storage.${this.name}.delete`);
		return this.rows.delete(id);
	}
	async exists(id: string): Promise<boolean> {
		this.calls.hit(`storage.${this.name}.exists`);
		return this.rows.has(id);
	}
	async getVersioned(id: string): Promise<{ value: T; revision: string } | null> {
		this.calls.hit(`storage.${this.name}.getVersioned`);
		const r = this.rows.get(id);
		return r ? { value: clone(r.data) as T, revision: `${id}@${r.revision}` } : null;
	}
	async compareAndSet(id: string, expected: string | null, data: T): Promise<{ applied: true; revision: string } | { applied: false }> {
		this.calls.hit(`storage.${this.name}.compareAndSet`);
		const r = this.rows.get(id);
		if (expected === null ? r : !r || `${id}@${r.revision}` !== expected) return { applied: false };
		const w = this.write(id, data);
		return { applied: true, revision: `${id}@${w.revision}` };
	}
	async compareAndDelete(id: string, expected: string): Promise<{ applied: boolean }> {
		this.calls.hit(`storage.${this.name}.compareAndDelete`);
		const r = this.rows.get(id);
		if (!r || `${id}@${r.revision}` !== expected) return { applied: false };
		this.rows.delete(id);
		return { applied: true };
	}
	async getMany(ids: string[]): Promise<Map<string, T>> {
		this.calls.hit(`storage.${this.name}.getMany`);
		const out = new Map<string, T>();
		for (const id of ids) {
			const r = this.rows.get(id);
			if (r) out.set(id, clone(r.data) as T);
		}
		return out;
	}
	async putMany(items: Array<{ id: string; data: T }>): Promise<void> {
		this.calls.hit(`storage.${this.name}.putMany`);
		for (const { id, data } of items) this.write(id, data);
	}
	async deleteMany(ids: string[]): Promise<number> {
		this.calls.hit(`storage.${this.name}.deleteMany`);
		let n = 0;
		for (const id of ids) if (this.rows.delete(id)) n++;
		return n;
	}
	async count(where?: Where): Promise<number> {
		this.calls.hit(`storage.${this.name}.count`);
		this.checkWhere(where);
		let n = 0;
		for (const r of this.rows.values()) if (matches(r.data, where ?? {})) n++;
		return n;
	}
	async query(options: { where?: Where; orderBy?: Record<string, "asc" | "desc">; limit?: number; cursor?: string } = {}) {
		this.calls.hit(`storage.${this.name}.query`);
		const where = options.where ?? {};
		const orderBy = Object.entries(options.orderBy ?? {});
		this.checkWhere(where);
		for (const [f] of orderBy) if (!this.indexed.has(f)) throw new StorageQueryError(`Cannot order by non-indexed field '${f}' in ${this.name}.`);
		if (options.cursor && new Set(orderBy.map(([, d]) => d)).size > 1) throw new StorageQueryError("Cursor pagination requires every orderBy field to share one direction.");
		const limit = Math.max(1, Math.min(options.limit ?? 50, 100));
		const sorted = [...this.rows].filter(([, r]) => matches(r.data, where));
		const desc = orderBy[0]?.[1] === "desc";
		const order = (a: [string, Row], b: [string, Row]) => {
			// Ids are unique, so two rows never tie on id.
			if (!orderBy.length) return a[1].created - b[1].created || (a[0] < b[0] ? -1 : 1);
			for (const [f, dir] of orderBy) {
				const x = fieldOf(a[1].data, f);
				const y = fieldOf(b[1].data, f);
				const sign = dir === "desc" ? -1 : 1;
				// Nulls rank after values ascending (and so before them descending), as the host's nullRank does.
				if ((x === null) !== (y === null)) return (x === null ? 1 : -1) * sign;
				if (x !== null && y !== null) {
					const c = cmp(x, y);
					if (c) return c * sign;
				}
			}
			return (a[0] < b[0] ? -1 : 1) * (desc ? -1 : 1);
		};
		sorted.sort(order);
		let start = 0;
		if (options.cursor) {
			const after = decodeCursor(options.cursor);
			const i = sorted.findIndex(([id]) => id === after);
			if (i === -1) {
				// The host keeps paging past a row that has since been deleted, by its sort position.
				const gone = { data: decodeCursorData(options.cursor), revision: 0, created: decodeCursorCreated(options.cursor) };
				start = sorted.findIndex((r) => order([after, gone], r) < 0);
				if (start === -1) start = sorted.length;
			} else start = i + 1;
		}
		const page = sorted.slice(start, start + limit + 1);
		const hasMore = page.length > limit;
		const items = page.slice(0, limit).map(([id, r]) => ({ id, data: clone(r.data) as T }));
		const last = hasMore ? page[limit - 1] : undefined;
		return { items, hasMore, cursor: last ? encodeCursor(last[0], last[1]) : undefined };
	}
	async updateIf(id: string, args: { where: Where; set?: Partial<T>; delta?: Record<string, { inc: number } | { dec: number }> }): Promise<{ applied: true; data: T } | { applied: false }> {
		this.calls.hit(`storage.${this.name}.updateIf`);
		// Like the host: the guard is checked on one row by id, so its fields needn't be indexed; an empty `in` never matches.
		for (const v of Object.values(args.where)) if (v && typeof v === "object" && "in" in v && v.in.length === 0) return { applied: false };
		const r = this.rows.get(id);
		if (!r || !isObj(r.data) || !matches(r.data, args.where)) return { applied: false };
		const next: Record<string, unknown> = { ...(r.data as object), ...(args.set ?? {}) };
		for (const [f, d] of Object.entries(args.delta ?? {})) {
			const base = next[f] ?? 0;
			if (typeof base !== "number" || !Number.isSafeInteger(base)) return { applied: false };
			const value = base + ("inc" in d ? d.inc : -d.dec);
			if (!Number.isSafeInteger(value)) return { applied: false };
			next[f] = value;
		}
		const w = this.write(id, next);
		return { applied: true, data: clone(w.data) as T };
	}

	/** Test helpers (not host calls). */
	all(): Array<{ id: string; data: T }> {
		return [...this.rows].map(([id, r]) => ({ id, data: clone(r.data) as T }));
	}
}

const encodeCursor = (id: string, r: Row) => btoa(JSON.stringify({ id, data: r.data, created: r.created }));
const decodeCursor = (c: string): string => {
	try {
		return String(JSON.parse(atob(c)).id);
	} catch {
		throw new Error(`Invalid cursor: ${c}`);
	}
};
const decodeCursorData = (c: string): Json => JSON.parse(atob(c)).data;
const decodeCursorCreated = (c: string): number => Number(JSON.parse(atob(c)).created);

export class MemoryKv {
	readonly rows = new Map<string, { value: unknown; revision: number }>();
	constructor(private readonly calls: Calls) {}
	async get<T>(key: string): Promise<T | null> {
		this.calls.hit("kv.get");
		return this.rows.has(key) ? (clone(this.rows.get(key)!.value) as T) : null;
	}
	async getVersioned<T>(key: string): Promise<{ value: T; revision: string } | null> {
		this.calls.hit("kv.getVersioned");
		const r = this.rows.get(key);
		return r ? { value: clone(r.value) as T, revision: `${key}@${r.revision}` } : null;
	}
	async compareAndSet(key: string, expected: string | null, value: unknown) {
		this.calls.hit("kv.compareAndSet");
		const r = this.rows.get(key);
		if (expected === null ? r : !r || `${key}@${r.revision}` !== expected) return { applied: false as const };
		const revision = (r?.revision ?? 0) + 1;
		this.rows.set(key, { value: clone(value), revision });
		return { applied: true as const, revision: `${key}@${revision}` };
	}
	async compareAndDelete(key: string, expected: string) {
		this.calls.hit("kv.compareAndDelete");
		const r = this.rows.get(key);
		if (!r || `${key}@${r.revision}` !== expected) return { applied: false };
		this.rows.delete(key);
		return { applied: true };
	}
	async set(key: string, value: unknown): Promise<void> {
		this.calls.hit("kv.set");
		this.rows.set(key, { value: clone(value), revision: (this.rows.get(key)?.revision ?? 0) + 1 });
	}
	async delete(key: string): Promise<boolean> {
		this.calls.hit("kv.delete");
		return this.rows.delete(key);
	}
	async list(prefix = ""): Promise<Array<{ key: string; value: unknown }>> {
		this.calls.hit("kv.list");
		return [...this.rows].filter(([k]) => k.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, r]) => ({ key, value: clone(r.value) }));
	}
	/** Test helper (not a host call). */
	keys(prefix = ""): string[] {
		return [...this.rows.keys()].filter((k) => k.startsWith(prefix)).sort();
	}
}

export interface SentEmail {
	to: string;
	subject: string;
	text: string;
	html?: string;
	[k: string]: unknown;
}

export interface TestContext {
	ctx: any;
	calls: Calls;
	storage: Record<string, MemoryCollection>;
	kv: MemoryKv;
	settings: Map<string, unknown>;
	sent: SentEmail[];
	logs: Array<{ level: string; message: string; data?: unknown }>;
	requests: Array<{ url: string; init?: RequestInit }>;
	content: Map<string, Map<string, Record<string, unknown>>>;
	cron: Map<string, { schedule: string; data?: Record<string, unknown> }>;
}

let tick = 0;

/** A fresh plugin context. `ctx` is what a hook or route handler receives. */
export function createTestContext(opts: TestContextOptions = {}): TestContext {
	const manifest = opts.dir ? readManifest(opts.dir) : {};
	const decl: StorageDecl = opts.storage ?? manifest.storage ?? {};
	const calls = new Calls();
	const clock = opts.now ?? (() => ++tick);
	const storage = Object.fromEntries(Object.entries(decl).map(([name, d]) => [name, new MemoryCollection(name, d, calls, clock)]));
	const kv = new MemoryKv(calls);
	const settings = new Map<string, unknown>(Object.entries(opts.settings ?? {}));
	const sent: SentEmail[] = [];
	const logs: TestContext["logs"] = [];
	const requests: TestContext["requests"] = [];
	const cron = new Map<string, { schedule: string; data?: Record<string, unknown> }>();
	const content = new Map<string, Map<string, Record<string, unknown>>>();
	for (const [col, items] of Object.entries(opts.content ?? {})) content.set(col, new Map(items.map((i) => [i.id, clone(i)])));
	const site = { name: opts.site?.name ?? "Example", url: opts.site?.url ?? "https://example.com", locale: opts.site?.locale ?? "en", trailingSlash: "ignore" as const };
	const log = (level: string) => (message: string, data?: unknown) => {
		logs.push({ level, message, data });
	};

	const ctx: any = {
		plugin: { id: opts.id ?? manifest.slug ?? "test", version: opts.version ?? manifest.version ?? "0.0.0" },
		storage,
		kv,
		settings: {
			async get(key: string) {
				calls.hit("settings.get");
				return settings.has(key) ? clone(settings.get(key)) : null;
			},
			async set(key: string, value: unknown) {
				calls.hit("settings.set");
				settings.set(key, clone(value));
			},
			async delete(key: string) {
				calls.hit("settings.delete");
				return settings.delete(key);
			},
			async list(prefix = "") {
				calls.hit("settings.list");
				return [...settings].filter(([k]) => k.startsWith(prefix)).map(([key, value]) => ({ key, value: clone(value) }));
			},
			async getVersioned(key: string) {
				calls.hit("settings.getVersioned");
				return settings.has(key) ? { value: clone(settings.get(key)), revision: `s:${key}` } : null;
			},
		},
		log: { debug: log("debug"), info: log("info"), warn: log("warn"), error: log("error") },
		site,
		url: (path: string) => new URL(path, site.url).toString(),
		cron: {
			async schedule(name: string, o: { schedule: string; data?: Record<string, unknown> }) {
				calls.hit("cron.schedule");
				cron.set(name, o);
			},
			async cancel(name: string) {
				calls.hit("cron.cancel");
				cron.delete(name);
			},
			async list() {
				calls.hit("cron.list");
				return [...cron].map(([name, o]) => ({ name, ...o }));
			},
		},
		content: {
			async get(collection: string, id: string) {
				calls.hit("content.get");
				const item = content.get(collection)?.get(id);
				return item ? clone(item) : null;
			},
			async list(collection: string, o: { limit?: number; cursor?: string } = {}) {
				calls.hit("content.list");
				const all = [...(content.get(collection)?.values() ?? [])];
				const start = o.cursor ? Number(o.cursor) : 0;
				const limit = Math.max(1, Math.min(o.limit ?? 50, 100));
				const items = all.slice(start, start + limit).map(clone);
				const hasMore = start + limit < all.length;
				return { items, hasMore, cursor: hasMore ? String(start + limit) : undefined };
			},
			async getPublicUrl(collection: string, id: string) {
				calls.hit("content.getPublicUrl");
				return opts.publicUrls?.[`${collection}:${id}`] ?? null;
			},
		},
	};
	if (opts.schema) {
		const info = (slug: string) => ({ slug, label: slug, labelSingular: null, description: null, supports: [], hasSeo: false, titleField: null, dateField: null, urlPattern: null, routable: false, hidden: false, fields: [] });
		ctx.schema = {
			async listCollections() {
				calls.hit("schema.listCollections");
				return [...content.keys()].map(info);
			},
			async getCollection(slug: string) {
				calls.hit("schema.getCollection");
				return content.has(slug) ? info(slug) : null;
			},
		};
	}
	if (opts.email !== false)
		ctx.email = {
			async send(message: SentEmail) {
				calls.hit("email.send");
				sent.push(clone(message));
			},
		};
	if (opts.fetch) {
		const answer = opts.fetch;
		ctx.http = {
			async fetch(url: string, init?: RequestInit) {
				calls.hit("http.fetch");
				requests.push({ url, init });
				return answer(url, init);
			},
		};
	}
	return { ctx, calls, storage, kv, settings, sent, logs, requests, content, cron };
}

/** A route's handler from a plugin's `routes`, whether given bare or in the config form. */
export function routeHandler(plugin: { routes?: Record<string, unknown> }, name: string): (routeCtx: any, ctx: any) => Promise<unknown> {
	const entry = plugin.routes?.[name] as any;
	if (!entry) throw new Error(`No route "${name}"`);
	return typeof entry === "function" ? entry : entry.handler;
}

export interface CallOptions {
	user?: { id: string; email?: string; name?: string; role?: number };
	headers?: Record<string, string>;
	method?: string;
	url?: string;
	ui?: unknown;
	requestMeta?: unknown;
}

/** Calls a route as the host would: `routeCtx` (input, request, user) and the plugin context. */
export async function callRoute(t: TestContext, plugin: { routes?: Record<string, unknown> }, name: string, input: unknown = {}, o: CallOptions = {}): Promise<any> {
	const routeCtx = {
		input,
		request: { url: o.url ?? `${t.ctx.site.url}/_emdash/api/plugins/${t.ctx.plugin.id}/${name}`, method: o.method ?? "POST", headers: o.headers ?? {} },
		user: o.user,
		ui: o.ui,
		requestMeta: o.requestMeta,
	};
	return routeHandler(plugin, name)(routeCtx, t.ctx);
}

/** Runs a hook as the host would. */
export async function runHook(t: TestContext, plugin: { hooks?: Record<string, unknown> }, name: string, event: unknown = {}): Promise<any> {
	const entry = plugin.hooks?.[name] as any;
	if (!entry) throw new Error(`No hook "${name}"`);
	const fn = typeof entry === "function" ? entry : entry.handler;
	return fn(event, t.ctx);
}

export const ADMIN = { id: "user_admin", email: "admin@example.com", name: "Admin", role: 50, createdAt: "2026-01-01" };
export const EDITOR = { id: "user_editor", email: "ed@example.com", name: "Ed", role: 40, createdAt: "2026-01-01" };
