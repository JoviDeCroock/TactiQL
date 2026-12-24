---
'@tactiql/compiler': patch
'@tactiql/cli': patch
---

`tactiql check`, `codegen` and `print --fixture` say when `scalars` gives a custom scalar a type JSON does not have (`{ DateTime: 'Date' }`). The server sends a string, so `createdAt.toISOString()` passed the type check and a fixture's test, and threw in production.
