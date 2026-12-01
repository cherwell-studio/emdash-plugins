## 1. Install the plugin

In your EmDash admin, go to **Admin ▸ Plugins ▸ Browse**, search for *Affiliate Links* and approve its capabilities (`content:read`, `network:request:unrestricted`). Then add the site helpers:

```sh
npm install @cherwell/emdash-affiliates
```

## 2. Add the /go/ route

```ts
// src/pages/go/[...path].ts
import { goRoute } from "@cherwell/emdash-affiliates/astro";
export const { GET, HEAD } = goRoute({ key: import.meta.env.AFFILIATES_KEY });
```

Set the `AFFILIATES_KEY` environment variable to a long random value. Enter the same value in the plugin's **Server key** setting (`serverKey`). If you change the **Path** setting (`prefix`, default `/go/`), move the route to match.

## 3. Mark links in your templates

```astro
---
import { affiliates } from "@cherwell/emdash-affiliates/astro";
const aff = await affiliates(Astro);
const book = aff.decorate(entry.data.booking_url);
---
{aff.hasAffiliateLinks(entry.data) && <p>{aff.disclosure}</p>}
<a href={book.href} rel={book.rel}>Book</a>
<PortableText value={aff.decoratePortableText(entry.data.body)} />
```

## 4. Add a programme

As an administrator, under **Affiliates ▸ Networks**, enter your account (for Awin, `publisher_id`). Under **Programmes**, add the merchant's programme and activate it.

## Check it works

1. Open a page that links to the merchant. Within a minute, the link should point to `/go/u?to=…` with `rel="sponsored noopener"`.
2. Click it. You should land on the network's tracking link, which forwards to the merchant.
3. **Affiliates ▸ Performance** should show the click within a minute. A 404 from `/go/` means `AFFILIATES_KEY` and **Server key** differ, or no active programme covers that host.

For postbacks, reporting-API sync and every setting, see [README.md](../README.md).
