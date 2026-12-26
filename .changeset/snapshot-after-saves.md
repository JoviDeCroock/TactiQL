---
'@tactiql/compiler': patch
---

The operations snapshot is written after several saves in quick succession. When a request compiled every module that the saves left to follow up on, a dev server kept the old snapshot until the next request.
