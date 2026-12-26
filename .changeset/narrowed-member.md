---
'@tactiql/compiler': patch
---

A member of a union narrowed by its `__typename` and handed to a prop or parameter typed by some of its fields (`entry.__typename === 'Backfill' && <Row backfill={entry} />` with `backfill: { id: string; logs: string }`) has those fields fetched for that member only, not for every type the union can be.
