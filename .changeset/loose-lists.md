---
'@tactiql/compiler': patch
---

Schema data taken out of a list typed `object[]` or `unknown[]` with `splice`, `reverse`, `flat`, `concat`, `reduce` and the other methods that give back a list's items is an error where a cast reads it (TACTIQL1001), as it was after `pop` and `slice`. The fields read there were in no query. Type the list by what it holds (`Todo[]`).
