# The kit

`@cherwell/emdash-kit` (`packages/kit`) is the shared code every plugin here is built from. It's a library, not a plugin: a site never installs it. Each plugin lists it as a dev dependency and its build bundles what it uses into the plugin's own `dist/plugin.mjs`, so installing one plugin is always enough.

It's written for EmDash's sandbox: Web APIs only, no Node built-ins, and every host call counted against the plugin's call budget. The source is the package (`exports` points at `src/index.ts`); bundlers compile it with the plugin.

## Modules

| Module | What it gives a plugin |
|---|---|
| `result.ts` | The `{ ok, ... }` / `{ ok: false, error }` answer shape, `parse` (zod input to a result), `Refusal` (throw a code, report it as a failure), `logFailure` (logs without addresses, query strings or bearer tokens) |
| `budget.ts` | `budgeted(ctx, name)` counts host calls per invocation and records `kit:over:<name>` when one goes over; `budgetOf(ctx).fits(n)` before work that can wait for the next run |
| `settings.ts` | `loadSettings` with defaults and optional numeric bounds; `list` and `json` readers for setting strings |
| `audit.ts` | An audit trail in the plugin's `audit` collection: `audit`, `auditFor`, `recentAudit`, `pruneAudit`, `diff` |
| `webhooks.ts` | Outbound webhooks: `emit` queues, `deliverDue` delivers signed requests from a cron with backoff, `verifySignature` for receivers |
| `guard.ts` | Rate limits (`allow`, `sweepRateLimits`, in a `rate_limits` collection when declared), `honeypot`, `turnstile`, `isHuman`, `serverKeyOk`, `metaOf` |
| `screens.ts` | The shared Webhooks and Audit trail admin screens (`kitInteraction`); only administrators change webhooks |
| `email.ts`, `email-screens.ts` | Email templates a site can rewrite: catalogues, `sendEmail`, `prepareEmail`, the Emails admin screens (`emailInteraction`). See [emails.md](emails.md) |
| `service.ts` | Plugin-to-plugin calls: `pluginService`, `crmService`. See [crm-service.md](crm-service.md) |
| `blocks.ts` | Block Kit re-exports and small helpers (`cursorOf`, `success`, `failure`) |
| `fields.ts` | Custom fields defined in a setting: `fieldDefs`, `validateFields`, form inputs, erasure of personal values |
| `signing.ts` | Signed, expiring links and values (`signLink`, `verifyLink`) |
| `csv.ts` | `parseCsv`, and `toCsv` that's safe to open in a spreadsheet |
| `i18n.ts` | `translator` with English fallback, `localeOf`, `money` (minor units per currency), `when` |
| `crypto.ts` | `sha256`, `hmacSha256`, `safeEqual`, `token`, `id` |
| `migrate.ts` | Numbered, one-step-per-call data migrations |
| `png.ts` | A grid to PNG (QR codes) without a library |

## Rules

- 100% coverage on statements, branches, functions and lines (`pnpm --filter @cherwell/emdash-kit coverage`). Code that can never run is deleted, not ignored.
- Anything a plugin stores goes in that plugin's storage or KV; the kit never assumes another plugin is installed.
- A change a plugin author would notice gets a line in the plugin changesets that use it.

## Using it outside this repo

Private plugins (Cherwell's DMO port in `../cherwell-emdash`) use the same package. Until npm releases are switched on (`RELEASES=on`), they take it as a packed tarball: `node tools/vendor-plugins.mjs kit testing` in that repo runs `pnpm pack` here.
