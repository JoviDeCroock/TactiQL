---
'@tactiql/compiler': patch
---

A field an object writes after a spread (`{ ...run, status: run.runStatus }`) is no longer fetched for the object that is spread: the place it is handed to reads what was written. `{ ...account, imageUrl: account.imageUrl() }` handed to a prop that reads `imageUrl` is no longer TACTIQL1016.

Two copies of one object that write a field with different data (`{ ...run, owner: run.starter }` and `{ ...run, owner: run.helper }`) are each followed.
