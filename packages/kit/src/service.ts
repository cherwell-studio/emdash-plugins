import type { PluginContext } from "emdash/plugin";

import { Refusal, type Result } from "./result";

/**
 * Plugin-to-plugin calls. EmDash gives each plugin its own storage and no way
 * to call another plugin, so a plugin that builds on another (Memberships on
 * the CRM) posts to that plugin's routes on the site's own address, with a
 * key both plugins hold. See docs/crm-service.md.
 *
 * Manifest needs: capability `network:request:unrestricted` (the site's own
 * host isn't known when the plugin is built).
 */

export const SERVICE_KEY_HEADER = "x-crm-service-key";

export type ServiceCall = <T extends object = Record<string, never>>(route: string, body?: unknown) => Promise<T>;

/**
 * A caller for one plugin's `service/*` routes. Each call is one host call.
 * A refusal from the other side is thrown as a `Refusal` with its code, so
 * route handlers report it as they would their own; a missing key, no
 * network access or an answer that isn't a result throws `UNAVAILABLE`.
 */
export function pluginService(ctx: PluginContext, plugin: string, key: string | null | undefined, header = SERVICE_KEY_HEADER): ServiceCall {
	return async <T extends object>(route: string, body: unknown = {}) => {
		if (!key || !ctx.http) throw new Refusal("UNAVAILABLE");
		const url = `${ctx.site.url.replace(/\/$/, "")}/_emdash/api/plugins/${plugin}/service/${route}`;
		let data: unknown;
		try {
			const res = await ctx.http.fetch(url, { method: "POST", headers: { "content-type": "application/json", [header]: key }, body: JSON.stringify(body ?? {}) });
			data = await res.json();
		} catch {
			throw new Refusal("UNAVAILABLE");
		}
		// EmDash wraps route answers as { data: … }; accept the bare result too.
		const result = (data && typeof data === "object" && !("ok" in data) && "data" in data ? (data as { data: unknown }).data : data) as Result<T> | null;
		if (!result || typeof result !== "object" || typeof result.ok !== "boolean") throw new Refusal("UNAVAILABLE");
		if (!result.ok) throw new Refusal(result.error);
		const { ok: _ok, ...rest } = result as { ok: true } & T;
		return rest as unknown as T;
	};
}

/** The CRM's service API. */
export const crmService = (ctx: PluginContext, key: string | null | undefined) => pluginService(ctx, "crm", key);
