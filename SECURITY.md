# Security

Report a vulnerability privately through [GitHub security advisories](https://github.com/cherwell-studio/emdash-plugins/security/advisories/new), not in a public issue. We reply within three working days and aim to release a fix within fourteen days for anything serious. We credit reporters who want to be named.

Supported versions: the latest minor release of each plugin.

In scope: any of the plugins in `plugins/`, their site helpers (`./astro`) and the shared kit. Especially:

- data leaking between organisations or sites
- authorisation bypass
- open redirects
- webhook signature forgery
- bypassing the server key
- email or SMS abuse through public routes
