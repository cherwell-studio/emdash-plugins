### What does it store about visitors?

No cookies, IP addresses or full referrer URLs. Each click adds to daily counts, a country code (from Cloudflare's `cf-ipcountry`) and the referrer's hostname. To drop repeat clicks, a truncated SHA-256 hash of the IP address forms a short-lived rate-limit key in plugin KV.

### Are QR codes made by an outside service?

No. The plugin draws the PNG itself. Its URL is signed and lasts an hour, so nobody can use your site to make other QR codes. A scan adds `qr=1`, so scans are counted apart from clicks.

### Do bots inflate the numbers?

The site route treats known crawlers, link previews, mail scanners and prefetches as bots. Bots go in a separate count. `HEAD` requests count nothing. A person is counted once a minute per IP address per link.

### Can I import links from Bitly or another shortener?

Yes, as CSV. Export from the other service, rename the columns to `target`, `code`, `title`, `campaign`, `scope`, `utm_source`, `utm_medium`, `utm_campaign` and `expires` (YYYY-MM-DD), and paste it on **Import and export**. Rows (up to 5,000 per paste) are created in the background; taken codes are skipped. Click history is not imported.

### What happens when an entry moves?

A link to `collection:id` looks up the entry's public URL on every visit, so it follows renames. If the entry has no public URL, the visitor goes to the fallback.

### What do visitors see for a missing, disabled or expired link?

A 302 to the **Fallback** setting (default `/`). Disabled and expired links keep their numbers.

### Does it work with several sites?

Yes. Pass a site key as `scope` from your site route. A code can belong to one site or be shared; a site's own code wins over a shared one.

### Can someone call the plugin directly to fake clicks?

No. The `resolve` route answers only with the server key, which the site route sends.
