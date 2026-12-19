# tactiql agents commands: what each command prints with --json

With `--json`, a command prints one JSON object on stdout and nothing on stderr unless it failed (exit code 2). Every
object has `version`, `ok`, `diagnostics` and `durationMs`; these are the fields each command adds.

```
check [files...]           operations: [{ name, kind, id, file }], feeds (other modules' operations their reads are in),
                           topics, notes (strings, not in diagnostics: no snapshot kept, an old guide in AGENTS.md or
                           CLAUDE.md); --fix: fixed; --watch: a line per change, + changed
print [files|names...]     operations: [{ name, kind, id, file, document, variables: [{ name, type, expression, ambient? }],
                             rootFields, typenames, fragments: [{ name, file, function, readsFrom?, merged?, into? }] }],
                           fragments: [{ name, on, file, document, sent: [{ document, operations }] }];
                           --fixture <Name> [--type <T>]: fixtures, screen
why <file>:<line>[:<col>]  kind, read, landings: [{ root, on, field, key, path }], operations: [{ operation, via, path, conditions }],
                           untraced?, selectedAt, nearest?, arguments?; --brief: reads: [{ line, column, text, kind, operation, path, when? }]
diff [files] [--base <r>]  base: { ref, commit, mergeBase }, files?, operations: [{ name, kind, at, status, id?,
                           changes: [{ kind, field?, ... }] }], counts
at <file>:<line>[:<col>]   reads: [{ line, column, text, fields, landsIn?, operations?, error?,
                           schema: [{ file, line, column, description?, deprecated? }], fieldReads }], nearest?;
                           a file: lenses: [{ name, kind, line, column, title }]
impact <next schema>       changes: [{ coordinate, change, severity, reads, requests }]
transform [files...]       files: [{ file, dependencies, dependents }]
```

## What `why` says

```tsx
// src/TodoTitle.tsx
import { startQuery } from './graphql';

/** One todo's title, and whether it is done. */
export function TodoTitle({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return <h2>{todo?.text}{todo?.status === 'DONE' ? ' ✓' : ''}</h2>;
}
```

`tactiql why src/TodoTitle.tsx:6 --brief --json` gives every read on the line, each with its column:
`reads: [{ line: 6, column: 21, text: "todo?.text", kind: "read", operation: "TodoTitleQuery", path: "todo_ddac779b.text" },
{ line: 6, column: 33, text: "todo?.status", ... }]`. `why src/TodoTitle.tsx:6:33 --json` says one read in full. Its
`kind` is one of:

- `read`: a read the compiler followed; `operations` fetch it.
- `untraced`: an error; `untraced` is the hop where the data was lost.
- `structural`: the data is handed whole to a structural type; `selectedAt` lists the call sites that select it.
- `none`: nothing is read there; `nearest` is the nearest read.
- `argument`: a field argument: the variable it becomes, or the literal.

`conditions`: when the operation fetches the read, any of its lists of
`{ variable, include, expr, sources: [{ file, text, range }] }`; `[]` means always.

## A diagnostic

`{ code, severity, title, message, help, recipe?, topic?, file, range, related, fix? }`; ranges are 1-based, UTF-16
offsets. `fix.edits` apply as they are (`tactiql check --fix` applies every one); else `help` is the recipe for the
cause (`recipe.id`; `tactiql explain <code>` lists them).
