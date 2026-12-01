/**
 * Site side of CRM and Memberships: claim forms, the claim confirm page,
 * members sign-in, and a typed client for members-area pages.
 *
 *   import { crmClient, submitClaim, confirmClaim, sendSignInLink, finishSignIn } from "@cherwell/emdash-crm/astro";
 *
 * Everything calls the plugin in-process through EmDash's own handlers, so
 * route permissions are enforced as for any request.
 */

interface Handlers {
	handlePluginApiRoute?: (id: string, method: string, path: string, req: Request, user?: unknown) => Promise<{ data?: unknown; error?: { code: string } }>;
	handlePublicPluginApiRoute?: (id: string, method: string, path: string, req: Request) => Promise<{ data?: unknown }>;
}
export interface AstroLike {
	request: Request;
	url: URL;
	locals: { emdash?: Handlers; user?: { id: string; email: string; name: string | null; role: number } } & Record<string, unknown>;
	clientAddress?: string;
}

const PLUGIN = "crm";
type Result<T> = ({ ok: true } & T) | { ok: false; error: string; fields?: Record<string, string> };

function request(ctx: AstroLike, route: string, body: unknown, headers: Record<string, string> = {}) {
	const url = new URL(ctx.request.url);
	url.pathname = `/_emdash/api/plugins/${PLUGIN}/${route}`;
	url.search = "";
	return new Request(url, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body ?? {}) });
}

async function publicCall<T>(ctx: AstroLike, route: string, body: unknown, headers?: Record<string, string>): Promise<Result<T>> {
	const call = ctx.locals.emdash?.handlePublicPluginApiRoute;
	if (!call) return { ok: false, error: "UNAVAILABLE" };
	const res = await call(PLUGIN, "POST", route, request(ctx, route, body, { ...headers, ...(ctx.clientAddress ? { "x-forwarded-for": ctx.clientAddress } : {}) }));
	return (res?.data as Result<T>) ?? { ok: false, error: "UNAVAILABLE" };
}

/** A typed client for members-area pages, acting as the signed-in user. */
export function crmClient(ctx: AstroLike) {
	const call = async <T>(route: string, body: unknown = {}): Promise<Result<T>> => {
		const handler = ctx.locals.emdash?.handlePluginApiRoute;
		if (!ctx.locals.user || !handler) return { ok: false, error: "SIGN_IN_REQUIRED" };
		const res = await handler(PLUGIN, "POST", route, request(ctx, route, body), ctx.locals.user);
		return (res?.data as Result<T>) ?? { ok: false, error: res?.error?.code ?? "UNAVAILABLE" };
	};
	return {
		me: () => call<{ known: boolean; person?: { name: string; email: string }; orgs: MemberOrg[] }>("member/me"),
		organisation: (orgId: string) => call<MemberOrgDetail>("member/org", { orgId }),
		updateOrganisation: (input: { orgId: string; email?: string; phone?: string; website?: string; notifyEmails?: string[] }) => call<object>("member/org/update", input),
		invite: (input: { orgId: string; email: string; name?: string; role: string; jobTitle?: string }) => call<{ email: string }>("member/people/invite", input),
		changeRole: (input: { orgId: string; personId: string; role?: string; remove?: boolean }) => call<object>("member/people/role", input),
		contactTeam: (orgId: string, message: string) => call<object>("member/contact", { orgId, message }),
	};
}

export interface MemberOrg {
	orgId: string;
	orgName: string;
	role: string;
	perms: string[];
	plans: Record<string, string>;
	entries: string[];
	/** Signed member pass for plugins that trust the CRM. */
	pass: string | null;
}

export interface MemberOrgDetail {
	organisation: { id: string; name: string; email: string | null; phone: string | null; website: string | null; entries: string[]; notifyEmails: string[] };
	you: { role: string; perms: string[] };
	people: Array<{ personId: string; name: string; email: string; role: string; jobTitle: string | null; primary: boolean }>;
	memberships: Array<{ plan: string; scope: string; status: string; startsOn: string; renewsOn: string }>;
	timeline: Array<{ kind: string; text: string; by: string | null; at: string }>;
}

