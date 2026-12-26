---
'@tactiql/compiler': patch
---

A reducer written in a `const` is checked as one written with `function`: exported, or called somewhere besides `useReducer`, its actions are more than what is dispatched, and reads of them are an error (TACTIQL1001) where they were not fetched. Keep the reducer to its `useReducer` call, or keep the id in the state.
