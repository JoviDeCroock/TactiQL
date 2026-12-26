---
'@tactiql/compiler': patch
'@tactiql/cli': patch
---

- The fix for TACTIQL1353 names `@tactiql/cli`, not the unrelated npm package `tactiql`, and the fix for TACTIQL1186 leaves `'use server'` above the import it adds.
- `graphql.ts` lists the schema's types in the same order on every machine: under some locales `codegen --check` failed on a file written elsewhere.
- `check --watch --json` gives the lines and columns of the file as it is now, after an edit too.
- `impact` puts a request that sends a removed input field under that field, `diff` says which condition a field had before, and `print` no longer advises narrowing a union where that would change nothing (`mutationResults: 'own'`, the default).
- `print --fixture` includes what a screen loads through a hook or component called by another name (`hooks.useMe()`, `const useData = useProfile`).
