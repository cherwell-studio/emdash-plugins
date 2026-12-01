/**
 * Site side of the Newsletter: three small pages call these helpers.
 *
 *   // src/pages/newsletter/subscribe.ts (the signup form posts here)
 *   import { newsletter } from "@cherwell/emdash-newsletter/astro";
 *   export const POST = (ctx) => newsletter(ctx).subscribeFromForm();
 *
 *   // src/pages/newsletter/confirm.astro: GET shows a "Confirm" button (so
 *   // mail scanners that follow links confirm nobody); the button POSTs back.
 *   const nl = newsletter(Astro);
 *   const result = Astro.request.method === "POST" ? await nl.confirmFromForm() : null;
 *
 *   // src/pages/newsletter/manage.astro: the preference centre.
 *   const prefs = await nl.preferences();             // from ?s=&k=
 *   if (Astro.request.method === "POST") await nl.updateFromForm();
 *
 * Calls run in-process through EmDash, so they don't leave the Worker.
 */

type Call = (id: string, method: string, path: string, req: Request) => Promise<{ data?: unknown } | unknown>;

interface PageContext {
	request: Request;
	url: URL;
	locals: Record<string, unknown> & { emdash?: { handlePublicPluginApiRoute?: Call } };
	redirect?: (to: string, status?: number) => Response;
}

export interface NewsletterOptions {
	/** Plugin id, if installed under another one. */
	pluginId?: string;
	/** Where the signup form goes afterwards (default: the plugin's "thanks" page setting is used by the form's `next` field, else this). */
	thanks?: string;
}

export interface Preferences {
	email: string;
	status: "pending" | "confirmed" | "unsubscribed" | "paused";
	topics: string[];
	frequency: "all" | "digest";
	pausedUntil: string | null;
	available: string[];
}

type Result<T> = ({ ok: true } & T) | { ok: false; error: string; fields?: Record<string, string> };

const FORWARD = ["cf-connecting-ip", "x-forwarded-for", "x-real-ip", "user-agent", "referer"];

export function newsletter(ctx: PageContext, opts: NewsletterOptions = {}) {
	const pluginId = opts.pluginId ?? "newsletter";

	async function call<T>(route: string, method: "GET" | "POST", body?: Record<string, unknown>): Promise<Result<T>> {
		const fn = ctx.locals.emdash?.handlePublicPluginApiRoute;
		if (!fn) return { ok: false, error: "UNAVAILABLE" };
		const url = new URL(ctx.request.url);
		url.pathname = `/_emdash/api/plugins/${pluginId}/${route}`;
		url.search = method === "GET" && body ? new URLSearchParams(body as Record<string, string>).toString() : "";
		const headers = new Headers({ "content-type": "application/json" });
		for (const h of FORWARD) {
			const v = ctx.request.headers.get(h);
			if (v) headers.set(h, v);
		}
		const req = new Request(url, { method, headers, ...(method === "POST" ? { body: JSON.stringify(body ?? {}) } : {}) });
		const res = (await fn(pluginId, method, `/${route}`, req)) as { data?: unknown };
		return ((res && typeof res === "object" && "data" in res ? res.data : res) ?? { ok: false, error: "UNAVAILABLE" }) as Result<T>;
	}

	const form = async () => {
		try {
			return await ctx.request.formData();
		} catch {
			return new FormData();
		}
	};
	const q = (k: string) => ctx.url.searchParams.get(k) ?? "";

	return {
		/** Sign someone up. Always resolves the same way for new and known addresses. */
		subscribe(input: { email: string; name?: string; topics?: string[]; source?: string; turnstileToken?: string; website?: string; custom?: Record<string, unknown> }) {
			return call<Record<string, never>>("subscribe", "POST", { ...input, origin: ctx.url.origin });
		},

		/** POST handler for a plain HTML signup form (fields: email, name, topics[], website honeypot, cf-turnstile-response, next). */
		async subscribeFromForm(): Promise<Response> {
			const f = await form();
			const next = String(f.get("next") ?? opts.thanks ?? "/newsletter/thanks");
			await call("subscribe", "POST", {
				email: String(f.get("email") ?? ""),
				name: String(f.get("name") ?? "") || undefined,
				topics: f.getAll("topics").map(String),
				source: ctx.request.headers.get("referer") ?? undefined,
				origin: ctx.url.origin,
				turnstileToken: String(f.get("cf-turnstile-response") ?? "") || undefined,
				website: String(f.get("website") ?? "") || undefined,
			});
			const safe = next.startsWith("/") && !next.startsWith("//") ? next : "/";
			return new Response(null, { status: 303, headers: { location: safe } });
		},

		/** The confirm page's POST: reads s and t from the form (or the query). */
		async confirmFromForm() {
			const f = await form();
			return call<{ manage: string }>("confirm", "POST", { s: String(f.get("s") ?? q("s")), t: String(f.get("t") ?? q("t")) });
		},

		/** The preference centre's current state, from the manage link's s and k. */
		preferences() {
			return call<Preferences>("preferences", "GET", { s: q("s"), k: q("k") });
		},

		/** The preference centre's POST: topics[], frequency, pauseDays, unsubscribe. */
		async updateFromForm() {
			const f = await form();
			const pause = String(f.get("pauseDays") ?? "");
			return call<{ status: string }>("preferences", "POST", {
				s: String(f.get("s") ?? q("s")),
				k: String(f.get("k") ?? q("k")),
				...(f.has("topics") || f.has("topicsShown") ? { topics: f.getAll("topics").map(String) } : {}),
				...(f.get("frequency") ? { frequency: String(f.get("frequency")) } : {}),
				...(pause !== "" ? { pauseDays: Number(pause) } : {}),
				...(f.get("unsubscribe") ? { unsubscribe: true } : {}),
			});
		},

		/** Topics and consent wording for rendering the signup form. */
		config() {
			return call<{ topics: string[]; consentWording: string; turnstile: boolean }>("config", "GET");
		},
	};
}
