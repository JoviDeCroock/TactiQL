---
'@tactiql/compiler': patch
---

Two components that read one field of the same object, each with a constant of its own (`user.avatar({ size: SMALL.size })` and `user.avatar({ size: LARGE.size })`), are no longer refused with TACTIQL2005.
