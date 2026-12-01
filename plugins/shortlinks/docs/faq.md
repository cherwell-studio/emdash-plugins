### What does it store about visitors?

No cookies, IP addresses or full referrer URLs. Each click adds to daily counts, a country code (Cloudflare's `cf-ipcountry`) and the referrer's hostname; either can be turned off. To drop repeat clicks, a truncated SHA-256 hash of the IP address forms a short-lived rate-limit row in plugin storage.

### Are QR codes made by an outside service?

No. The plugin draws the PNG itself, from a signed URL that lasts an hour, so nobody can use your site to make other QR codes. A scan adds `qr=1`, so scans are counted apart from clicks.

### Do bots inflate the numbers?

The site route counts known crawlers, link previews, mail scanners and prefetches separately, as bots. `HEAD` requests count nothing. A person is counted once per **Repeat window** (a minute) per IP address per link.

### Can I import links from Bitly or another shortener?

Yes, as CSV with the columns `target`, `code`, `title`, `campaign`, `scope`, `utm_source`, `utm_medium`, `utm_campaign` and `expires` (YYYY-MM-DD), pasted on **Import and export**. Up to 5,000 rows wait in the queue and are created in the background; taken codes are skipped. Click history isn't imported.

### What happens when an entry moves?

A link to `collection:id` looks up the entry's public URL on every visit, so it follows renames. If the entry has no public URL, the visitor goes to the fallback.

### What do visitors see for a missing, disabled or expired link?

A 302 to **Fallback** (default `/`). They keep their numbers. Expiry dates end at midnight in the **Time zone** setting.

### Does it work with several sites?

Yes. Pass a site key as `scope` from your site route. A code can belong to one site or be shared; a site's own code wins.

### Can someone call the plugin directly to fake clicks?

No. The `resolve` route answers only with the server key, which the site route sends.
