---
'@tactiql/compiler': patch
---

An object of plain values typed as a schema type (`const start: PageInfo = { __typename: 'PageInfo', hasNextPage: true, endCursor: null }`) is read without an error, and `reduce` may start from `new Array<Todo>()`.
