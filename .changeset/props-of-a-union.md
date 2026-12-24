---
'@tactiql/compiler': patch
---

A component whose props are a union of objects (`{ todo: Todo; kind: 'a' } | { todo: Todo; kind: 'b' }`) reads its data like any other. It was TACTIQL1007 where the component is rendered.
