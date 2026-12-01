## 1. Install the plugin

In **Admin ▸ Plugins ▸ Browse**, search for *Affiliate Links* and approve its capabilities: `content:read`, `schema:read` (scanning content for Opportunities), `email:send` (the optional weekly summary) and `network:request:unrestricted`. Then:

```sh
npm install @cherwell/emdash-affiliates
```

## 2. Add the /go/ route

```ts
// src/pages/go/[...path].ts
import { goRoute } from "@cherwell/emdash-affiliates/astro";
export const { GET, HEAD } = goRoute({ key: import.meta.env.AFFILIATES_KEY });
```

Set `AFFILIATES_KEY` to a long random value and enter it as the plugin's **Server key**. If you change the **Path** setting (default `/go/`), move the route to match.

## 3. Mark links in your templates

```astro
---
import { affiliates } from "@cherwell/emdash-affiliates/astro";
const aff = await affiliates(Astro);
const book = aff.decorate(entry.data.booking_url, null, { placement: "hero" });
---
{aff.hasAffiliateLinks(entry.data) && <p>{aff.disclosure}</p>}
<a href={book.href} rel={book.rel} {...book.attributes}>Book</a>
<PortableText value={aff.decoratePortableText(entry.data.body)} />
<script is:inline set:html={aff.sourceScript} />
```

The placement and the script are optional.

## 4. Add a programme

As an administrator, enter your network account under **Affiliates ▸ Networks**, then add and activate the programme under **Programmes**. **Opportunities** suggests which to join.

## Check it works

1. A page linking to the merchant should, within a minute, point to `/go/u?to=…` with `rel="sponsored noopener"`.
2. Clicking it should reach the network's tracking link, then the merchant.
3. **Performance** should show the click. A 404 from `/go/` means `AFFILIATES_KEY` and **Server key** differ, or no active programme covers that host.

Postbacks, sync, geo links, alerts and settings: see [README.md](../README.md).
