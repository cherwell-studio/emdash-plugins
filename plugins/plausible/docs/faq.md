### What does it store about visitors?

Nothing. The plugin stores only reports, in its own key-value store. The proxy passes each visitor's IP address and user agent to Plausible, which uses them to count unique visitors and then discards them.

### Which snippet do I have?

Sites added to Plausible since late 2025 get their own script, `/js/pa-<id>.js`. Its outbound-link and download tracking are switched on in Plausible's site settings. Older sites use `/js/script.js`, and the plugin adds the extensions you choose to the file name. Enter whichever file your snippet names.

### My site sends its own events. Can I use only the reports?

Yes. Set **Tracking** to **Off**. The plugin adds nothing to your pages and the reports work as before.

### The plugin runs sandboxed. How do I add the tag?

EmDash 1.6 doesn't add page fragments from sandboxed plugins. Draw the same tag in your layout's `<head>`:

```astro
---
import { plausibleTag } from "@cherwell/emdash-plausible/astro";
const tag = plausibleTag({ domain: "example.com", nonce: Astro.locals.cspNonce }, { path: Astro.url.pathname });
---
<Fragment set:html={tag} />
```

### Why does Plausible refuse the Stats API key?

Check the key in the settings, and that your Plausible plan includes the Stats API.

### How fresh are the reports?

They're kept for **Keep reports for** minutes (15 by default). **Refresh** asks Plausible straight away.

### Does it work with a self-hosted Plausible?

The proxy does: pass `host` to `plausibleProxy`. Reports read plausible.io only for now.
