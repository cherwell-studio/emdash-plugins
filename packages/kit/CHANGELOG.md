# Changelog

## 0.1.1

### Patch Changes

- 0cbf15e: Published from GitHub Actions with npm trusted publishing, so each release carries a provenance statement linking it to its source commit.

## 0.1.0

First release.

- **Building blocks** every Cherwell Studio plugin bundles:
  - results
  - settings in one call
  - the call budget, rate limits and bot checks
  - audit trail and signed webhooks
  - data migrations, custom fields and signed links
  - CSV, PNG and i18n
  - Block Kit helpers and admin screens
  - email templates with their Emails screen
- **`@cherwell/emdash-kit/testing`:** an in-memory `PluginContext` for unit tests. It follows the host's storage, KV, settings, email and HTTP rules and counts host calls.
