---
'@tactiql/runtime': patch
---

A component that hydrates and has a `QueryBoundary` or `Suspense` below it (a list with a boundary in each row) renders
once. React rendered it again right after it hydrated, which React 18 answered by throwing away the server's HTML of each
boundary below (error #421) and React 19 by rendering the component once more for each.
