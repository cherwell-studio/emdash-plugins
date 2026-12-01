# CRM and Memberships for EmDash

<img src="assets/icon.png" alt="" width="96" align="right">

**Organisations, people, membership renewals, listing claims and a members area for EmDash.**

A CRM for organisations that have members: tourism boards, chambers of commerce, business improvement districts, clubs and associations. It keeps organisations and people, membership terms and renewals, claims on your listings, follow-up tasks and a timeline, and lets members sign in to look after their own details.

- **Organisations and people.** People can belong to several organisations, each with a role (owner, manager, billing, contact, or your own). Membership history is kept with dates, and every record can carry custom fields.
- **Memberships.**
  - Plans you define, for an organisation or an individual.
  - Optional scopes (a site, a branch, a programme), a set term length and one currency.
  - An unpaid renewal waits beside the active term until it's marked paid.
  - Reminders go out before renewal (to the billing role first), and terms lapse after a grace period.
- **Claims.**
  - Visitors can claim an entry ("Is this your business?") and confirm by email; the confirm page posts back, so mail scanners can't confirm for them.
  - Each claim is scored (for example, does the email domain match the website?).
  - Staff approve, hold or reject. An approved claimant becomes an owner, and the existing owners are told.
- **Members area.** Members sign in to see and update their organisation, invite colleagues (never into a role above their own), and message the team. The CRM issues a signed, short-lived *member pass* that other plugins can trust.
- **For teams and tools:**
  - tasks with due dates
  - a timeline where staff choose what members can see
  - CSV import in the background
  - a JSON API and MCP tools
  - signed webhooks
  - an audit trail
  - data-protection tools to export or erase a person
- **Built for a sandbox.** Every request stays inside Cloudflare's subrequest limit; long jobs run in batches.

Memberships are invoiced outside the plugin: staff record each term's amount and invoice reference and mark it paid. There is no payment processor.

## Documentation

- [Overview](docs/overview.md): what it does and who it's for.
- [Installation](docs/install.md): install, settings and site wiring.
- [FAQ](docs/faq.md): payments, sign-in, claims, data requests and sandbox limits.
- [Reference](docs/reference.md): every setting, route, MCP tool and storage collection, generated from the code.
- [llms.txt](llms.txt): a summary for AI agents.

## Install

From the EmDash registry: **Admin ▸ Plugins ▸ Browse**, then search for *CRM and Memberships*.

From npm:

```sh
npm install @cherwell/emdash-crm
```

```ts
import crm from "@cherwell/emdash-crm";
emdash({ plugins: [crm] }); // or sandboxed: [crm]
```

Then set at least **Plans** (e.g. `bronze,silver,gold`). For claims, set **Collections people may claim**. For a members area, set a **Member pass key** and **Server key** (see below).

## Roles and permissions

Roles are listed highest first, each with its permissions. Here are the defaults:

```json
{
  "owner":   ["*"],
  "manager": ["profile.update", "organisation.update", "entries.update", "people.invite", "membership.view", "report.view", "notify"],
  "billing": ["profile.update", "membership.view", "billing.view"],
  "contact": ["profile.update", "report.view"]
}
```

Permission names are free text. The CRM itself checks these:

- `organisation.update`
- `people.invite`
- `people.manage`
- `membership.view`
- `notify`: the people who receive notifications about the organisation's entries

Other plugins check their own names through the member pass. Add them to your roles as you need them (for example `listing.update` or `enquiries.view`).

## Members area

Members are EmDash **Subscribers**: they sign in with a magic link and use pages you build on your site. The site kit does the plumbing:

```ts
import { crmClient, sendSignInLink, submitClaim, confirmClaim } from "@cherwell/emdash-crm/astro";

// Sign-in page (POST)
await sendSignInLink(Astro, { key: env.CRM_KEY, email, next: "/members", adapter, createMagicLinkUrl });

// Any members page
const crm = crmClient(Astro);
const me = await crm.me();          // organisations, roles, plans, entries, and a signed pass for each
const org = await crm.organisation(me.orgs[0].orgId);
```

Set the plugin's **Server key** to the same long random value as your site's `CRM_KEY`. Signed-out visitors only reach EmDash's public runtime, so sign-in uses key-guarded routes that browsers can't use to test addresses. Links are only mailed to your own hosts, plus any listed in **Other hosts sign-in links may point to**.

