---
'@tactiql/compiler': patch
---

A field a component reads under a prop that a library adds to it is fetched: `selected` by Material UI's `Tabs`, `in` by react-transition-group, any prop by Radix UI's `Slot` and `asChild` (so shadcn/ui). It was left out of the query when the element was written without that prop, with no diagnostic.
