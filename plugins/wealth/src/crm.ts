import type { PluginContext } from "emdash/plugin";

import { type Refusal, crmService } from "@cherwell/emdash-kit";
import type { Settings } from "./model";

/**
 * The CRM, reached through its service API (docs/crm-service.md in the
 * repository). Wealth never reads the CRM's storage: every client lookup,
 * timeline line and audit record goes through here, and each call is one host
 * call (`http.fetch`). A refusal is thrown as a Refusal; a network failure or
 * missing key as UNAVAILABLE.
 */

export interface CrmOrg {
	id: string;
	name: string;
	status: string;
}

export interface CrmActivity {
	orgId: string;
	kind: "note" | "system";
	text: string;
	by: string;
	visibleToMember: boolean;
}

export interface CrmRecord {
	actor: string;
	action: string;
	target: string;
	before?: unknown;
	after?: unknown;
	event?: string;
	data?: unknown;
}

export function crm(ctx: PluginContext, s: Settings) {
	const call = crmService(ctx, s.crmKey);
	return {
		organisation: (id: string) => call<{ organisation: CrmOrg | null }>("organisation", { id }),
		organisations: (q: string) => call<{ organisations: Array<{ id: string; name: string; status: string }>; cursor: string | null }>("organisations", { q }),
		activity: (input: CrmActivity) => call("activity", input),
		record: (input: CrmRecord) => call("record", input),
	};
}
export type Crm = ReturnType<typeof crm>;

/**
 * Timeline lines and audit records are worth having but not worth failing a
 * saved plan over: if the CRM can't take one, it's logged.
 */
export async function quietly(ctx: PluginContext, what: string, fn: () => Promise<unknown>) {
	try {
		await fn();
	} catch (err) {
		// The CRM client only ever throws a Refusal (a network failure is UNAVAILABLE).
		ctx.log.warn("CRM call failed", { what, code: (err as Refusal).code });
	}
}
