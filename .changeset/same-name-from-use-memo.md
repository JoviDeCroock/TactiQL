---
'@tactiql/compiler': patch
---

Two components of a module may each hold a function of the same name made in `useMemo`, `const pick = useMemo(() => (todo: Todo) => todo.done, [])`. The second was refused with TACTIQL2001.
