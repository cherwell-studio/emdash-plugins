# @cherwell/emdash-kit

What every Cherwell Studio EmDash plugin shares: one result shape, settings in one call, the call budget, rate limits and bot checks, the audit trail, signed webhooks, data migrations, custom fields, signed links, CSV, PNG, i18n, Block Kit helpers and admin screens, and email templates with their Emails screen.

It's a library, not a plugin. A plugin bundles it at build time, so it is never a runtime dependency of the plugin you install.

```sh
pnpm add -D @cherwell/emdash-kit
```

For unit tests, `@cherwell/emdash-kit/testing` is an in-memory `PluginContext` that follows the host's storage, KV, settings, email and HTTP rules and counts host calls. See [testing](https://github.com/cherwell-studio/emdash-plugins/blob/main/docs/testing.md).

Read [the kit guide](https://github.com/cherwell-studio/emdash-plugins/blob/main/docs/kit.md) for each module, and [email templates](https://github.com/cherwell-studio/emdash-plugins/blob/main/docs/emails.md) for the Emails screen.

MIT licensed.
