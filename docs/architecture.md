# How the plugins are built

The design rules every plugin in this repository follows, and why. Read this before changing a plugin or writing a new one here.

## Sandboxed first

Each plugin is an EmDash **sandboxed plugin**: one `src/plugin.ts` that exports a `SandboxedPlugin`, built by `emdash-plugin build` into `dist/plugin.mjs`. On Cloudflare it runs in its own Worker isolate through Worker Loader, and reaches EmDash only through the host bridge. The same build also runs in-process (`plugins: [...]` in `emdash()`), so one code path serves both.

That means:

- **Web APIs only.** No Node built-ins, no native modules. Crypto is `crypto.subtle`, compression is `CompressionStream`, QR codes are drawn by a small PNG encoder in the kit.
- **Declared capabilities.** `emdash-plugin.jsonc` lists every capability the code uses, with a comment saying why. The admin shows these when someone installs the plugin, and the host refuses anything undeclared. `docs/reference.md` and `docs/security.md` are generated from that list.
- **Plugin storage, not tables.** Records live in the plugin's own storage collections with declared indexes; internal state in `ctx.kv`; configuration in settings. Credentials are `secret` settings, which EmDash encrypts.
- **Block Kit admin.** Admin screens are Block Kit JSON built on the server (`@emdash-cms/blocks`), with no browser code to ship or audit.

## The call budget

In a Cloudflare sandbox every host call (`ctx.storage`, `ctx.kv`, `ctx.settings`, `ctx.content`, `ctx.email`, `ctx.http`) is a subrequest, and Worker Loader allows about 30 per invocation. A route or cron that goes over fails in production but not in a test host. So:

- Every invocation runs within a budget (`budget.ts` in the kit): 28 calls for requests; for background runs, the `callBudget` setting (default 28, higher when running in-process).
- Long work is split: batches sized to the budget left, cursors kept in KV, and the minute cron picks up where the last run stopped. Migrations run one step per call.
- Going over records a `kit:over:*` key, and **every test fails if one exists** after it runs. A test that needs more calls means the code needs splitting, not a bigger budget.

## The shared kit

`packages/kit` (`@cherwell/emdash-kit`) holds what every plugin needs. It's a private workspace package: `emdash-plugin build` bundles it into each plugin, so it's never a runtime dependency.

| Module | What it does |
| --- | --- |
| `result` | One response shape, `{ ok: true, ... }` or `{ ok: false, error: CODE, fields? }`, with stable error codes |
| `settings` | Every setting in one host call, with typed defaults |
| `budget` | The call budget above |
| `guard` | Rate limits in KV (keys hashed), Turnstile, a honeypot, bot and prefetch detection |
| `audit` | The audit trail: who changed what, with user ids rather than emails |
| `webhooks` | Signed outbound webhooks, queued and delivered by cron with backoff |
| `migrate` | Stored-data versions, one migration step per call |
| `fields` | Custom fields an install adds through a JSON setting |
| `signing` | Short-lived signed links for downloads and images an admin opens directly |
| `email`, `email-screens` | Emails as templates a site can rewrite, laid out like EmDash's own, and the Emails screen to edit them ([Email templates](emails.md)) |
| `csv`, `png`, `crypto`, `i18n`, `blocks`, `screens` | CSV parsing, a PNG encoder, hashing and tokens, message catalogues, Block Kit helpers, the shared webhook and audit screens |

## Site helpers

Some things only the site can do: answer on its own paths (`/s/<code>`, `/go/<slug>`), redirect to another host, or render a form. Plugins that need them ship small helpers for that in `src/astro.ts` (and `src/match.ts` where needed). `tsdown` compiles them to `dist/helpers` with type declarations, exported as `@cherwell/emdash-<slug>/astro`. They call the plugin's public routes, with a server key where the route needs one.

## Plugins that build on others

EmDash gives each plugin its own storage and no way to call another plugin. So a plugin that builds on another reaches it over HTTP: it posts to the other plugin's `service/*` routes on the site's own address, with a key both plugins hold in their settings. The kit's `pluginService` is the client. The CRM is the one such base today: Memberships, Wealth and private plugins (listing claims, a members area) keep their own records and use the CRM for organisations, people and roles. [The CRM service API](crm-service.md) is the contract.

## Tests

Each plugin has two test projects:

- **sandbox** (`tests/*.test.ts`): `@emdash-cms/plugin-test` builds the plugin and runs it through Worker Loader, EmDash's production sandbox wrapper and the host bridge, on workerd. Tests call routes, hooks and crons through the sandbox boundary, as EmDash would. Every test fails if any invocation went over the call budget. These are the source of truth for host behaviour.
- **unit** (`tests/unit/**`): the plugin's source imported directly in Node, run against `@cherwell/emdash-kit/testing`, an in-memory `PluginContext` that follows the host's rules where they matter (storage refuses queries on fields the manifest doesn't index, cursor paging, revisions, guarded updates) and counts host calls. These are fast and are what coverage measures.

`pnpm coverage` runs the unit projects with coverage. CI fails a package that drops below **100% of lines, statements, functions or branches**. Code that can never run is deleted, not covered with ignore comments. `packages/testing` has its own tests that pin the in-memory context to the host's behaviour.

## Rate limits

`allow()` keeps one bucket per subject (hashed, never stored in clear) and window. A plugin that declares a `rate_limits` storage collection (`{ "indexes": ["expiresAt"] }`) gets one reusable row per subject, and `sweepRateLimits()` removes 100 expired rows per two host calls, so a busy public route can't leave keys piling up. Without the collection, buckets fall back to KV keys, swept one at a time.

## Docs that can't drift

`scripts/docs.mjs` reads each manifest and build output and writes `docs/reference.md`, `docs/security.md` and the `llms.txt` files, and fills the plugin table in the README. CI runs it with `--check` and fails on any difference, and checks every registry section is within the registry's 2,000-character limit. Hand-written docs (`README.md`, `docs/overview.md`, `docs/install.md`, `docs/faq.md`) are reviewed like code.

## Releases

Versions and changelogs come from [Changesets](https://github.com/changesets/changesets). npm releases are published by CI with provenance. EmDash registry releases use `emdash-plugin release setup`, which adds a workflow that builds each plugin, attests it, and publishes it under the publisher's Atmosphere account. See [CONTRIBUTING.md](../CONTRIBUTING.md#releasing).
