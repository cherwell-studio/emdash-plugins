Install from the registry (**Admin ▸ Plugins ▸ Browse**, search for *Multisite*), or from npm:

```sh
npm install @cherwell/emdash-multisite
```

**1. Set up the plugin.** Add a taxonomy named `site` to the collections you want to share. In the plugin's settings, list those collections under **Collections shared between sites**. Add your sites on **Multisite ▸ Sites**, canonical domain first.

**2. Add the middleware.** It resolves the host and sets `Astro.locals.site` and `Astro.locals.locale`.

```ts
// src/middleware.ts
import { multisite } from "@cherwell/emdash-multisite/astro";
import { defineMiddleware } from "astro:middleware";

const resolve = multisite({ dev: import.meta.env.DEV });
export const onRequest = defineMiddleware((ctx, next) => resolve(ctx as never, next));
```

In development, add `?site=<key>` to a URL to switch sites.

**3. Keep pages to the current site.** Pass `siteWhere(Astro.locals.site)` as the `where` option of `getEmDashCollection`.

**4. Give each host its own sitemap and robots.txt.**

```ts
// src/pages/robots.txt.ts
import { robotsTxt } from "@cherwell/emdash-multisite/astro";
export const GET = ({ locals }) =>
  new Response(robotsTxt(locals.site), { headers: { "Content-Type": "text/plain" } });
```

Build `src/pages/sitemap.xml.ts` with `sitemapXml()` and `siteUrl()`. README.md has the full example.

**Check it works.** On a production build (redirects and 404s are off in development), request a page with each domain's `Host` header. The canonical domain should return the page with `Vary: Host`. A secondary domain should return a 301 to the canonical one. An unknown host should return a 404. Each `/robots.txt` should name that site's own sitemap.

See [README.md](../README.md) for languages, per-site wording and the full helper list.
