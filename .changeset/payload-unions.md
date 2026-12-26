---
'@tactiql/compiler': patch
---

A mutation that returns a union or an interface of payloads selects the key fields of the objects in each member, also in one the code does not read. Code that reads only the error member (`if (result.__typename === 'Failed')`) left the changed object out, and the queries that show it were not asked again.
