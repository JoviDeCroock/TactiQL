---
'@tactiql/compiler': patch
---

An argument after a spread (`pick(...pair, todo)`) is followed to the parameter it fills. What a function gave back was taken for another argument's data, so the fields read of it were fetched for the wrong object. A function `toSpliced` puts into a list (`[readText].toSpliced(0, 0, readAuthor)`) is followed as one `concat` adds.
