# CRM for EmDash

<img src="assets/icon.png" alt="" width="96" align="right">

**Organisations, people and their roles for EmDash, with a service API for plugins that build on it.**

A CRM for sites that work with businesses and groups: tourism boards, chambers of commerce, business improvement districts, clubs and associations. It keeps the organisations you work with, the people in them and each person's role, with a timeline, follow-up tasks, imports and data requests.

- **Organisations and people.** A person can belong to several organisations, each with a role (owner, manager, billing, contact, or your own). Links are dated, so history is kept. Both take tags and custom fields.
- **Entries.** An organisation can run content entries (a listing, an event). Each entry belongs to one organisation at most.
- **Roles and permissions.** Each role carries a list of permissions. The CRM stores them; plugins built on it check them.
- **Service API.** Other plugins can't read the CRM's storage, so they call its `service/*` routes with a shared **Service key**. [Memberships](../memberships) (`@cherwell/emdash-memberships`) works this way, and so can your own plugins.
- **For teams and tools:**
  - tasks with due dates
  - a timeline of notes, calls and messages
  - CSV import in the background
  - a JSON API and MCP tools
  - signed webhooks
  - an audit trail
  - data-protection tools to export or erase a person
- **Built for a sandbox.** Every request stays inside Cloudflare's subrequest limit; long jobs run in batches.

The CRM holds no memberships, claims or members area of its own. Memberships and renewals are the [Memberships](../memberships) plugin; listing claims and a members area are plugins you build on the service API.

## Documentation

- [Overview](docs/overview.md): what it does and who it's for.
- [Installation](docs/install.md): install, settings and the Service key.
- [FAQ](docs/faq.md): memberships, other plugins, data requests and sandbox limits.
- [Reference](docs/reference.md): every setting, route, MCP tool and storage collection, generated from the code.
- [The service API](../../docs/crm-service.md): the contract for plugins that build on the CRM.
- [llms.txt](llms.txt): a summary for AI agents.

## Install

From the EmDash registry: **Admin ▸ Plugins ▸ Browse**, then search for *CRM*.

From npm:

```sh
npm install @cherwell/emdash-crm
```

```ts
import crm from "@cherwell/emdash-crm";
emdash({ plugins: [crm] }); // or sandboxed: [crm]
```

It works with no settings. To let other plugins use it, set a **Service key** (see below).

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

`*` means every permission any role lists, plus the base set (`profile.update`, `organisation.update`, `entries.update`, `people.invite`, `people.manage`, `membership.view`, `billing.view`, `report.view`, `notify`).

Permission names are free text. The CRM keeps them; the plugins built on it decide what each one allows. For example, a members area might show membership terms to `membership.view` and let `listing.update` edit the organisation's listings. Add the names your plugins check to your roles.

Some roles have a job:

- **Owner role** (`ownerRole`, `owner`): every organisation keeps at least one. Removing, demoting or erasing the last owner is refused.
- **Billing role** (`billingRole`, `billing`): who Memberships sends renewal reminders to first.
- **Notify permission** (`notifyPermission`, `notify`): who gets notifications about the organisation's entries, unless the organisation lists its own addresses.
- **Contact role** (`contactRole`, `contact`): given to people added without a role.

## Service API

Plugins that build on the CRM call `POST /_emdash/api/plugins/crm/service/<name>` on your own site, with the header `x-crm-service-key`. The routes are public, so the key is the only check: set **Service key** (`serviceKey`) to a long random value and give the same value to each plugin that uses the CRM. With no key set, every service call is refused.

| Route | Does |
|---|---|
| `service/config` | Roles with their permissions, and the role settings. |
| `service/person` | A person by email or id, with their current organisations and roles. |
| `service/organisation` | One organisation, optionally with its people. |
| `service/organisations` | Name-prefix search, for pickers. |
| `service/entry-owner` | Which organisation runs an entry. |
| `service/organisation/create` | Adds an organisation. |
| `service/organisation/update` | Changes contact details, adds entries, sets active plans, changes status (optionally only from given statuses). |
| `service/person/ensure` | Finds a person by email or adds them. |
| `service/link` | Adds a person to an organisation, changes their role, or ends their place. |
| `service/activity` | A line on an organisation's timeline. |
| `service/record` | A line in the CRM's audit trail, and an event to the CRM's webhooks. |

Every write names an `actor` for the audit trail. The full contract, with inputs and answers, is in [docs/crm-service.md](../../docs/crm-service.md). `@cherwell/emdash-kit` has the client (`crmService`).

