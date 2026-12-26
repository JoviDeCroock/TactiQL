---
'@tactiql/compiler': patch
'@tactiql/cli': patch
'@tactiql/next': patch
'@tactiql/runtime': patch
---

- An argument that can throw is an error (TACTIQL1015) also after `new X()` whose field initializer may throw, with a getter read by key (`box['count']`), and with a zero bigint divisor in hex, octal or binary.
- A `reduce` callback in a generic function that takes its arguments as a list (`(...args) => ...`) is an error: the field it read was missing.
- A condition stays on a query (`@include`) when the module assigns an object's function again, and a nested list that is always asked is paged also when a condition asks it first (it was TACTIQL1165).
- The fix for TACTIQL1186 follows a client that a module exports under another name, and the note on private caches says nothing of a `stale` that is not written in the call.
- `api.fetch()`, `api.query()` and `api.preload()` settle when something else ends their request: they threw a TypeError, or with a `signal` never settled.
- The language server answers a malformed message with an error instead of ending. Commands that messages name (`tactiql at`, `usage`, `impact`, `lsp`) are printed as the project runs them.
- When Next.js's shared compiler does not start, the warning says why.