### The member pass

`crm.me()` returns a pass for each organisation: a short-lived token (15 minutes by default; **Member pass lifetime**) signed with HMAC-SHA256. It holds:

- `sub`: the member's email
- the organisation's id and name
- the member's role and permissions
- active plans per scope
- the entries the organisation runs
- who gets notifications

A plugin that shares the **Member pass key** verifies it with `verifyPass` from `@cherwell/emdash-crm/assertion`. That's how a private portal can trust CRM membership without reading the CRM's storage.

## Claims

1. Set **Collections people may claim**, e.g. `listing`.
2. Add a form to your entry pages that calls `submitClaim(Astro, formData, "listing:<id>")`.
3. Add a confirm page (`/claim/confirm`, or set **Claim confirm page**). It shows a button; on POST it calls `confirmClaim(Astro, token)`.

The answer is always "check your email", so the form reveals nothing. The form is rate-limited per address (3 a day), per IP (**Claims per hour from one IP**, 20) and per entry (5 a day), and takes an optional Cloudflare Turnstile check. Confirmation links work for 7 days (**Claim link days**); unconfirmed claims are deleted after that.

**Score signals:**

| Signal | Points |
|---|---|
| Email domain matches the organisation's or entry's website | +50 |
| Email already on the organisation's record | +60 |
| Free email provider | −20 |
| A claim for the entry was rejected in the last year | −30 |

Set **Approve confirmed claims at this score** to approve automatically, for example at 50.

## Settings

| Setting | Default | |
|---|---|---|
| Plans | `standard` | Lowest first. |
| Scopes | none | E.g. site keys. Empty means one membership covers everything. |
| Currency | `GBP` | |
| Term | 12 months | |
| Roles | the defaults above | JSON. |
| Owner role / billing role | `owner` / `billing` | |
| Notify permission | `notify` | |
| Reminders | `60,30,7,0` | Days before renewal. |
| Grace | 30 days | Before an unpaid term lapses. |
| Signature, reply-to | none | Used in every email. |
| Members sign-in page | `/members/sign-in` | |
| Other sign-in hosts | none | For multisite. |
| Collections people may claim | none (claims off) | |
| Auto-approve score | 0 (never) | |
| Free email domains | common providers | |
| Member pass key | none | |
| Server key | none | |
| Webhook secret | none | |
| Turnstile secret | none | |
| Call budget | 28 | Host calls per background run. Raise it when running in-process. |
| Audit and claim retention | 730 / 365 days | |
| Custom fields on organisations and on people | none | JSON. Malformed definitions are ignored. |
| Time zone (`timeZone`) | `UTC` | IANA name, e.g. `Europe/London`. Decides what "today" is for renewals, reminders, lapses, start and paid dates and task due dates. |
| Contact role (`contactRole`) | `contact` | Given to people added without a role (imports, the staff form). |
| Reminder note (`reminderNote`) | none | An extra paragraph in renewal reminders, e.g. how to pay. |
| Claim confirm page (`claimConfirmUrl`) | `/claim/confirm` | A path on your site, or an `https://` address. |
| Claim link days (`claimLinkDays`) | 7 | How long a claim confirmation link works. |
| Claims per hour from one IP (`claimIpLimit`) | 20 | Raise it if many people claim from one network. |
| Member pass lifetime (`passMinutes`) | 15 | Minutes. |
| Sign-in link lifetime (`signInMinutes`) | 15 | Minutes. Only what the email says: match your site's magic-link lifetime. |
| Invitations per member per day (`inviteLimit`) | 20 | |
| Messages to the team per member per day (`contactLimit`) | 10 | |
| Webhook delivery records (`deliveryDays`) | 30 days | |

Number settings outside their range are clamped, and an unknown time zone falls back to UTC.

Custom fields use the same format as the other Cherwell plugins:

```json
[{ "key": "vatNumber", "label": "VAT number", "type": "text" },
 { "key": "dietary", "label": "Dietary needs", "type": "text", "personal": true }]
```

Fields marked `personal` are included in data exports and cleared on erasure.

## Capabilities

