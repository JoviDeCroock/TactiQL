---
'@tactiql/compiler': patch
---

An `optimistic` value written once for an object that can be several types (`{ __typename: item.__typename, id, owner: { id, name } }`) now shows on screen whichever type it is. Where `owner` is a `User` on one type and a `Team` on the other, the nested object was looked for as one of them only, so the other type's `owner` kept its old value while the mutation ran.
