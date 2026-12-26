---
'@tactiql/compiler': patch
---

A member typed `unknown` that is read or written by a key in parentheses or a cast (`loc['state' as 'state']`) is found as `loc['state']` is. The fields read there were in no query, and nothing said so; now it is TACTIQL1007.
