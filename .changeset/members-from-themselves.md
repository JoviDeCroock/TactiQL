---
'@tactiql/compiler': patch
---

A member of an object written from itself, or from another that is written from it (`window.track = window.track || (() => {})`), no longer ends the check with "Maximum call stack size exceeded" where it is called: each function it may hold is followed. A function written there directly (`window.track = window.track || ((todo) => ...)`) has its reads fetched too, where it was TACTIQL1001.
