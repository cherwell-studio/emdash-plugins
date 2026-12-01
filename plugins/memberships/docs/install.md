## 1. Install the CRM first

Memberships needs `@cherwell/emdash-crm` on the same site. It reaches the CRM over the CRM's service routes.

## 2. Add the plugin

```sh
npm install @cherwell/emdash-memberships
```

```ts
// astro.config.mjs
import crm from "@cherwell/emdash-crm";
import memberships from "@cherwell/emdash-memberships";
emdash({ plugins: [crm, memberships] });
```

It also runs sandboxed (`sandboxed: [...]`).

## 3. Share a service key

Make a long random value. Enter it as **Service key** in the CRM's settings and as **CRM service key** in Memberships' settings. Without it every CRM call is refused.

On Cloudflare Workers, add the `global_fetch_strictly_public` compatibility flag. A Worker that fetches its own custom domain needs it.

## 4. Settings

- **Membership plans:** lowest first, such as `bronze,silver,gold`.
- **What a membership can cover:** leave empty unless members pay separately per site or branch.
- **Membership term**, **Renewal reminders** and **Days after renewal before an unpaid membership lapses.**
- **Time zone:** for what day it is.
- **Reply-to address**, **Signature** and **Extra paragraph:** for reminders.

## 5. Check it works

- **Renewals** in the admin shows no key warning.
- **Record a term** finds an organisation by name.
- Marking a term paid shows its plan on the organisation in the CRM.
