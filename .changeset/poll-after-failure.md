---
'@tactiql/runtime': patch
---

`pollInterval` goes on after a first load that failed: the `QueryBoundary` that shows the failure asks again on each tick, keeps its fallback until an answer is in, and then shows the component with it. Queries and feeds, in React and Preact.
