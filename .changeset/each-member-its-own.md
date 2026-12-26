---
'@tactiql/compiler': patch
'@tactiql/runtime': patch
---

An optimistic value whose arms are different types of a union or interface shows every arm while the mutation runs. An arm did not show where the types differ in what a field is (`owner` is a User on one and a Team on the other, or a text on one and an object on the other), or where one of them has no key fields (`c ? { __typename: 'ClosePayload', issue: { ... } } : { __typename: 'Issue', ... }`). A field that is an object with key fields on one type and a plain value on the other was refused with TACTIQL1074, and is accepted now.