| Capability | Why |
|---|---|
| `content:read` | Link organisations to the entries they run, and name an entry being claimed. |
| `email:send` | Claim confirmations and decisions, renewal reminders, sign-in links. |
| `network:request:unrestricted` | Webhooks to addresses you enter, and Turnstile checks. |

## API

All routes are under `/_emdash/api/plugins/crm/`. Responses are `{ ok: true, … }` or `{ ok: false, error, fields? }`.

**Staff (editors and above):**

| Route | Does |
|---|---|
| `organisations/list` | Lists organisations, filtered by `q`, `status`, `cursor` or `limit`. |
| `organisations/get` | Reads one organisation (`id`). |
| `organisations/create` | Creates an organisation. |
| `organisations/update` | Updates an organisation. |
| `people/find` | Finds people by `email` or name prefix `q`. |
| `people/update` | Updates a person. |
| `memberships/record` | Records a term (`memberType`, `memberId`, `plan`, `scope`, `startsOn`, `amount`, `invoiceRef`, `paid`). |
| `memberships/pay` | Marks a term paid. |
| `activities/add` | Adds a timeline entry. |
| `tasks/list` | Lists tasks. |
| `tasks/create` | Creates a task. |
| `tasks/complete` | Completes a task. |
| `claims/decide` | Approves, holds or rejects a claim. |

**Administrators:** `privacy/export`, `privacy/erase` (each takes `email`).

**Members (any signed-in user, scoped to their own email; an archived organisation is closed to its members):**

- `member/me`
- `member/org`
- `member/org/update`
- `member/people/invite`
- `member/people/role`
- `member/contact`

**Public:**

- `claims/submit`
- `claims/confirm`
- `people/known` and `member/send-link` (server key required)
- `privacy/download` (GET; needs a signed link from **Data requests**, valid for 10 minutes)

### MCP tools

Turn them on in **Admin ▸ Plugins ▸ CRM ▸ MCP**.

- **Read:** `crm_organisations_list`, `crm_organisation_get`, `crm_people_find`, `crm_tasks_list`
- **Create:** `crm_organisation_create`, `crm_note_add`, `crm_task_create`
- **Marked destructive** (they change records or what members see, so an agent must confirm): `crm_organisation_update`, `crm_membership_record`, `crm_claim_decide`

## Webhooks

**Events:**

- **Organisations:** `crm.organisation.created`, `.updated`, `.archived`
- **People:** `crm.person.created`, `.updated`, `.joined`, `.left`, `.role_changed`, `.erased`
- **Memberships:** `crm.membership.created`, `.activated`, `.lapsed`, `.cancelled`
- **Claims:** `crm.claim.verified`, `.approved`, `.rejected`, `.held`
- **Other:** `crm.task.created`, `crm.member.message`

Use `crm.membership.*` to subscribe to a group. For signing, retries and verification, see the [Short Links README](../shortlinks/README.md#webhooks); every Cherwell plugin uses the same format.

## Data protection

**Data requests** finds everything held about an email address. It is for administrators only: editors see the page but can't search, download or erase. From there you can:

- **Download it** as JSON, through a signed link valid for 10 minutes: the person, their organisations and roles, memberships, claims, tasks and their own messages.
- **Erase the person.** Their name, contact details and personal custom fields are removed. They leave every organisation, and their own messages and claims are deleted. The row stays, anonymised, so membership history stays consistent.

Erasing the last owner of an organisation is refused until another owner is added. Every request is in the audit trail.

## Limits

**Batched work:**

- Renewals run hourly, up to about three reminders and five lapses per run in a Cloudflare sandbox. Raise **Call budget** when running in-process.
- Imports run each row as up to three steps, in the background. Rows match an organisation by `id` or email; rows with neither always add a new one. Columns starting `_` are ignored.

**Lists and limits:**

- Member pages list up to five organisations per person.
- Notifications go to the first five people with the notify permission.
- Admin lists page 50 at a time.

## Development

In this monorepo:

```sh
pnpm --filter @cherwell/emdash-crm validate
pnpm --filter @cherwell/emdash-crm typecheck
pnpm --filter @cherwell/emdash-crm test
pnpm --filter @cherwell/emdash-crm build
```

## Licence

MIT © Cherwell Studio
