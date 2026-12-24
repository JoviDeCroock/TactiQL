---
'@tactiql/compiler': patch
---

State that is an object is followed by its members: `useState({ step: 1 })` that is later set to `{ step: 2, todo }`, `useState<{ todo?: Todo }>({})`, `useState({ index: 0, todo: todos[0] })`. And a form that sets `{ ...form, text }` fetches only the fields it shows, not every field of the todo.
