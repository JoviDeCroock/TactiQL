---
'@tactiql/compiler': patch
---

Saving a component many modules use is fast when the save changes only comments, layout, the text of a host element or its `className`: no other module is compiled again. In an app of 500 modules such a save took several seconds and takes under 0.1 s.
