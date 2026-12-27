---
'@tactiql/compiler': patch
---

The compiler looks through the members of a props type once, not at every place that hands it props, which makes saves in large apps cheaper.
