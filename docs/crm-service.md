# The CRM service API

EmDash keeps each plugin's storage to itself, and a plugin can't call another plugin directly. Plugins that build on the CRM (Memberships, and private ones such as listing claims or a members area) reach it over HTTP instead: `POST {site}/_emdash/api/plugins/crm/service/<name>` with the header `x-crm-service-key`, which must match the CRM's **Service key** setting. Each sibling plugin keeps the same key in its own settings.

`@cherwell/emdash-kit` has the client:

```ts
import { crmService } from "@cherwell/emdash-kit";
const crm = crmService(ctx, settings.crmKey);
const found = await crm("person", { email });
```

A call costs the caller one host call (`http.fetch`). The CRM runs each service call inside its own call budget. Without a key on either side, or with a key that doesn't match, every call answers `SERVICE_KEY`, so a caller can tell a set-up problem from a refusal it should pass on.

On Cloudflare Workers, a Worker that fetches its own custom domain needs the `global_fetch_strictly_public` compatibility flag, or the request never reaches the Worker again.

## Answers

Every route answers in the kit's result shape: `{ ok: true, ...data }` or `{ ok: false, error }`.

## Reads

| Route | Input | Answer |
|---|---|---|
| `service/config` | `{}` | `{ roles: Record<role, perms[]>, order: role[] (highest first), ownerRole, billingRole, notifyPermission, contactRole, timeZone }`. `roles` holds the resolved permissions ("*" expanded). |
| `service/person` | `{ email }` or `{ id }`, and `withOrgs?: boolean` | `{ person: { id, name, email } \| null, links: Link[] }`. `links` are the person's current places in organisations that aren't archived. With `withOrgs`, each link also carries the organisation's `entries`, `plans`, `renewals` and `notifyEmails`. |
| `service/organisation` | `{ id, people?: boolean }` | `{ organisation: Org \| null, people?: Member[] }`. `people` are the current links with names and emails. |
| `service/entry-owner` | `{ entry: "collection:id" }` | `{ orgId: string \| null, status: OrgStatus \| null }` |
| `service/timeline` | `{ orgId, memberOnly?: boolean (default true), limit?: 1–50 (default 30) }` | `{ items: Array<{ kind, text, byName, at }> }`, newest first. By default only the lines shown to the organisation's members. Staff appear by name, never by email. |
| `service/organisations` | `{ q?: string, cursor?: string }` | `{ organisations: Array<{ id, name, status }>, cursor }`: name-prefix search, for pickers. |

```ts
type Org = { id; name; status; email; phone; website; address; entries: string[]; notifyEmails: string[]; plans: Record<scope, plan>; renewals: Record<scope, "YYYY-MM-DD"> };
type Link = { orgId; orgName; orgStatus; role; perms: string[]; jobTitle; primary };
type Member = { personId; name; email; role; perms: string[]; jobTitle; primary };
```

## Writes

Each write takes an `actor` (an EmDash user id, `member:<personId>`, or `system`) for the CRM's audit trail.

| Route | Input | Answer |
|---|---|---|
| `service/organisation/create` | `{ name, entries?, actor }` | `{ id }`. Made on someone's behalf, so required custom fields may be left empty. |
| `service/organisation/update` | `{ id, actor, email?, phone?, website?, notifyEmails?, addEntries?, plans?, renewals?, statusFrom?, status? }` | `{ status }`. `addEntries` links entries (refused with `ENTRY_TAKEN` if another organisation runs one). `plans` replaces the organisation's active plans, and `renewals` the date each one renews. `status` with `statusFrom` changes the status only when it's currently one of `statusFrom`. |
| `service/person/ensure` | `{ email, name?, actor }` | `{ id, created }`. Finds the person by email or adds them; never changes an existing person. |
| `service/link` | `{ orgId, personId, role \| null, jobTitle?, primary?: boolean \| "ifNone", mode?: "set" \| "add", actor }` | `{}`. Adds the person to the organisation in `role`, changes their role, or (`role: null`) ends their place. Unknown roles are refused with `ROLE_UNKNOWN`; ending or demoting the last owner with `LAST_OWNER`. With `mode: "add"`, an existing place is refused with `ALREADY_MEMBER` instead of changed. `primary: "ifNone"` makes a new place primary only when the organisation has no primary contact yet. On an existing place only the role changes. |
| `service/activity` | `{ orgId, kind, text, by, byName?, visibleToMember? }` | `{}`. A line on the organisation's timeline. `kind` is one of note, call, email, meeting, system, member. |
| `service/record` | `{ actor, action, target, before?, after?, event?, data? }` | `{}`. Writes to the CRM's audit trail and, with `event`, sends it to the CRM's webhooks, so one webhook list covers every CRM plugin. `event` names the calling plugin first, e.g. `memberships.term.activated`; names starting `crm.` are refused. |

## What stays with each plugin

A plugin keeps its own records (membership terms, claims) and answers data requests for them itself: the CRM's data export and erasure cover only what the CRM holds.
