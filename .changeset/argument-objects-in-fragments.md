---
'@tactiql/compiler': patch
---

In a component given data, a field's arguments may be a module-level const object (`user.avatar(SMALL)`) or one of two object literals a prop picks (`user.avatar(big ? { size: 96 } : { size: 32 })`), as in a component that starts its own query. A field called in a loop with each item of a list (`SIZES.map((size) => user.avatar({ size }))`) is TACTIQL1005 in a component given data and TACTIQL1004 in one with its own query, and now says to write one call per value, listing them where the list is written out.
