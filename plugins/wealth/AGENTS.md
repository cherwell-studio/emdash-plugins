# Agent instructions: Wealth

This is `@cherwell/emdash-wealth` (registry slug `wealth`) in the `cherwell-studio/emdash-plugins` monorepo. It holds financial plans for organisations in the CRM plugin, with a client dashboard, rule-based plan checks, projections, goals and reviews.

## Read first

- `../../skills/creating-plugins/SKILL.md`: how EmDash sandboxed plugins, capabilities, routes, storage and Block Kit work.
- `../../docs/architecture.md`: this repository's rules (call budget, shared kit, generated docs).
- `../../docs/crm-service.md`: the CRM's service API. Wealth can't read the CRM's storage; every organisation lookup, timeline line and audit record goes through it.
- `emdash-plugin.jsonc` (identity, capabilities, storage, admin pages, settings) and `src/plugin.ts` (routes and MCP tools).

## Layout

- `src/plugin.ts`: staff routes (`plans/*`, `goals/*`), the admin route and MCP tools.
- `src/plans.ts`: input shapes, creating and updating plans, reviews, goals, and the CRM events.
- `src/finance.ts`: projections, retirement and goal arithmetic, the plan checks and presentation helpers.
- `src/model.ts`: record types, settings, date and money helpers.
- `src/crm.ts`: the CRM service routes, through `crmService` from the kit, and `quietly`.
- `src/admin.ts` and `src/strings.ts`: the Block Kit dashboard, plans list, plan detail and their text.
- `tests/plugin.test.ts`: runtime tests through `@emdash-cms/plugin-test`, with the CRM's answers queued on `host.http`.
- `tests/unit/`: source tests against `@cherwell/emdash-kit/testing`; `helpers.ts` has `fakeCrm` and `seedPlan`.

## Rules

- The shared kit is `@cherwell/emdash-kit` (`packages/kit`). It is bundled into the plugin at build time. Keep it a devDependency.
- Every CRM call is one host call. Stay within the 28-call budget; tests fail if any invocation leaves a `kit:over:*` key.
- A CRM outage must never lose work: creating a plan is refused before writing; timeline lines and audit records on later changes are logged and skipped with `quietly`.
- Plan checks are fixed rules. Never send plan data anywhere except the CRM calls above, and keep every finding's rule, threshold and numbers explainable.
- Events are named `wealth.*`. The CRM refuses event names starting `crm.`.
- Docs: British English, short sentences, no marketing words. Do not edit `docs/reference.md`, `docs/security.md` or `llms.txt` by hand; they are generated. `docs/overview.md`, `docs/install.md`, `docs/faq.md` and `CHANGELOG.md` stay under 2,000 characters each.
- Add a changeset for any user-visible change.

## Commands

```sh
pnpm --filter @cherwell/emdash-wealth validate
pnpm --filter @cherwell/emdash-wealth typecheck
pnpm --filter @cherwell/emdash-wealth test
pnpm --filter @cherwell/emdash-wealth coverage
pnpm --filter @cherwell/emdash-wealth build
```

Then, at the repo root, `pnpm build && pnpm run docs` regenerates `docs/reference.md`, `docs/security.md`, `llms.txt` and the root docs; CI fails if they're out of date.
