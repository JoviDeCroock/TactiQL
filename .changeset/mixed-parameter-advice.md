---
'@tactiql/compiler': patch
---

A function whose parameter mixes the types of a mutation's result, `unwrap(result: Order | ErrorResult)`, is reported (TACTIQL1008) with the fix for it: a type guard that takes `{ __typename: string }`, called where the result is read.
