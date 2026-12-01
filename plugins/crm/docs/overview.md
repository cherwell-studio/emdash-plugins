CRM keeps the organisations an EmDash site works with, the people in them and each person's role, with a timeline, tasks, imports and data requests. It suits tourism boards, chambers of commerce, business improvement districts, clubs and associations.

- **Organisations and people.** A person can belong to several organisations, each with a role such as owner, manager, billing or contact. Links are dated, so history is kept. Both take tags and custom fields.
- **Entries.** An organisation can run content entries, such as listings. Each entry belongs to one organisation at most.
- **Roles and permissions.** Each role lists its permissions. The CRM keeps them; plugins built on it check them.
- **Service API.** Other plugins can't read the CRM's storage, so they call its `service/*` routes with a shared Service key: look people up, add organisations, change roles, write to the audit trail and send webhook events.
- **Memberships.** Terms, renewal reminders and lapses are the separate Memberships plugin (`@cherwell/emdash-memberships`), which builds on the CRM. The CRM shows each organisation's active plans.
- **For teams and tools.** Tasks, a timeline, CSV import, a JSON API, MCP tools, signed webhooks, an audit trail, and data export and erasure for one person.

Every request and background run stays inside a Cloudflare sandbox's subrequest limit.
