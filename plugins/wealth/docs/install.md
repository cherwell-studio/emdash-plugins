## 1. Install the CRM first

Wealth needs `@cherwell/emdash-crm` on the same site. It reaches the CRM over the CRM's service routes.

## 2. Add the plugin

```sh
npm install @cherwell/emdash-wealth
```

```ts
// astro.config.mjs
import crm from "@cherwell/emdash-crm";
import wealth from "@cherwell/emdash-wealth";
emdash({ plugins: [crm, wealth] });
```

It also runs sandboxed (`sandboxed: [...]`).

## 3. Share a service key

Make a long random value. Enter it as **Service key** in the CRM's settings and as **CRM service key** in Wealth's settings. Without it, plans can't be created or linked to CRM clients, and the dashboard says so.

On Cloudflare Workers, add the `global_fetch_strictly_public` compatibility flag. A Worker that fetches its own custom domain needs it.

## 4. Settings

- **Currency:** ISO code for amounts, such as `GBP` or `USD`.
- **Return, inflation and withdrawal rates:** used by projections and the retirement check.
- **Emergency months, savings rate and costly debt rate:** thresholds for the plan checks.
- **Review cycle:** months from a review to the next one.
- **Time zone:** decides what today is for review dates.

## 5. Check it works

- **Wealth dashboard** shows no key warning.
- **Financial plans** finds a CRM client by name and creates a plan.
- The client's timeline in the CRM shows the new plan.
