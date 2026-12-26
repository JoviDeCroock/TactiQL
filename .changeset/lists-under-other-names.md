---
'@tactiql/compiler': patch
---

Data put into a list through a cast, `!`, `?.(` or after a comment (`(rows as Todo[]).push(first)`), or through another name for it (`let out = rows`, `rows ?? []`, an object, a `Map` or a ref that holds it, a function that gives it back) is followed to what reads the list. Its fields were not fetched. A list carried through a `reduce` inside a `reduce` (`todo.comments().reduce(add, all) ?? all`) is followed too, where it was TACTIQL1001.
