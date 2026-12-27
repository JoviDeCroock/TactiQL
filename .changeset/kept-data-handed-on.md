---
'@tactiql/compiler': patch
---

Data that `useMemo` or `useDeferredValue` keeps, handed to another component, a helper, the readers of a context or the callers of a hook, is asked for whole: a field they read behind a prop or a context (`{open && account.imageUrl}`) no longer gets an `@include` that is false in the request the kept data came from.
