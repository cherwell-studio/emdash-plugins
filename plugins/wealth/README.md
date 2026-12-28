# Wealth for EmDash

<img src="assets/icon.png" alt="" width="96" align="right">

**Financial plans for CRM clients: net worth, cash flow, goals, projections, rule-based plan checks, reviews and a client dashboard.**

Wealth builds on [`@cherwell/emdash-crm`](../crm). The CRM holds client organisations and their people; Wealth holds one financial plan per organisation and reaches the CRM over its [service API](../../docs/crm-service.md) for client lookups, timeline lines and audit records.

- **A client dashboard.** Active clients, net worth under advice, plans with errors, reviews due or overdue, the book's findings sorted by severity, upcoming reviews and an open-plan picker.
- **Rule-based plan checks.** Seven checks with plain-English rules and the numbers behind each finding. No AI model is involved and nothing is sent anywhere except the CRM calls below.
- **Projection and goals.** A compound-growth projection to retirement, a chart against the nest egg needed, milestone ages and up to 8 goals per plan.
- **Reviews.** Record a review date and note; the next review rolls forward by the review cycle and the newest 12 reviews are kept.
- **CRM link.** Client names come from the CRM. Creates, updates, reviews and goal changes are recorded on the client's timeline and in the CRM's audit trail and webhooks.
- **Admin:** a **Wealth dashboard**, a **Financial plans** page with plan detail tabs, and a **Wealth** dashboard widget, under the CRM group.
- **For AI agents:** MCP tools to list, read, create and update plans, record reviews, and add or remove goals.

Wealth does not give financial advice. Projections are estimates from the assumptions entered, and the checks are fixed rules, not recommendations.

## Documentation

- [Overview](docs/overview.md): what it does and who it is for
- [Installation](docs/install.md): the CRM, the shared key and settings
- [FAQ](docs/faq.md): checks, outages, limits and webhooks
- [Reference](docs/reference.md): generated list of settings, capabilities, routes and MCP tools
- [Security](docs/security.md): generated list of capabilities and data stored
- [llms.txt](llms.txt): a summary for AI agents

## Install

```sh
npm install @cherwell/emdash-crm @cherwell/emdash-wealth
```

```ts
// astro.config.mjs
import crm from "@cherwell/emdash-crm";
import wealth from "@cherwell/emdash-wealth";
emdash({ plugins: [crm, wealth] });
```

Both run in-process or sandboxed.

### The service key

Wealth calls `POST {site}/_emdash/api/plugins/crm/service/<name>` with the header `x-crm-service-key`. Enter the same long random value as **Service key** in the CRM's settings and **CRM service key** here. Without a key on either side, creating a plan is refused with `UNAVAILABLE`, the dashboard shows a warning, and stored plans still load.

On Cloudflare Workers, a Worker that fetches its own custom domain needs the `global_fetch_strictly_public` compatibility flag.

## Settings

| Setting | Key | Default | What it does |
|---|---|---|---|
| CRM service key | `crmKey` | none | Secret. The same value as the CRM's **Service key**. |
| Currency | `currency` | `GBP` | ISO code for amounts. Amounts are entered in major units and stored as hundredths (×100). |
| Return rate | `returnRate` | 5.5 | Expected annual return before inflation (%), 0 to 20. |
| Inflation | `inflationRate` | 2.5 | Expected annual inflation (%), 0 to 20. |
| Withdrawal rate | `withdrawalRate` | 4 | Sustainable withdrawal rate at retirement (%), 1 to 20. |
| Emergency reserve | `emergencyMonths` | 6 | Months of spending the reserve rule asks for, 1 to 24. |
| Savings rate | `targetSavingsRate` | 15 | Share of income the savings rule asks you to save (%), 0 to 100. |
| Costly debt rate | `highDebtRate` | 8 | Interest rate above which debt triggers the costly-debt rule (%), 0 to 100. |
| Review cycle | `reviewMonths` | 12 | Months from a review to the next one, 1 to 60. |
| Time zone | `timeZone` | `UTC` | IANA name, for what day it is. |

