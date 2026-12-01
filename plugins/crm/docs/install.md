## Install

From the registry: **Admin ▸ Plugins ▸ Browse**, search for *CRM and Memberships*, and approve its capabilities (`content:read`, `email:send`, `network:request:unrestricted`).

Or from npm. You need the package for the site helpers even if the plugin itself came from the registry:

```sh
npm install @cherwell/emdash-crm
```

```ts
// astro.config.mjs: only if you install the plugin from npm
import crm from "@cherwell/emdash-crm";
emdash({ plugins: [crm] }); // or sandboxed: [crm]
```

## Configure

In the plugin's settings, set at least **Membership plans** (`plans`, e.g. `bronze,silver,gold`). For claims, set **Collections people may claim** (`claimCollections`, e.g. `listing`).

For a members area, generate two long random values:

- **Server key** (`serverKey`): the same value as your site's `CRM_KEY` secret.
- **Member pass key** (`passKey`): shared with any plugin that verifies member passes.

## Wire up the site

```ts
import { crmClient, sendSignInLink, submitClaim, confirmClaim } from "@cherwell/emdash-crm/astro";
import { verifyPass } from "@cherwell/emdash-crm/assertion";
```

- Sign-in page (POST): `sendSignInLink(Astro, { key: env.CRM_KEY, email, next: "/members", adapter, createMagicLinkUrl })`. Its path goes in **Members area sign-in page** (`membersUrl`, default `/members/sign-in`).
- Members pages: `crmClient(Astro).me()`.
- Entry pages: a form that calls `submitClaim(Astro, formData, "listing:<id>")`.
- `/claim/confirm` (or `claimConfirmUrl`): show a button; on POST call `confirmClaim(Astro, token)`.

Set **Time zone** (`timeZone`) if your renewal dates aren't in UTC.

## Check it works

1. Add an organisation in **CRM ▸ Organisations** with a person whose email you can read.
2. Request a sign-in link for that address. The email arrives and the link opens `/members`.
3. On a members page, `crm.me()` returns `ok: true` and lists the organisation.

See [README.md](../README.md) for roles, settings, the API and webhooks.
