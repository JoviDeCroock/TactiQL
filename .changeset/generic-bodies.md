---
'@tactiql/compiler': patch
---

A generic function of your app that takes a list and a key (`pluck(todos, 'text')`) gets its field selected however it
takes an item out of the list: a `let`, `pop()`, `shift()`, `splice()`, `with()`, a default in a pattern, the list or the
key a `forEach` callback is given. So does one that is given a function returning data beside other values
(`make: () => T | false`). Each of these fetched too little and said nothing. Where the function uses the list in a way
the compiler does not follow (a generator, an iterator's `next()`), `tactiql check` now reports TACTIQL1007 at the call.
