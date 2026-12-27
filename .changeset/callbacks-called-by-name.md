---
'@tactiql/compiler': patch
---

A call of a function `useCallback` or `useMemo` keeps is followed as a call of the function itself, where it was refused (TACTIQL1001): `const find = useCallback((id: string) => query.accounts.find((account) => account.id === id), [query])` and `find(id)?.name`, `useMemo(() => () => query.account, [query])`, an object of such functions, and a hook of yours that returns one or an object of them, also from another module. So is a call of a function that may be missing (`const read = ready ? () => query.account : undefined`, `read?.().name`). Where a function without a name cannot be followed, the message says where it is written and to keep it in a const.

Fixes a field that could be missing: what a hook of yours keeps with `useMemo`, `useCallback`, `useRef` or `useDeferredValue` (`const useFirst = (account: Account) => useMemo(() => account, [])`) may have been fetched by an earlier render, so a read of it behind a condition (`open && first.imageUrl`) is now asked for whatever the condition is, as it was where the component calls `useMemo` itself.
