# Memberships for EmDash

<img src="assets/icon.png" alt="" width="96" align="right">

**Membership terms, renewal reminders and lapses for the organisations and people in the Cherwell CRM plugin.**

Memberships was split out of [`@cherwell/emdash-crm`](../crm). The CRM holds organisations, people and their roles. Memberships holds the terms, and reaches the CRM over its [service API](../../docs/crm-service.md) for everything else.

- **Terms for organisations or people,** with a plan, an optional scope (a site, a branch, a programme), dates, an amount and an invoice reference.
- **Renewals that keep the current year.** An unpaid renewal waits as "awaiting payment" beside the active term. Marking it paid activates it and ends earlier active or lapsed terms for the same member and scope.
- **Reminders** at the days before renewal you set, to an organisation's billing contacts, else its primary contacts (three at most), or to an individual member.
- **Lapses** after the grace period. An organisation with no active plan left is marked lapsed in the CRM.
- **Plans in the CRM.** After a term is paid, lapses or ends, the organisation's active plans go to the CRM, so its member pass and pages can show them.
- **Admin:** a **Renewals** page, an **Import terms** page, a **Membership emails** page and a **Memberships** dashboard widget, under the CRM group.

## Documentation

- [Overview](docs/overview.md): what it does and who it is for
- [Installation](docs/install.md): the CRM, the shared key and settings
- [FAQ](docs/faq.md): reminders, outages, imports, webhooks
- [Reference](docs/reference.md): generated list of settings, routes and MCP tools
- [Security](docs/security.md): generated list of capabilities
- [llms.txt](llms.txt): a summary for AI agents

## Install

```sh
npm install @cherwell/emdash-crm @cherwell/emdash-memberships
```

```ts
// astro.config.mjs
import crm from "@cherwell/emdash-crm";
import memberships from "@cherwell/emdash-memberships";
emdash({ plugins: [crm, memberships] });
```

Both run in-process or sandboxed.

### The service key

Memberships calls `POST {site}/_emdash/api/plugins/crm/service/<name>` with the header `x-crm-service-key`. Enter the same long random value as **Service key** in the CRM's settings and **CRM service key** here. Without a key on either side, every call is refused and the Renewals page says so.

On Cloudflare Workers, a Worker that fetches its own custom domain needs the `global_fetch_strictly_public` compatibility flag.

## Settings

| Setting | Key | Default | What it does |
|---|---|---|---|
| CRM service key | `crmKey` | none | Secret. The same value as the CRM's **Service key**. |
| Membership plans | `plans` | `standard` | Comma-separated, lowest first. |
| What a membership can cover | `scopes` | none | Comma-separated. When set, every term needs one. |
| Currency | `currency` | `GBP` | ISO code for amounts. |
| Membership term | `termMonths` | 12 | 1 to 60 months. |
| Renewal reminders | `reminderDays` | `60,30,7,0` | Days before renewal. |
| Grace period | `graceDays` | 30 | Days after renewal before an unpaid term lapses (0 to 180). |
| Time zone | `timeZone` | `UTC` | IANA name, for what day it is. |
| Signature | `senderName` | none | At the end of reminders. |
| Reply-to | `replyTo` | none | For reminders. |
| Extra paragraph | `reminderNote` | none | In every reminder, such as how to pay. |
| Host calls per background run | `callBudget` | 28 | Raise it when running in-process, so batches finish sooner. |

## How a term moves

| Status | Meaning |
|---|---|
| `pending` | Recorded, awaiting payment. No reminders. |
| `active` | Paid. Reminders go out at the set days. |
| `lapsed` | Not renewed within the grace period. |
| `cancelled` | Ended by staff, or replaced by a paid renewal. |

A reminder that's late (the hourly run missed some thresholds) is sent once, and one after the renewal date says the renewal is overdue.

## What it asks the CRM

Each call is one host call, inside the 28-call budget of a sandboxed run.

