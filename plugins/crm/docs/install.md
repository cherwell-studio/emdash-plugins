## Install

From the registry: **Admin ▸ Plugins ▸ Browse**, search for *CRM*, and approve its capabilities (`content:read`, `network:request:unrestricted`).

Or from npm:

```sh
npm install @cherwell/emdash-crm
```

```ts
// astro.config.mjs
import crm from "@cherwell/emdash-crm";
emdash({ plugins: [crm] }); // or sandboxed: [crm]
```

## Configure

It works with no settings. Then, as you need them:

- **Roles** (`roles`): your roles and permissions as JSON, highest first. Empty uses owner, manager, billing and contact.
- **Custom fields** (`orgFields`, `personFields`): extra fields as JSON.
- **Time zone** (`timeZone`): for task due dates, if not UTC.
- **Webhook signing secret** (`webhookSecret`): before adding webhooks.

## Plugins that build on it

Set **Service key** (`serviceKey`) to a long random value, and give each plugin that uses the CRM, such as Memberships, the same value in its own settings. Without it they're refused.

They call the CRM on your site's own address. On Cloudflare Workers, add the `global_fetch_strictly_public` compatibility flag so a Worker can fetch its own domain.

## Check it works

1. Add an organisation in **CRM ▸ Organisations**, and a person as its owner.
2. Open the organisation: the people tab lists them with their role.
3. With a Service key set, install Memberships and record a term: its plan shows on the organisation page.

See [README.md](../README.md) for roles, settings, the API and webhooks.
