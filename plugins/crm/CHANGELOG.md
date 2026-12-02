# Changelog

## 0.1.1

### Patch Changes

- 0cbf15e: Published from GitHub Actions with npm trusted publishing, so each release carries a provenance statement linking it to its source commit.

## 0.1.0

First release.

- **Organisations and people:** roles with permissions, dated links, tags and custom fields. An organisation can run content entries.
- **Service API:** other plugins call the CRM's `service/*` routes with a shared Service key. [Memberships](../memberships) is built this way.
- **Fake CRM for tests:** `@cherwell/emdash-crm/testing` answers the service routes from memory, and a contract test keeps it in step with the real service.
- **Work and records:**
  - tasks with due dates
  - a timeline of notes, calls and messages
  - CSV import in background steps
  - JSON API and MCP tools
  - signed webhooks
  - audit trail
  - subject-access export and erasure
- **Administrators only:** data requests, imports and webhooks. Archived organisations are closed to members.
- **Settings** for time zone, rate limits and retention.