Unknown time zones fall back to UTC. A currency that isn't a three-letter code falls back to GBP.

## Plan checks

Every finding carries its code, rule name, severity and an explanation with the plan's numbers and the setting's threshold.

| Code | Severity | Rule | Flags when |
|---|---|---|---|
| `retirement.shortfall` | error | Retirement funding | Projected investments at retirement are less than inflated spending at retirement divided by the withdrawal rate. |
| `debt.costly` | error | Costly debt | Debts are above zero and the debt interest rate is above `highDebtRate`. |
| `reserve.short` | warning | Emergency reserve | Cash is less than `emergencyMonths` of annual expenses. |
| `savings.low` | warning | Savings rate | Annual savings are less than `targetSavingsRate` of annual income (skipped when income is zero). |
| `goals.unfunded` | warning | Goal funding | The total of all goals is more than projected investments at the latest goal year. |
| `review.overdue` | warning | Review cadence | The next review date is before today (not for archived plans). |
| `review.due` | info | Review cadence | The next review date is today or within 30 days (not for archived plans). |

### Projection arithmetic

- Investments grow at `returnRate` a year; annual savings are added at the end of each year. With a zero return rate, the pot is starting investments plus savings times years.
- Spending at retirement is today's annual expenses inflated at `inflationRate` for the years to retirement.
- The nest egg needed is spending at retirement divided by `withdrawalRate`. The shortfall is that amount minus projected investments.
- Sustainable income is projected investments times `withdrawalRate`.
- Goals are compared with projected investments at the latest goal year, without adjusting the targets for inflation.

## Admin

- **Wealth dashboard** (`/dashboard`): stats for active clients, net worth under active plans, plans with errors and reviews due or overdue (next review within 30 days or already past); error, warning and info totals; up to 12 findings across draft and active plans; up to 10 upcoming reviews; and an open-plan picker.
- **Financial plans** (`/plans`): filter by client name prefix and status, open a plan, and add one by searching for a CRM client.
- **Plan detail:** four tabs:
  - **Overview:** findings, a review form and review history.
  - **Plan:** status and all plan figures.
  - **Goals:** goals table, remove buttons and an add form.
  - **Projection:** chart, milestone table and the retirement figures.
- **Wealth widget:** active clients, net worth under active plans, plans with errors and reviews due.

## Limits

- One plan per CRM organisation. Creating a second plan for the same organisation is refused with `PLAN_EXISTS`.
- Up to 8 goals per plan (`GOAL_LIMIT`). Goal target years must be between the current year and 50 years ahead.
- The newest 12 reviews are kept on a plan. Archived plans can't be reviewed (`ARCHIVED`); change the status first.
- The dashboard and widget read the first 100 plans ordered by next review date. The plans list pages 50 at a time.
- The client's name is copied from the CRM when the plan is created. Renaming the organisation in the CRM doesn't rename stored plans.
- A CRM failure while saving a timeline line or audit record is logged and skipped; updates, reviews and goal changes are still saved. Creating a plan is refused before writing if the CRM doesn't answer.

## What it asks the CRM

Each call is one host call, inside the 28-call budget of a sandboxed run.

| When | Service route |
|---|---|
| Creating a plan | `organisation`, to check the client and copy its name |
| Finding a client in the admin | `organisations`, a name-prefix search |
| A plan is created or reviewed | `activity`, a line on the organisation's timeline |
| Every change | `record`, for the CRM's audit trail and webhooks |

Events sent through `record`: `wealth.plan.created`, `wealth.plan.updated`, `wealth.plan.reviewed`, `wealth.goal.added` and `wealth.goal.removed`.

## Development

In this monorepo:

```sh
pnpm --filter @cherwell/emdash-wealth validate
pnpm --filter @cherwell/emdash-wealth typecheck
pnpm --filter @cherwell/emdash-wealth test
pnpm --filter @cherwell/emdash-wealth coverage
pnpm --filter @cherwell/emdash-wealth build
```

## Licence

MIT © [Cherwell Studio](https://cherwell.studio)
