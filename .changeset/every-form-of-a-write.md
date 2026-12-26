---
'@tactiql/compiler': patch
---

A write by a pattern (`[key, next] = [next, key]`), by a loop (`for (read of readers)`) or through a cast (`(ref.current as Read) = other`) counts as one everywhere. A parameter given back, a key, and a function in a ref that were changed that way were followed as if they never changed, and fields read through the new value were not fetched. Where the compiler cannot tell what is written, it says so: TACTIQL1007 for a function given back, TACTIQL1055 for a ref, TACTIQL1001 for a pattern in a pattern with defaults.
