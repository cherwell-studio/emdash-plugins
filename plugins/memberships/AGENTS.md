# Agent instructions: Memberships

This is `@cherwell/emdash-memberships` (registry slug `memberships`) in the `cherwell-studio/emdash-plugins` monorepo.

## Read first

- `../../skills/creating-plugins/SKILL.md`, completely, before any change. It explains how sandboxed EmDash plugins, capabilities, routes, storage and Block Kit work.
- `../../docs/crm-service.md`: the CRM's service API. Memberships can't read the CRM's storage; every organisation or person read and write goes through it.
- `emdash-plugin.jsonc` (identity, capabilities, storage, admin pages, settings) and `src/plugin.ts` (hooks, routes, MCP tools).

## Layout

- `src/plugin.ts`: hooks (`plugin:activate`, `cron`), routes and MCP tools.
- `src/terms.ts`: recording, paying and ending terms, reminders, lapses, and the queue of plan updates the CRM missed.
- `src/crm.ts`: the CRM's service routes, through `crmService` from the kit.
- `src/emails.ts`: the email catalogue (the renewal reminder), edited on the kit's Emails screen (`../../docs/emails.md`).
- `src/importer.ts`: the CSV import queue.
- `src/model.ts`: the term record, settings and date helpers.
- `src/admin.ts` and `src/strings.ts`: the Block Kit admin pages and their text.
- `tests/plugin.test.ts`: runtime tests through `@emdash-cms/plugin-test`, with the CRM's answers queued on `host.http`.
- `tests/unit/`: source tests against `@cherwell/emdash-kit/testing`; `helpers.ts` has `fakeCrm`, an in-memory CRM service.

## Rules

- The shared kit is `@cherwell/emdash-kit` (`packages/kit`). It is bundled into the plugin at build time. Keep it a devDependency.
- Every CRM call is one host call. Count them in `CALLS_PER_REMINDER`, `CALLS_PER_LAPSE` and `CALLS_PER_ROW` when you add one. The reminder template is read once a run (`CALLS_FOR_TEMPLATE`).
- Respect the call budget. Every route, hook and cron run is wrapped with `budgeted()` (28 host calls by default; cron runs use the `callBudget` setting). Going over writes a `kit:over:<name>` KV entry, and tests fail if one exists.
- A CRM outage must never lose work: refuse before writing, or queue and retry. Timeline lines and audit records may be skipped with a log.
- Events are named `memberships.term.*`. The CRM refuses names starting `crm.`.
- Bump the version in `package.json` and add a CHANGELOG entry when runtime behaviour or the trust contract changes.
- Docs: British English, short sentences, no marketing words. Do not edit `docs/reference.md`, `docs/security.md` or `llms.txt` by hand; they are generated.

## Commands

```sh
pnpm --filter @cherwell/emdash-memberships validate
pnpm --filter @cherwell/emdash-memberships typecheck
pnpm --filter @cherwell/emdash-memberships test
pnpm --filter @cherwell/emdash-memberships coverage
pnpm --filter @cherwell/emdash-memberships build
```

Then, at the repo root, `pnpm build && pnpm run docs` regenerates `docs/reference.md`, `docs/security.md` and `llms.txt`.