| When | Service route |
|---|---|
| Recording a term | `organisation` or `person`, to check the member and read its name |
| A reminder | `config` (for the billing role, once a run), then `organisation` with `people` or `person` |
| A term paid, lapsed or ended | `organisation/update` with `plans`; on payment `status: "active"` from prospect or lapsed; on a lapse with no plan left, `status: "lapsed"` from active |
| Membership activated, lapsed, reminder sent | `activity`, a line on the organisation's timeline |
| Every change | `record`, for the CRM's audit trail and webhooks |
| Record a term in the admin | `organisations`, a name-prefix search |

If the CRM can't be reached or refuses the key:

- recording a term is refused with `UNAVAILABLE` or `FORBIDDEN`
- an hourly run stops early, leaves the rest for next hour, and the Renewals page shows the error
- an imported row stays queued
- a plan update the CRM missed is kept and sent on the next hourly run
- timeline lines and audit records that fail are logged and skipped

## The reminder email

The renewal reminder is a template you can rewrite on the **Membership emails** page (administrators only), with the layout around it, a test send and a way back to the default. See [Email templates](../../docs/emails.md). It can use `{{name}}`, `{{member}}`, `{{plan}}`, `{{scope}}`, `{{renewsOn}}`, `{{amount}}`, `{{note}}` and `{{sender}}`. Exactly one of `{{daysLeft}}`, `{{dueToday}}` and `{{overdue}}` is set, so `{{#overdue}}…{{/overdue}}` words an overdue reminder differently. The **Extra paragraph** and **Signature** settings fill `{{note}}` and `{{sender}}`.

The template is read once a run, so it adds two host calls to a run that sends a reminder.

## Import

**Import terms** takes CSV with a header row: `org_id`, `plan`, `scope`, `starts_on` (YYYY-MM-DD, default today), `paid` (`yes`, `true` or `1`), `amount` and `invoice_ref`. Rows are processed by the minute cron, one or more a minute within the call budget. A row is skipped when the organisation already has a pending or active term for that scope.

## API

Routes are under `/_emdash/api/plugins/memberships/` and need an editor's session or an API token. Every response is `{ ok: true, … }` or `{ ok: false, error: CODE }`.

| Route | Input | Returns |
|---|---|---|
| `terms/list` | `memberId?`, `status?`, `cursor?`, `limit?` | `terms`, `cursor` |
| `terms/record` | `memberType?` (`organisation` or `person`), `memberId`, `plan`, `scope?`, `startsOn?`, `amount?`, `invoiceRef?`, `paid?` | `id` |
| `terms/pay` | `id`, `paidOn?` | |
| `terms/cancel` | `id` | |
| `fleet/waiting` | none (GET or POST) | `groups`: the five oldest unpaid terms and the count, for a staff console |

Error codes: `NOT_FOUND`, `NOT_PENDING`, `PLAN_UNKNOWN`, `SCOPE_UNKNOWN`, `SCOPE_REQUIRED`, `UNAVAILABLE`, `FORBIDDEN`, `INVALID_INPUT`, `INTERNAL`.

### MCP tools

- **Read:** `memberships_terms_list`
- **Write:** `memberships_term_record`, `memberships_term_pay`

### Webhooks

Events go out through the CRM's webhooks, with the CRM's audit trail: `memberships.term.created`, `memberships.term.activated`, `memberships.term.lapsed` and `memberships.term.cancelled`.

## Privacy

Memberships keeps each term with the member's CRM id and name. Reminder addresses are read from the CRM when a reminder goes out and aren't stored. The CRM's data export and erasure cover only what the CRM holds: when you erase a person who was an individual member, end their terms here as well.

## Development

```sh
pnpm --filter @cherwell/emdash-memberships validate
pnpm --filter @cherwell/emdash-memberships typecheck
pnpm --filter @cherwell/emdash-memberships test
pnpm --filter @cherwell/emdash-memberships coverage
pnpm --filter @cherwell/emdash-memberships build
```

Unit tests answer the CRM's service routes from an in-memory fake (`fakeCrm` in `tests/unit/helpers.ts`).

## Licence

MIT © Cherwell Studio
