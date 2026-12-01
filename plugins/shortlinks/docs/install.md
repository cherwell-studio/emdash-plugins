## 1. Add the plugin

From the registry: **Admin ▸ Plugins ▸ Browse**, search for *Short Links*, and approve its capabilities (`content:read`, `network:request:unrestricted`).

From npm:

```sh
npm install @cherwell/emdash-shortlinks
```

```ts
// astro.config.mjs
import shortlinks from "@cherwell/emdash-shortlinks";
emdash({ plugins: [shortlinks] }); // or sandboxed: [shortlinks]
```

Your site still needs the npm package for the route below.

## 2. Add the route

EmDash does not let a plugin redirect to another site, so your site does the redirect:

```ts
// src/pages/s/[code].ts
import { shortlinkRoute } from "@cherwell/emdash-shortlinks/astro";

export const { GET, HEAD } = shortlinkRoute({ key: import.meta.env.SHORTLINKS_KEY });
```

If one install serves several sites, add `scope: (ctx) => ctx.locals.site?.key` (whatever your middleware sets).

## 3. Match the key and path

- Set the env var `SHORTLINKS_KEY` to a long random value.
- Enter the same value in the plugin's **Server key** setting (`serverKey`). Without it the plugin refuses every lookup.
- If the route is not at `src/pages/s/[code].ts`, set **Path** (`prefix`, default `/s/`) to match.
- Set **Time zone** (`timeZone`) for daily numbers and expiry.

## 4. Optional: a short domain

Point the short domain at the same site, then set **Public address** (`publicOrigin`), for example `https://exm.pl`. QR codes and copy links then use it. With several sites, use **Per-site addresses** (`scopeOrigins`) instead.

## 5. Check it works

1. Open **Short links** in the admin and create a link to `https://example.com/`.
2. Visit `/s/<code>` on your site. You should get a 302 to the target with an `X-Shortlink: active` header.
3. Open the link in the admin. The click shows in the report.

`X-Shortlink: missing` with a valid code usually means a key mismatch. See [README.md](../README.md) for all settings.
