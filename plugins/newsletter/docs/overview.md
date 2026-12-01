A newsletter that runs inside your EmDash site, built around consent. People sign up on your own pages, confirm by email and choose their topics in a preference centre. Editors write campaigns in the admin, send themselves a test, then send now or schedule. Sending runs from cron in small batches, so it fits a Cloudflare sandbox's per-run limits.

It suits site owners who want their list in their own database rather than a mailing service, and who need to show when and how each person agreed. Mail goes out through whichever email transport plugin the site already uses.

- **Double opt-in with evidence.** Each signup stores the consent wording shown, the time, the source page and a shortened network address, never the full IP. Unconfirmed signups are deleted after 14 days by default.
- **Scanner-safe links.** Email links open pages on your site that post back, so mail scanners can't confirm or unsubscribe anyone. Confirmation tokens are stored hashed and expire after 7 days by default.
- **Preference centre.** Subscribers pick topics, all emails or digests only, pause for up to a year, or unsubscribe, through a signed link.
- **Campaigns.** Light Markdown, sent as text and HTML. Target topics, schedule, pause, resume or cancel. Nobody is mailed twice; failed sends get up to three attempts.
- **Digests.** Entries published in chosen collections queue up for the next digest draft.
- **Bounces and suppression.** A webhook takes bounces and complaints. Suppressed addresses are kept only as hashes, and imports skip them.
- **Privacy and tools.** Subject access export and erasure, CSV import and export, custom fields, signed webhooks, an audit trail, a JSON API and MCP tools.
