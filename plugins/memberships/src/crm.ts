import type { PluginContext } from "emdash/plugin";

import { type Refusal, crmService } from "@cherwell/emdash-kit";
import type { MemberType, Settings } from "./model";

/**
 * The CRM, reached through its service API (docs/crm-service.md in the
 * repository). Memberships never reads the CRM's storage: every
 * organisation or person read and every write goes through here, and each
 * call is one host call (`http.fetch`).
 */

export interface CrmOrg {
	id: string;
	name: string;
	status: string;
	plans?: Record<string, string>;
}
export interface CrmMember {
	personId: string;
	name: string;
	email: string;
	role: string;
	primary: boolean;
}
export interface CrmPerson {
	id: string;
	name: string;
	email: string;
}
export interface OrgUpdate {
	id: string;
	actor: string;
	plans?: Record<string, string>;
	/** When each active plan renews (YYYY-MM-DD), per scope. */
	renewals?: Record<string, string>;
	status?: string;
	statusFrom?: string[];
}
export interface Activity {
	orgId: string;
	kind: "system" | "email";
	text: string;
	by: string;
	visibleToMember: boolean;
}
export interface Record_ {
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
		organisation: (id: string, people = false) => call<{ organisation: CrmOrg | null; people?: CrmMember[] }>("organisation", { id, ...(people ? { people: true } : {}) }),
		person: (id: string) => call<{ person: CrmPerson | null }>("person", { id }),
		config: () => call<{ billingRole: string }>("config"),
		organisations: (q: string) => call<{ organisations: Array<{ id: string; name: string; status: string }>; cursor: string | null }>("organisations", { q }),
		updateOrganisation: (input: OrgUpdate) => call<{ status: string }>("organisation/update", input),
		activity: (input: Activity) => call("activity", input),
		record: (input: Record_) => call("record", input),
	};
}
export type Crm = ReturnType<typeof crm>;

/** The member's name, or null when the CRM has no such organisation or person. */
export async function memberName(c: Crm, type: MemberType, id: string): Promise<string | null> {
	if (type === "organisation") return (await c.organisation(id)).organisation?.name ?? null;
	return (await c.person(id)).person?.name ?? null;
}

/**
 * Timeline lines and audit records are worth having but not worth failing
 * a payment or a cron run over: if the CRM can't take one, it's logged.
 */
export async function quietly(ctx: PluginContext, what: string, fn: () => Promise<unknown>) {
	try {
		await fn();
	} catch (err) {
		// The CRM client only ever throws a Refusal (a network failure is UNAVAILABLE).
		ctx.log.warn("CRM call failed", { what, code: (err as Refusal).code });
	}
}
