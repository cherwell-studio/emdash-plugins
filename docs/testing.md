# Testing

Each plugin has two vitest projects:

- **sandbox** (`tests/*.test.ts`): the built plugin in EmDash's real sandbox (Worker Loader and the host bridge, on workerd), through `@emdash-cms/plugin-test`. What passes here behaves the same on Cloudflare.
- **unit** (`tests/unit/**`): the plugin's source in Node against `@cherwell/emdash-kit/testing`. Fast, and the one coverage is measured on.

```sh
pnpm --filter @cherwell/emdash-<slug> test        # both projects
pnpm --filter @cherwell/emdash-<slug> coverage    # unit, with coverage
pnpm coverage                                     # every package
```

Every package holds 100% coverage on statements, branches, functions and lines; its `vitest.config.ts` fails below that. Code that can never run is deleted rather than covered with `v8 ignore` comments.

## @cherwell/emdash-kit/testing

The kit's `testing` entry (`packages/kit/src/testing.ts`) is an in-memory `PluginContext` whose storage, KV, settings, email, HTTP, content, schema and cron behave like the host's, pinned by its own tests.

```ts
import { createTestContext } from "@cherwell/emdash-kit/testing";

const t = createTestContext({ dir, settings: { crmKey: "k" }, fetch: (url, init) => new Response("…") });
// t.ctx is the plugin context; t.calls.log lists host calls; t.sent holds emails; t.kv and t.storage are inspectable.
```

- `dir` reads the plugin's `emdash-plugin.jsonc`, so declared storage collections and their indexes exist.
- `fetch` answers `ctx.http.fetch`; leave it out to run without network access.
- Unit tests assert no `kit:over:*` key is left after each invocation (the call budget).

## The fake CRM

`@cherwell/emdash-crm/testing` answers the CRM's service routes ([crm-service.md](crm-service.md)) from memory, with the same key header, answer shape and refusals, so a plugin built on the CRM can be tested without it. It lives in the CRM's own package, beside the service it imitates, and a contract test there (`plugins/crm/tests/unit/service-fake.test.ts`) runs the same calls against both and requires the same answers, so it can't drift from the real API:

```ts
import { CRM_KEY, fakeCrm } from "@cherwell/emdash-crm/testing";

const crm = fakeCrm();
const t = createTestContext({ dir, settings: { crmKey: CRM_KEY }, fetch: crm.fetch });
const orgId = crm.orgWithOwner("Hook Norton Brewery", "sam@hooky.example");
```

It holds organisations, people, links, timeline lines and records, and can be told to refuse the next call to a route (`refuseNext`). Memberships' own tests keep a smaller fake of their own.
