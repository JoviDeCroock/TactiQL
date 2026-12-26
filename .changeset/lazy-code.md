---
'@tactiql/compiler': patch
'@tactiql/runtime': patch
---

The code of a component made with `lazy()`, or with `next/dynamic` in the query's module, loads beside the query, where the component is certain to render, instead of after the answer.
