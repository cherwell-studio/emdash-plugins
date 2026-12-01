### What does it store about visitors?

Nothing, and it sets no cookies. The proxy passes each visitor's IP address and browser headers to Plausible. Plausible hashes them with a salt it deletes daily and never stores the raw values.

### Which snippet do I have?

Look at the snippet under **Site settings ▸ Site installation** in Plausible. Sites added since late 2025 use `/js/pa-<id>.js`, whose options are set in Plausible. Older sites use `/js/script.js`, and the plugin adds the extensions you turn on. Enter the file in **Script file**.

### My site sends its own events. Can I use only the reports?

Yes. Set **Tracking** to **Off**. The plugin adds nothing to your pages.

### The plugin runs sandboxed. How do I add the tag?

EmDash 1.6 doesn't add page fragments from sandboxed plugins. Call `plausibleTag` from `@cherwell/emdash-plausible/astro` in your layout's `<head>`, with the same settings and your CSP nonce. The README has an example.

### How do I leave out my own visits?

Run `localStorage.plausible_ignore = true` in your browser's console on the site. Or block your IP address in Plausible's site settings.

### Why does Plausible refuse the Stats API key?

The Stats API is a Business-plan feature. Check the key, and that your plan includes it.

### Events arrive as 202 but don't show up

Plausible drops events that come without the visitor's IP address, and says so with an `x-plausible-dropped: 1` response header. Check that your adapter gives Astro `clientAddress`, or that `CF-Connecting-IP` reaches the route.

### How fresh are the reports?

They're kept for **Keep reports for** minutes (15 by default). **Refresh** asks Plausible straight away.

### Does it work with a self-hosted Plausible?

The proxy does: pass `host` to `plausibleProxy`. Reports read plausible.io only.
