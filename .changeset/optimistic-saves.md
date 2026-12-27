---
'@tactiql/compiler': patch
---

A save during development takes less work in a large app that has mutations with optimistic values: what the project's queries read is kept, and only the modules the change can reach are read again for it.
