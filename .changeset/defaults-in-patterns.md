---
'@tactiql/compiler': patch
---

A default in a pattern (`const { first = other } = props`, `const [one = other] = list`) is followed: fields read of the name are fetched for what is there and for the default, and a function that is the default runs. Only what was there was followed, and the default's fields were missing.
