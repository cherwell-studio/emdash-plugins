# @cherwell/emdash-testing

An in-memory EmDash `PluginContext` for fast unit tests that import a plugin's source in Node: storage with queries and indexes, KV with revisions, settings, content, email capture, fetch, cron and the call counter, with helpers to call routes and run hooks as EmDash would.

```sh
pnpm add -D @cherwell/emdash-testing
```

```ts
import { callRoute, createTestContext } from "@cherwell/emdash-testing";
import plugin from "../src/plugin";

const t = createTestContext({ dir: new URL("..", import.meta.url).pathname, settings: { apiKey: "k" } });
const res = await callRoute(t, plugin, "subscribe", { email: "sam@example.com" });
```

Testing a plugin built on the CRM? Its fake service is `@cherwell/emdash-crm/testing`, in the CRM's own package.

Read [the testing guide](https://github.com/cherwell-studio/emdash-plugins/blob/main/docs/testing.md). MIT licensed.
