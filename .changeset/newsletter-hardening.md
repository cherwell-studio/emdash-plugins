---
"@cherwell/emdash-newsletter": minor
---

The Thanks page setting now works; a mistyped send time is refused instead of sending at once; paused subscribers can't be reset to unconfirmed by a stranger; retries no longer stall or reach cancelled campaigns; data requests and imports are administrators only; confirmation emails no longer echo arbitrary names; rate limits move to a swept `rate_limits` collection. New settings: `confirmDays`, `signupsPerIp`, `timeZone`, `confirmSubject`, `confirmEmail`, `unsubscribeText`, `digestSubject`.
