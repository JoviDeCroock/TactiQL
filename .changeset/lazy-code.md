---
'@tactiql/compiler': patch
'@tactiql/runtime': patch
---

The code of a component made with `lazy()` or `next/dynamic` loads beside the query it reads, where the component is certain to render, instead of after the answer.
