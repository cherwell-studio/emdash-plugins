CRM and Memberships keeps the organisations and people an EmDash site works with, their membership terms and renewals, and claims on the site's listings. Members sign in to a members area on your site to keep their own details right.

It suits organisations that have members: tourism boards, chambers of commerce, business improvement districts, clubs and associations. Memberships are invoiced outside the plugin; there is no payment processor.

- **Organisations and people.** A person can belong to several organisations, each with a role such as owner, manager, billing or contact. Links are dated, so history is kept. Both take tags and custom fields.
- **Membership terms.** Plans you define, for an organisation or a person, with optional scopes such as a site or a branch. An unpaid renewal waits beside the active term until staff mark it paid.
- **Renewal reminders and lapses.** Emails go out at set days before renewal, to the billing role first. Unpaid terms lapse after a grace period.
- **Claims.** Visitors claim an entry ("Is this your business?") and confirm by email. Claims are scored, then decided by staff or approved automatically above a score.
- **Members area.** Members sign in with a magic link, update their organisation, invite colleagues and message the team. Site helpers in `@cherwell/emdash-crm/astro` do the plumbing.
- **Member pass.** A signed, 15-minute token of who the member is in one organisation, so other plugins can trust CRM membership without reading its storage.
- **For teams and tools.** Tasks, a timeline with member-visible entries, CSV import, a JSON API, MCP tools, signed webhooks, an audit trail, and data export and erasure for one person.

Every request and background run stays inside a Cloudflare sandbox's subrequest limit.
