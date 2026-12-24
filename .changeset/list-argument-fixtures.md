---
'@tactiql/compiler': patch
---

`tactiql print --fixture` tests a list argument for a value it holds in the line that shows how to answer per value (`states?.includes('OPEN')`), where it compared the list with a string, a test that was always false.
