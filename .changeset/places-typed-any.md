---
'@tactiql/compiler': patch
---

Data put where the type says nothing of it is reported in the places that were silent. `tactiql check` now gives
TACTIQL1160 for data given to a `useState<any>`, or to a list, `Map` or object typed `any`, also through a cast, and for a
callback or function of yours whose parameter has `any` where the data has a type (`(row: { author: any }) => ...`,
`Record<string, any>`, a list or tuple of rest parameters). The same goes for data that `Array.isArray` narrows to `any[]`
through a const, a comparison, `switch (true)` or an assertion function. `JSON.stringify` and `Object.keys` handed on under
another name (`const { stringify } = JSON; todos.map(stringify)`) are TACTIQL1351, as they are under their own name. Type
the place with the data's type to fix any of these.
