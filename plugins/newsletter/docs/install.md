## 1. Add the plugin

From the registry: **Admin ▸ Plugins ▸ Browse**, search for *Newsletter* and approve its capabilities (`email:send`, `content:read`, `network:request:unrestricted`).

From npm (the site helpers need it either way):

```sh
npm install @cherwell/emdash-newsletter
```

```ts
// astro.config.mjs
import newsletter from "@cherwell/emdash-newsletter";
emdash({ sandboxed: [newsletter] }); // or plugins: [newsletter]
```

Mail goes through `email:send`, so the site needs an EmDash email transport plugin. Without one, no confirmation emails go out and campaigns refuse to start (`NO_EMAIL_TRANSPORT`).

## 2. Fill in settings

- **Sender name** and **Postal address**: required to send (`SENDER_DETAILS_MISSING`).
- **Topics**, comma-separated: `events,offers`.
- **Consent wording**: what your form shows.
- **Bounce webhook secret**, if your provider reports bounces.

No environment variables. Secrets are settings, encrypted with `EMDASH_ENCRYPTION_KEY`.

## 3. Add three site pages, using the `./astro` helper

```ts
// src/pages/newsletter/subscribe.ts
import { newsletter } from "@cherwell/emdash-newsletter/astro";
export const POST = (ctx) => newsletter(ctx).subscribeFromForm();
```

Forms post `email` and `topics` to it, then go to their `next` field or the **Thanks page** setting (`/newsletter/thanks`).

- `/newsletter/confirm`: a button that posts `s` and `t` back, handled by `confirmFromForm()`.
- `/newsletter/manage`: the preference centre, using `preferences()` and `updateFromForm()`.

If the confirm or manage paths differ, set **Confirm page** and **Preference centre page**. Full examples: [README.md](../README.md).

## 4. Check it works

1. Sign up with your own address. A confirmation email should arrive.
2. Open the link and press the button. You should see a preferences link.
3. In **Newsletter ▸ Campaigns**, draft a campaign and run **Send a test to me**.