/** Send a claim from a site form (FormData or a plain object). Always answers the same way. */
export async function submitClaim(ctx: AstroLike, form: FormData | Record<string, unknown>, entry: string, scope = "") {
	const get = (k: string) => (form instanceof FormData ? form.get(k) : form[k]);
	return publicCall<object>(ctx, "claims/submit", {
		entry,
		scope,
		name: get("name"),
		email: get("email"),
		jobTitle: get("jobTitle") ?? undefined,
		message: get("message") ?? undefined,
		website: get("website") ?? undefined,
		turnstileToken: get("cf-turnstile-response") ?? undefined,
	});
}

/**
 * The page the confirmation email links to should show a button that posts
 * the token back; call this on that POST. (Confirming on GET would let mail
 * scanners confirm claims for people.)
 */
export function confirmClaim(ctx: AstroLike, token: string) {
	return publicCall<{ status: string }>(ctx, "claims/confirm", { t: token });
}

/**
 * Members sign-in: if the CRM knows this address, make sure there's an
 * EmDash account for it (Subscriber role) and have the CRM email a magic
 * link that lands on `next`. Signed-out visitors get a public-only runtime
 * in EmDash, so the site passes in an auth adapter on its own database:
 *
 *   import { createKyselyAdapter } from "@emdash-cms/auth/adapters/kysely";
 *   import { createMagicLinkUrl } from "@emdash-cms/auth";
 *   await sendSignInLink(Astro, { key: env.CRM_KEY, adapter: createKyselyAdapter(db), createMagicLinkUrl, email, next: "/members", confirmPath: "/members/login/confirm" });
 *
 * Give `confirmPath` so members never see EmDash's admin sign-in screen: the
 * link then opens that page of the site with `token` and `next`, and the page
 * finishes the sign-in with `finishSignIn` when the member presses a button.
 * Without it, the link is EmDash's own, which confirms on the admin screen.
 */
export async function sendSignInLink(
	ctx: AstroLike,
	opts: {
		key: string;
		email: string;
		next?: string;
		siteName?: string;
		/** The site's own page that finishes signing in, e.g. "/members/login/confirm". */
		confirmPath?: string;
		adapter: { getUserByEmail(email: string): Promise<{ id: string; email: string } | null>; createUser(u: Record<string, unknown>): Promise<{ id: string; email: string }> };
		createMagicLinkUrl: (adapter: never, user: { id: string; email: string }, baseUrl: string) => Promise<string>;
	},
): Promise<void> {
	const email = opts.email.trim().toLowerCase();
	if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return;
	const headers = { "x-server-key": opts.key };
	const known = await publicCall<{ known: boolean; name: string | null }>(ctx, "people/known", { email }, headers);
	if (!known.ok || !known.known) return;
	let user = await opts.adapter.getUserByEmail(email);
	user ??= await opts.adapter.createUser({ email, name: known.name ?? null, role: 10, emailVerified: true });
	const emdashLink = new URL(await opts.createMagicLinkUrl(opts.adapter as never, user, ctx.url.origin));
	const next = opts.next && opts.next.startsWith("/") && !opts.next.startsWith("//") ? opts.next : "/members";
	let link = emdashLink;
	if (opts.confirmPath) {
		link = new URL(opts.confirmPath, ctx.url.origin);
		link.searchParams.set("token", emdashLink.searchParams.get("token") ?? "");
		link.searchParams.set("next", next);
	} else link.searchParams.set("redirect", next);
	await publicCall(ctx, "member/send-link", { email, link: link.toString(), siteName: opts.siteName }, headers);
}

/**
 * The other half of `confirmPath`: on the site's confirm page, when the member
 * presses Continue (a POST, so mail scanners that open every link can't use
 * up the single-use token), verify the token and start their EmDash session.
 * Answers false for a wrong, used or expired link.
 *
 *   import { verifyMagicLink } from "@emdash-cms/auth";
 *   if (Astro.request.method === "POST" && (await finishSignIn(Astro, { token, adapter, verifyMagicLink }))) return Astro.redirect(next, 303);
 */
export async function finishSignIn(
	ctx: { session?: { set(key: "user", value: { id: string }): void } },
	opts: { token: string; adapter: unknown; verifyMagicLink: (adapter: never, token: string) => Promise<{ id: string }> },
): Promise<boolean> {
	if (!opts.token || !ctx.session) return false;
	try {
		const user = await opts.verifyMagicLink(opts.adapter as never, opts.token);
		ctx.session.set("user", { id: user.id });
		return true;
	} catch {
		return false;
	}
}
