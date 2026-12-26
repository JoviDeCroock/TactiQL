---
'@tactiql/compiler': patch
'@tactiql/runtime': patch
---

A mutation that returns an error type (`PythonError`: no key fields, a name ending in `Error`) no longer has every query asked again that has the type in a union (`stateOrError: State | PythonError`). With urql's document cache, only the queries that show such an error, or have a field of exactly that type, are asked.
