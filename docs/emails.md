# Email templates

Every plugin here that sends email lets the site rewrite it. Each plugin has an **Emails** screen (`/emails` in its admin) listing what it sends; administrators can change any email's subject, plain text and HTML, change the layout around all of them, send themselves a test, and go back to the default.

Out of the box the emails look like EmDash's own sign-in and invite emails: the subject as a heading, the text as paragraphs, a blue button for the main link, a small grey footnote, in a plain 600-pixel column.

## Syntax

The same in the subject, the text and the HTML:

| Write | For |
| --- | --- |
| `{{name}}` | A value. In HTML it's escaped, so a visitor's message can't add markup. |
| `{{{name}}}` | A value as HTML, only for values the email marks as HTML (shown as `{{{name}}}` on the Emails screen). Elsewhere it's treated as `{{name}}`. |
| `{{#name}}…{{/name}}` | Text shown only when the value isn't empty. Sections can nest. |
| `{{^name}}…{{/name}}` | Text shown only when it is empty. |

Every email can also use `{{siteName}}`, `{{siteUrl}}` and `{{year}}`, and its HTML can use `{{subject}}`. The Emails screen lists each email's own values with what they hold, and refuses to save a template with an unknown value, a `{{{name}}}` on a value that isn't HTML, or an unclosed section.

## The layout

The layout is the HTML document around every email from that plugin. It must contain `{{{content}}}` where the email's body goes, and may use `{{subject}}`, `{{siteName}}`, `{{siteUrl}}` and `{{year}}`. The body is marked with `<!--email:content-->` and `<!--/email:content-->`, so a site-wide `email:beforeSend` hook can find it and re-wrap it.

EmDash gives each plugin its own storage, so each plugin keeps its own layout: paste the same one into each plugin's Emails screen to give every email the site's look.

## What's stored

Only what differs from the plugin's default is stored, in the plugin's KV (`email:tpl:<key>`, `email:layout`). An email you haven't changed keeps following the plugin's default as the plugin is updated; change the text alone and its HTML follows the new text.

## For plugin authors

Declare the emails in an `EmailCatalogue` (`src/emails.ts`), send with the kit's `sendEmail(ctx, EMAILS, key, to, vars)` (two KV reads and one send), or `prepareEmail` once and render many times for a batch. Mount the screen by passing admin interactions to `emailInteraction(ctx, t, interaction, EMAILS, routeCtx.user)` before your own handler, add `emailStrings` to your catalogue, and add `{ "path": "/emails", "label": "Emails", "icon": "envelope" }` to the admin pages.
