---
'@tactiql/compiler': patch
---

Two more ways a field could be missing from the query without a word are closed:

- A key cast to one of a type's names (`'imageUrl' as keyof Known`) is found where a class, a context, a store, a setter handed on, `createElement` or a render function passes it along. The query asks for the field, or the read is an error.
- A function typed `any` or by a looser type that a generic helper runs with its data (`all.map(show)`, `Array.from(all, show)`, `(show ?? other)(item)`, `Promise.resolve(item).then(show)`) is followed: what it reads is fetched, or reported.
