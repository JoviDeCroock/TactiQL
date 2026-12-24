---
'@tactiql/compiler': patch
---

A helper may add a value to a copy of the data under any name: `const toRow = (todo: Todo) => ({ ...todo, label: todo.text })` compiles also when another schema type has a field called `label`.
