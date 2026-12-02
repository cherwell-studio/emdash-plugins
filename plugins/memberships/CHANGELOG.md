# Changelog

## 0.1.1

### Patch Changes

- 0cbf15e: Published from GitHub Actions with npm trusted publishing, so each release carries a provenance statement linking it to its source commit.

## 0.1.0

First release, split out of the CRM plugin. Organisations and people stay in the CRM; Memberships reaches them through the CRM's service routes.

- **Terms:** plans, optional scopes, amounts and invoice references for organisations or people. Unpaid renewals sit beside the active term until paid.
- **Renewals:** reminders at the days you choose, to the billing role or primary contacts; lapses after a grace period. Active plans and status changes go back to the CRM, and a missed update is retried.
- **Admin:**
  - a Renewals page with an organisation picker
  - a CSV import of terms in background batches
  - a Membership emails page to rewrite the renewal reminder and its layout
  - a dashboard widget
- **API:** JSON routes, a `fleet/waiting` summary for staff consoles, and MCP tools.
- **Events:** `memberships.term.*` through the CRM's audit trail and webhooks.