Organisations carry the **plans** Memberships keeps up to date (an active plan per scope). The organisation page shows them.

## Settings

| Setting | Default | |
|---|---|---|
| Roles (`roles`) | the defaults above | JSON. Malformed JSON uses the defaults. |
| Owner role, billing role (`ownerRole`, `billingRole`) | `owner`, `billing` | |
| Notify permission (`notifyPermission`) | `notify` | |
| Contact role (`contactRole`) | `contact` | |
| Custom fields on organisations and people (`orgFields`, `personFields`) | none | JSON. Malformed definitions are ignored. |
| Time zone (`timeZone`) | `UTC` | IANA name, e.g. `Europe/London`. Decides what "today" is for task due dates. |
| Service key (`serviceKey`) | none | Shared with plugins that build on the CRM. |
| Webhook secret (`webhookSecret`) | none | |
| Call budget (`callBudget`) | 28 | Host calls per background run. Raise it when running in-process. |
| Audit retention (`auditDays`) | 730 days | |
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
| `content:read` | Link organisations to the entries they run, and show those entries' titles. |
| `network:request:unrestricted` | Webhooks to addresses you enter. |

## API

All routes are under `/_emdash/api/plugins/crm/`. Responses are `{ ok: true, … }` or `{ ok: false, error, fields? }`.

**Staff (editors and above):**

| Route | Does |
|---|---|
| `organisations/list` | Lists organisations, filtered by `q`, `status`, `cursor` or `limit`. |
| `organisations/get` | Reads one organisation (`id`) with its people and recent timeline. |
| `organisations/create` | Creates an organisation. |
| `organisations/update` | Updates an organisation. |
| `people/find` | Finds people by `email` or name prefix `q`. |
| `people/update` | Updates a person. |
| `activities/add` | Adds a timeline entry. |
| `tasks/list` | Lists tasks. |
| `tasks/create` | Creates a task. |
| `tasks/complete` | Completes a task. |

**Administrators:** `privacy/export`, `privacy/erase` (each takes `email`).

**Public:**

- the `service/*` routes above (Service key required)
- `privacy/download` (GET; needs a signed link from **Data requests**, valid for 10 minutes)

### MCP tools

Turn them on in **Admin ▸ Plugins ▸ CRM ▸ MCP**.

- **Read:** `crm_organisations_list`, `crm_organisation_get`, `crm_people_find`, `crm_tasks_list`
- **Create:** `crm_organisation_create`, `crm_note_add`, `crm_task_create`
- **Marked destructive** (an agent must confirm): `crm_organisation_update`

## Webhooks

**The CRM's events:**

- **Organisations:** `crm.organisation.created`, `.updated`, `.archived`
- **People:** `crm.person.created`, `.updated`, `.joined`, `.left`, `.role_changed`, `.erased`
- **Tasks:** `crm.task.created`

Plugins built on the CRM send their events through `service/record`, so one webhook list covers them all. Their names start with the plugin, such as `memberships.term.created`, `.activated`, `.lapsed` and `.cancelled`; names starting `crm.` are refused. Memberships' events are offered from the start, and other plugins' events once the first one arrives. Use `memberships.*` to subscribe to a group. For signing, retries and verification, see the [Short Links README](../shortlinks/README.md#webhooks); every Cherwell plugin uses the same format.

## Data protection

**Data requests** finds what the CRM holds about an email address. It is for administrators only: editors see the page but can't search, download or erase. From there you can:

- **Download it** as JSON, through a signed link valid for 10 minutes: the person, their organisations and roles, tasks about them and their own messages.
- **Erase the person.** Their name, contact details and personal custom fields are removed. They leave every organisation, and their own messages are deleted. The row stays, anonymised, so history stays consistent.

Erasing the last owner of an organisation is refused until another owner is added. Every request is in the audit trail.

This covers only what the CRM holds. Plugins built on it keep their own records (membership terms, claims) and answer for them in their own data requests.

## Limits

- Imports run each row as up to two steps (the organisation, then its contact) in the background. Rows match an organisation by `id` or email; rows with neither always add a new one. Columns starting `_` are ignored. Membership terms are imported by Memberships.
- Data exports and erasure read messages in the first five organisations a person belongs to.
- Admin lists and `service/organisations` page 50 at a time.
- Up to 50 event names from other plugins are remembered for the webhook screen.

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
