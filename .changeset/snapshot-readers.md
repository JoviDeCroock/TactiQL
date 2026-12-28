---
'@tactiql/compiler': patch
---

The dev server writes `tactiql.operations.graphql` after a save much sooner in a large app: it looks for the reads of the operations the save changed only where their data is handed to, not in every module their output depends on. The file also follows a module saved on its own that starts or stops reading a field another module hands to it, which it missed until the next full check.
