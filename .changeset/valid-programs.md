---
'@tactiql/compiler': patch
---

These programs are no longer refused:

- A plain object that holds no query data: with a conditional spread for a component a library makes (`<Input style={{ ...(wide ? { width: 100 } : {}) }} />` of a `forwardRef`, was TACTIQL1055), as the value of a `createContext<any>` (TACTIQL1160), or assigned to an object of the browser (`Object.assign(navigator, { ... })`, TACTIQL1007).
- An argument that tests what it reads, `query.runs({ limit: range ? range.size : 5 })`, below a check of the answer (`if (schedule.__typename !== 'Schedule') return null;`, was TACTIQL1015). Where that error remains, it says whether the check has to hold or not.
