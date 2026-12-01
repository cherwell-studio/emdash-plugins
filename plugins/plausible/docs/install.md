## 1. Add the plugin

```sh
npm install @cherwell/emdash-plausible
```

```ts
// astro.config.mjs
import plausible from "@cherwell/emdash-plausible";
emdash({ plugins: [plausible] });
```

Install it in-process, as above, for the plugin to add the tag. EmDash 1.6 doesn't add page fragments from sandboxed plugins; a sandboxed install still gives reports, and your layout draws the tag with `plausibleTag`.

## 2. Add the proxy route

```ts
// src/pages/p/[...path].ts
import { plausibleProxy } from "@cherwell/emdash-plausible/astro";

export const prerender = false;
export const { GET, HEAD, POST } = plausibleProxy();
```

It serves `GET /p/js/<file>.js` and `POST /p/api/event` and nothing else. For a self-hosted Plausible CE, pass `host: "https://stats.example.com"`. If the route is elsewhere, set **Proxy path** to match.

## 3. Settings

- **Site domain:** the site as Plausible knows it, such as `example.com`.
- **Script file:** the file in your Plausible snippet, `/js/pa-<id>.js` or `/js/script.js`.
- **Stats API key:** for reports (Plausible's Business plan). Create one under **Account settings ▸ API keys**.
- **Paths not tracked:** add any area visitors sign in to.
- **Tracking:** **Off** if your site already sends its own events.

In Plausible, add `page_type` and `collection` under **Custom properties** to report on them.

## 4. Check it works

- A public page's source has the script under `/p/js/`.
- A visit shows in Plausible's live view.
- **Analytics** in the admin shows numbers.
