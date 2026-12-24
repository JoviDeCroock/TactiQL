---
'@tactiql/compiler': patch
---

A generic hook that computes with `useMemo` from what it is given (`useSorted(todos, (todo) => todo.text)`, `useFiltered`) is followed like one typed with the schema type, where it was error TACTIQL1001.
