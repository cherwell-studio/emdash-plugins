## 1. Add the plugin

```sh
npm install @cherwell/emdash-plausible
```

```ts
// astro.config.mjs
import plausible from "@cherwell/emdash-plausible";
emdash({ plugins: [plausible] });
```

Install it in-process, as above, for the plugin to add the tag. EmDash 1.6 doesn't add page fragments from sandboxed plugins. A sandboxed install still gives reports; see the FAQ for the tag.

## 2. Add the proxy route

```ts
// src/pages/p/[...path].ts
import { plausibleProxy } from "@cherwell/emdash-plausible/astro";

export const prerender = false;
export const { GET, HEAD, POST } = plausibleProxy();
```

It serves `GET /p/js/<file>.js` and `POST /p/api/event` and nothing else. For a self-hosted Plausible CE, pass `host: "https://stats.example.com"`. If you put the route elsewhere, set **Proxy path** to match.

## 3. Settings

- **Site domain:** the site as Plausible knows it, such as `example.com`.
- **Script file:** the file named in your Plausible snippet, `/js/pa-<id>.js` or `/js/script.js`.
- **Stats API key:** create one in Plausible under **Account settings ▸ API keys**, for the reports.
- **Paths not tracked:** add any area visitors sign in to.

## 4. Check it works

- Open a public page and look for the script under `/p/js/` in the page source.
- Visit the page and watch Plausible's live view.
- Open **Analytics** in the admin.
