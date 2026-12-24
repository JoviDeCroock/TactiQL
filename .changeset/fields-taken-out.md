---
'@tactiql/compiler': patch
---

A field with optional arguments that is called after it was taken out of its object (`const { comments } = todo; comments({ first: 2 })`, or a prop typed `Todo['comments']`) is an error, TACTIQL1002, which says where to call it. The call passed the type check, was in no query and failed at run time. The quick fix of TACTIQL1002 no longer writes `()` inside the braces of a destructuring.
