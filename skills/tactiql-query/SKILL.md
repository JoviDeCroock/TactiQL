---
name: tactiql-query
description: Add or change the data a TactiQL screen reads, compose fields across components, or move a query into a reusable hook.
---

# Write a TactiQL query

Work in the app package containing `tactiql.config.*`. Its `output` is the module that exports schema types and `startQuery`. If a schema change is missing from those types, run `npx --no -- tactiql codegen` in that package.

Call `startQuery()` at the top level of the component or hook that owns its loading state, before conditional returns. Put a conditional around the field read when only that field is optional. Read fields as properties and pass field arguments by name, e.g. `const todos = startQuery().todos({ limit })`. Render the owner under the app's urql Provider and generated QueryBoundary. Outside a component, define a query with `defineQuery` and run it with `connect(client).fetch`.

- Give a child a parameter typed with the generated schema type. Reading `todo.text` in a row typed as `Todo` adds that field to the parent's operation. A hook that returns schema data likewise collects its callers' reads into its own operation.
- Keep arguments computable where the query starts. The language's conversions of strings, numbers and booleans (`Number(limit)`, `text.trim()`, `Math.max(n, 1)`) may stay in the argument; for input derived by your own functions, compute a local value before calling `startQuery()`. For a field argument that depends on a result from the same request, pass the result's key to a child that owns a second query.
- Keep a selected object's key in state and find the item again in the current query result. Passing an item to a details panel can select the panel's fields on every row. A separate details query by key limits that work to the selected item. Render those details inside a `QueryBoundary` of their own, so the list stays on screen while they load.

Run `npx --no -- tactiql check src/Screen.tsx --json` with the edited paths. Use an operation name from the result in `npx --no -- tactiql print <operation-name>` to inspect its selections, including reads added from other modules. For an accumulating feed, read `npx --no -- tactiql agents pagination`. For Next.js server rendering, use `npx --no -- tactiql agents server-components` for the request-scoped API and hydration pattern.
