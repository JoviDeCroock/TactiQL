# nogql: guide for coding agents

This project fetches GraphQL data with nogql. There are no `.graphql` documents to
write: a compiler reads the TypeScript and writes the queries from what the code reads.

## Mental model

1. `startQuery()` (from the generated module, usually `src/graphql.ts`) returns the
   schema's `Query` type. Every property you read on it, however far the value travels,
   becomes a field of that component's query.
2. Fields with arguments are methods: `query.todos({ limit: 10 })`, `user.avatar({ size: 24 })`.
3. A function parameter typed with a schema type (`{ todo }: { todo: Todo }`) is a
   fragment. Passing data to it (a call or JSX) adds its fields to the caller's query.
4. `startMutation()` / `startSubscription()` return executors: each
   `mutation.addTodo({ ... })` call site is its own operation; what you read from the
   awaited result is what it selects.
5. Arguments that are not literals become query variables, computed where the query starts.
6. Conditional reads (`show && todo.comments(...)`) become `@include`.
7. Never write GraphQL strings, never call `fetch` for data, never cast schema data to `any`.
8. Data is read-only server data. Keep local state next to it, not on it: `{ ...todo, editing }`.
9. In development, reading a field that is not in the response throws (the runtime guard).
10. `src/graphql.ts` is generated: never edit it; run `nogql codegen` after changing the schema.

## Rules that produce errors

- Read schema data only from `startQuery()`, an executor result, or a parameter of the
  function you are in. Anything else cannot be traced (NOGQL1001).
- Write field arguments as an object literal, at the call (NOGQL1002, NOGQL1003).
- Query arguments must be known when the query starts: props, state, constants. Not
  query data, not function calls (NOGQL1004). For mutations: known when it is sent (NOGQL1009).
- Inside a component that receives data (a fragment), values in field arguments must
  be literals or that component's own props, with literal defaults (NOGQL1005).
- Props that a child uses in field arguments must be passed with literals or props,
  after any `{...spread}`, and the same values where it is rendered twice (NOGQL1011, NOGQL1012, NOGQL2005).
- Call mutation and subscription fields directly; do not store `mutation.addTodo` (NOGQL1010).
- A component cannot render itself with schema data (NOGQL2002).
- Computed keys on schema data must be typed as field names: `key: 'text' | 'done'` (NOGQL1013).
- A query argument under a guard is computed under that guard where the query starts:
  the guard must be known then too, not query data (NOGQL1015).
- Do not hand schema data to code the compiler cannot see (a function without a body,
  a component in a variable): pass only the values it needs (NOGQL1007). A structural
  type selects what it names; it cannot name fields with arguments (NOGQL1016) or nest
  without end (NOGQL1017).
- Render props, callbacks and higher-order components: the callee must be generic in
  the data it passes on (`<T>`), or render the component where the data is (NOGQL1018).
- `useState`, `useRef`, context and stores are not traced: keep an id there and look the
  object up in the current data (`todos.find((todo) => todo.id === selectedId)`).

## Workflow

1. Edit the code.
2. Run `nogql check <changed files> --json`. Exit code 0: done. 1: fix every diagnostic
   with `"severity": "error"`, then run it again. 2: the command or config is wrong.
3. When a diagnostic has `fix`, apply its `edits` as they are. Otherwise follow `help`.
4. To see what a component fetches: `nogql print <file> --json`.
5. To see where a read goes, or why it is lost: `nogql why <file>:<line>:<column> --json`.
6. A runtime error `nogql: "x" was read from the data of ...` means a read the compiler
   did not see: find the cast or `any` around it and type the value with the generated types.

## Commands

All commands take `--json` and then print exactly one JSON object on stdout; logs go to stderr.

```
nogql check [files...]         { version, ok, diagnostics, operations: [{ name, kind, id, file }] }
nogql print [files|names...]   { version, ok, diagnostics, operations: [{ name, kind, id, file, document,
                                   variables: [{ name, type, expression }], fragments: [{ name, file }] }],
                                 fragments: [{ name, on, file, arguments, document }] }
nogql why <file>:<line>:<col>  { version, ok, diagnostics, read: { field, text, range },
                                 landings: [{ root: { kind, name, file }, on, key, path }],
                                 operations: [{ operation: { name, kind, id, file }, via, path }],
                                 untraced: { text, line, column } | undefined }
nogql explain [code]           { version, ok, codes: [{ code, title, explanation, recipes }] }
nogql codegen | persist | init
```

A diagnostic:

```json
{ "code": "NOGQL1001", "severity": "error", "title": "...", "message": "...", "help": "...",
  "file": "src/App.tsx",
  "range": { "start": { "line": 7, "column": 10, "offset": 123 }, "end": { "line": 7, "column": 14, "offset": 127 } },
  "related": [{ "file": "...", "range": { ... }, "message": "..." }],
  "fix": { "description": "...", "edits": [{ "file": "...", "range": { ... }, "text": "()" }] } }
```

Lines and columns start at 1; offsets are UTF-16 code units. `fix` is only present when it is certain.

## Fixes by code

`nogql explain <code>` prints the full explanation and every recipe.

<!-- nogql:recipes -->
