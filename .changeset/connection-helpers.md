---
'@tactiql/compiler': patch
---

A generic helper that returns a member of what it is given (`nodesOf(user.repositories)` of `nodesOf<T>(connection: { nodes: readonly T[] })`) is followed to the data its caller passes, where it was error TACTIQL1001. A helper that also puts that data into a list it is given, a cache or JSON is now an error; what was read from there was missing without a word.
