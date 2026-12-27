---
'@tactiql/runtime': patch
---

A mutation that settles in the moment a component mounts asks what it asks later on. With Graphcache a query could be asked once more than needed, most often under React's `StrictMode`, and a feed whose type the call named in `refetch` was not asked at all.
