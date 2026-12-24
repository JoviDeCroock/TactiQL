---
'@tactiql/compiler': patch
---

A library call that puts data under a name of other data, `R.assoc('author', viewer, todo)`, remeda's `set(todo, 'author', viewer)` and `addProp(todo, 'owner', viewer)`, is followed as `{ ...todo, author: viewer }`. It was refused with TACTIQL1352. A template beside the data, `t('{text} left', todo)`, is no longer taken for a misspelt field, and the advice for `Object.assign(draft, [first])` on a list keeps the list.
