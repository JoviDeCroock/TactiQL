---
'@tactiql/compiler': patch
---

Data given to code whose type says nothing of it is now an error in the places that were silent, where the fields such code read were in no query:

- A library's component typed by React's own types with `any` (`React.FC<{ row?: any }>`, `React.ComponentType<any>`, `forwardRef`, `memo`, `lazy`, a class's `Component<any>`), given data as a prop or a spread: TACTIQL1352.
- A function that returns data, given to a library at a place typed `any` (`<Chart render={() => account} />`, `load({ fn: () => account })`), also inside an object or list: TACTIQL1352.
- An object that holds the data: `const body = { account }; JSON.stringify(body)`, `JSON.stringify(wrap(account))` and a component's own props are TACTIQL1351, as `JSON.stringify({ account })` was. Given to a function or component of yours typed `unknown`, `object` or `Record<string, unknown>` (`track('opened', { account })`), what that function does with it decides: a field it names is fetched, and data it hands on whole is TACTIQL1351 or TACTIQL1352.

Hand over the fields such code needs as a plain object (`track('opened', { account: { id: account.id } })`).
