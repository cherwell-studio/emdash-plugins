---
"@cherwell/emdash-affiliates": patch
"@cherwell/emdash-crm": patch
"@cherwell/emdash-newsletter": patch
"@cherwell/emdash-shortlinks": patch
---

Shared kit fixes: only administrators can add, remove or retry webhooks; webhook ids stay whole and retries never stop on a bad interval; signed links work for any purpose; money shows yen and dinars correctly; plain dates show the right day in any time zone; CSV exports keep negative numbers and escape headers; settings read "1", "on" and "yes" as true and ignore blank numbers; custom date fields refuse days that don't exist.
