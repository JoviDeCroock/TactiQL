---
'@tactiql/compiler': patch
---

An argument whose value is `undefined` gets the schema's default when the argument is non-null (`on: Boolean! = true`). The compiled document gave the variable a default of its own, so the server got `false`, `0`, `""`, `[]` or the first enum value. The same holds for a prop passed to a component that reads a field with it, and a component that is not given that prop is no longer an error (TACTIQL1011). Documents with such an argument change: the variable is nullable (`$on: Boolean`), so persisted operations get new ids.
