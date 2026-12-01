# Getting started

This guide adds one plugin, Short Links, to an EmDash site and checks it works. Every plugin follows the same three steps: register it, wire its site helper, and match a secret between the site and the plugin's settings. Each plugin's `docs/install.md` has its exact steps.

You need an EmDash 1.x site (Astro on Cloudflare Workers, or Node for local development).

## 1. Register the plugin

Install it from the admin (**Plugins ▸ Browse**, search for *Short Links*, approve its capabilities), or from npm:

```sh
npm install @cherwell/emdash-shortlinks
```

```js
// astro.config.mjs
import { defineConfig } from "astro/config";
import emdash from "emdash/astro";
import shortlinks from "@cherwell/emdash-shortlinks";

export default defineConfig({
	integrations: [
		emdash({
			// sandboxed: each plugin in its own isolate, with only its declared capabilities (Workers Paid, Worker Loader).
			// plugins: the same descriptor, in-process. Fine for local development and small sites.
			sandboxed: [shortlinks],
		}),
	],
});
```

Even when the plugin itself comes from the registry, install the npm package if you use its site helpers.

## 2. Wire the site helper

EmDash doesn't let a plugin answer on your site's own paths, so the site adds a small route that calls the plugin:

```ts
// src/pages/s/[code].ts
import { shortlinkRoute } from "@cherwell/emdash-shortlinks/astro";

export const { GET, HEAD } = shortlinkRoute({ key: import.meta.env.SHORTLINKS_KEY });
```

Helpers are plain functions compiled to JavaScript with type declarations. Their signatures are in each plugin's `docs/reference.md` under **Site helpers**.

## 3. Match the server key

Public routes that only your site should call (resolving a short link, recording an affiliate click) require a server key:

1. Generate a long random value, for example `openssl rand -hex 32`.
2. Set it in your site's environment (`SHORTLINKS_KEY` here; `.dev.vars` locally, a Worker secret in production).
3. Paste the same value into the plugin's **Server key** setting under **Plugins ▸ Short Links ▸ Settings**.

## 4. Check it works

1. In the admin, open **Short links** and create a link to `https://example.com/`.
2. Visit `/s/<code>` on your site. You get a `302` to the target with an `X-Shortlink: active` header.
3. Reopen the link in the admin: the click is counted.

`X-Shortlink: missing` for a code that exists usually means the server keys don't match.

## Next

- Each plugin's README covers its settings, API, webhooks and limits.
- [How the plugins are built](architecture.md) explains the sandbox, capabilities and call budgets, which matter if you run the plugins sandboxed on Cloudflare.
- AI agents can read [`llms.txt`](../llms.txt) to find the right page, or [`llms-full.txt`](../llms-full.txt) for everything at once.
