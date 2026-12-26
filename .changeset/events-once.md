---
'@tactiql/runtime': patch
---

On `normalizedCache()`, the end of a subscription's stream is no longer handed out as its last event again (a reducer counted that event twice), and an event with neither data nor errors is an error, as on the default cache.
