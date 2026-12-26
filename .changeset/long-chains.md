---
'@tactiql/compiler': patch
---

Reads many steps away are followed however many steps there are: a list handed through more than five functions before an item is put into it, functions that call each other with it, and a function that calls itself with more than four keys. Fields read that way could be missing without an error. A type the compiler had checked in one call no longer hides the error of a later call that is out of sight.
