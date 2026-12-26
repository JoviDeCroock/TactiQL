---
'@tactiql/compiler': patch
---

The compiler no longer stops with "Maximum call stack size exceeded" on a const that names itself, or with "Cannot read properties of undefined" on an array pattern that skips an item (`const [, setX] = useState(0)`). A module that exports the generated namespace or `defineQuery` again (`export { graphql }`) keeps its import, so the build no longer fails with a missing export.
