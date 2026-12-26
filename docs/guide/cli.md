# The CLI and coding agents

Find out what a component fetches, why a field is in a query, and what a change to the code or the
schema does. Run commands in the package that has `tactiql.config.ts`, as
`npx --no -- tactiql <command>` ([other package managers](setup.md#running-the-command)).

- [The CLI](#the-cli): every command, by task
- [In your editor](#in-your-editor)
- [Can this field go?](#can-this-field-go-tactiql-usage) and
  [What does this schema change do?](#what-does-this-schema-change-do-tactiql-impact)
- [Working with coding agents](#working-with-coding-agents)
- [JSON output](#json-output) for scripts

## The CLI

| I want to | Command |
| --- | --- |
| Set up a project | `tactiql init` |
| Find problems | `tactiql check` |
| Apply the fixes | `tactiql check --fix` |
| See what a component fetches | `tactiql print src/TodoList.tsx` |
| Know why a field is in a query | `tactiql why src/TodoItem.tsx:18` |
| Find every read of a field | `tactiql why Todo.text` |
| See what my branch costs | `tactiql diff` |
| Understand an error code | `tactiql explain TACTIQL1001` |
| Get test data for a component | `tactiql print --fixture TodoItem` |

Every command has `--help` with an example. These options work everywhere:

| Option | Effect |
| --- | --- |
| `--config <file>` | Use this config file. Its paths resolve against its own directory |
| `--cwd <dir>` | Run in this directory |
| `--json` | Print one JSON object ([JSON output](#json-output)) |

The exit code is 0 without errors, 1 with errors, and 2 for a usage or config problem.

### Set up and generate

| Command | What it does |
| --- | --- |
| `tactiql init` | Writes the config, `src/graphql.ts`, `src/graphql.testing.ts` and `src/QueryRoot.tsx`, adds the Vite plugin, writes a first component in a new setup, and adds a section [for coding agents](#working-with-coding-agents) to `AGENTS.md`. Leaves your own files and text alone |
| `init --schema <file or url>` | Reads the schema from a file, or introspects an endpoint. `--header "Name: value"` sends a header |
| `init --dry-run` | Shows the same and writes nothing |
| `init --no-agents` | The same without the section for coding agents |
| `init --skills` | Also writes [skills](#working-with-coding-agents) for them |
| `tactiql codegen` | Writes the schema module, `graphql.cache.ts` with Graphcache, and the [operations snapshot](costs.md#keep-the-snapshot-current) if you keep one |
| `codegen --snapshot` | Writes the snapshot for the first time |
| `codegen --check` | Writes nothing. Exits 1 when a generated file is out of date |
| `tactiql persist [file]` | Writes the [persisted operations](persisted.md) manifest |
| `tactiql transform [files...]` | Compiles modules [without a bundler plugin](bundlers.md#without-a-plugin-api), with `--out-dir <dir>` or `--stdout`. `--verify` adds the [check of arguments](data-flow.md#the-check-in-development-and-tests) |
| `tactiql --version` | Prints the version, also outside a project (`-v`) |

Dev servers, builds and `check` also write the schema module when the schema or the config changed.
Object and input types in it are type aliases. To add fields, make a type of your own:
`type Row = Todo & { pinned: boolean }`.

### Find and fix problems: `tactiql check`

`check` analyzes the project. `check src/TodoList.tsx` analyzes the given modules and the queries
that their reads are part of. Each problem comes with its place and a fix:

```
src/errors.ts:7:10 - error TACTIQL1001: Cannot tell where "todo" comes from. ...
  |
7 |   return todo.text;
  |          ^^^^
help: Receive the data as a parameter instead of loading it some other way:
        - function Title() {
        ...
```

Data lost once is reported once, at the first read. The other reads are listed as related.

| Option | Effect |
| --- | --- |
| `--fix` | Applies each certain fix, says what changed and checks again. A guess, such as the nearest field name (TACTIQL1019), is listed for you to decide |
| `--watch` | Checks again on every change and prints what changed. It keeps running through a broken config or schema |
| `--watch --poll [ms]` | Looks at file times instead of waiting for events, for network drives and some containers. The default is 1000 ms |

`tactiql explain <code>` prints the reason for an error and a before/after for each cause. All codes
are in [Errors and how to fix them](errors.md).

### See the queries: `tactiql print`

`print` shows every document with its variables and fragments. Give it files, or part of an
operation's name, to narrow it. A field that no code reads carries a comment that says why it is
there, such as `# key`.

| Option | Effect |
| --- | --- |
| `--fixture <Component>` | Prints a `mock()` with the data the component reads, to paste into a test. For a function that starts a query, it prints the `mockClient()` fixture ([Testing](testing.md#testing)) |
| `--type <Name>` | With `--fixture`: prints an interface or union value as this type |
| `--json --fields` | One row per field, with every reason it is there |
| `--opportunities` | Compares queries: which ask for the same root field with the same arguments, and which readers of a shared definition add a list |

For a list that only some readers use, `--opportunities` shows the file, line and column of
the list read. Follow the fragment names from the reader of the shared definition to the
component that needs the list. A separate definition can skip that list on other screens,
but opening both screens can cost another request.

Treat `--opportunities` as advice. The same `$id` can hold different values in two calls, so check
the values, the loading and error boundaries and the cache policy before you merge two requests.

### Trace a field: `tactiql why` and `tactiql at`

Give `why` a line, or a line and column. It answers which query fetches the read, through which
fragments, and under which condition:

```
$ tactiql why src/TodoItem.tsx:18:38
src/TodoItem.tsx:18:38: todo.author
  selects Todo.author in fragment TodoItem_todo (src/TodoItem.tsx) at author
  in query TodoListQuery via TodoItem_todo: data.todos_10fafee0.author
    fetched only when $detailed
      $detailed = !!(detailed), from "showAuthor" (src/TodoItem.tsx:18:8)
```

| Command | What it answers |
| --- | --- |
| `why <file>:<line>` | Every read on the line |
| `why <file>:<line>:<col>` | The read or [argument](queries.md#what-a-query-argument-may-be) at that position |
| `why <Type.field>` | Every read of the field in the project. Ask it before you rename or remove a field |
| `why ... --brief` | One row per read and operation |
| `tactiql at <file>:<line>[:<col>]` | What an editor's hover shows: the operations with their limits, and the field's definition in the schema |
| `at ... --reads` | Also lists the reads of the field |
| `at <file>` | The requests and fragments the file makes. `--resolve` adds which operations each fragment is part of |

Under each operation, a line such as `up to 50 todos · up to 5 comments each · at most 250` says how
many objects the field is fetched for ([Read the numbers](costs.md#read-the-numbers)). When a read
can't be traced, `why` shows where the data was lost.

`console.log(todo)` prints the fields the query fetched, which are the fields your code reads by
name. To see every reason for a field, ask `why`.

### Check the cost: `tactiql diff`

`diff` compares your operations with the base branch's. See
[What a change costs](costs.md#tactiql-diff) for its options and for a pull request job.

### In your editor

`tactiql lsp --stdio` is a language server that runs beside your editor's TypeScript. There is no
editor extension yet. In Neovim 0.10 or later, start it like this:

```lua
vim.lsp.start({
  name = 'tactiql',
  cmd = { 'npx', '--no', '--', 'tactiql', 'lsp', '--stdio' },
  root_dir = vim.fs.root(0, { 'tactiql.config.ts', 'tactiql.config.json' }),
})
```

You get:

- **Diagnostics while you type**, in files you have not saved, with each fix as a quick fix.
- **Hover** on a read: the operations that fetch it, under which condition, for how many objects at
  most, and the schema's deprecation reason.
- **Find references** on a read or on a field in the generated module: every read of that field, as
  `tactiql why Type.field` lists them.
- **Go to definition**: the field in your schema file.
- **Code lenses** above each request and fragment: its field count and list sizes, and for a
  mutation what each query does after it. In a git repository with an operations snapshot, the lens
  also says what your edit costs. Choose it to see all lines.
- **Inlay hints** after a list inside a list: the most objects it is fetched for, such as `×250`.

**Save to see everything.** While you type, the server checks the files you have open and the
queries they are part of. A save checks the whole project. Until then a hover can say that the
operations are not computed yet, and a lens leaves out what other modules decide.

**Neovim** shows code lenses after `vim.lsp.codelens.refresh()`, runs one with
`vim.lsp.codelens.run()`, and shows inlay hints after `vim.lsp.inlay_hint.enable()`.

**What it runs and writes.** The server loads `tactiql.config.ts` as code, so start it only for
projects you trust. It generates nothing by itself: when the schema module on disk is out of date,
it warns you with the codegen command. Files change only when you choose a quick fix.

**When a fix is refused.** A quick fix applies to the text that was checked. If you changed the file
since, ask for the fix again.

**When it misses a change.** Restart the server after you change a tsconfig that lies outside the
workspace, if your editor can't watch files there.

### Can this field go? `tactiql usage`

When the API's owner asks whether a field can be removed, `usage` lists every field your app
fetches, with how many reads and operations need it:

```
$ tactiql usage Todo
Fields fetched by this app's operations (1 type; other clients of the API are not seen):

Todo
  author    8 reads in 4 modules · 8 operations
  comments  3 reads in 3 modules · 3 operations
  id        14 reads in 5 modules · 11 operations
  status    4 reads in 3 modules · 7 operations
  text      9 reads in 6 modules · 9 operations
```

| Option | What it lists |
| --- | --- |
| `usage Todo User` | Only these types |
| `--unused` | Fields that no operation fetches, of the types the app uses |
| `--deprecated` | Deprecated fields the app fetches, with every read |

Before you answer "nothing here reads it":

- The report covers this app only. Other clients of the API, and operations of tests, are not
  counted.
- Data that goes where the compiler can't follow, such as a library typed `any`, may have any field
  read. Those places are listed under "Not known", and `--unused` exits with 1 while there are any.
  Fix them and ask again.

### What does this schema change do? `tactiql impact`

Give `impact` the schema that the API's owner proposes, as SDL files or an introspection result. It
lists what in your app depends on each change. Here the next schema renames `Comment.body` to
`text`, lets `Comment.author` be null and deprecates `openCount`:

```
$ tactiql impact next.graphql
Against schema.graphql: 1 change breaks this app, 1 changes what it gets, 1 deprecates what it reads, 1 is safe.

Breaking
  Comment.body removed (Comment.text added, String!: a rename?) · 3 reads, 3 requests
    src/TodoDetails.tsx:18:41  comment.body  -> details_todoDetailsQuery data.todo_ddac779b.comments_6b375b7f.body
    src/TodoList.tsx:59:53  comment.body  -> TodoListQuery data.todos_10fafee0.comments_f42f3e5c.body when $showComments
    src/TodoPage.tsx:21:71  comment.body  -> pageQueries_todoCommentsQuery data.todo_ddac779b.comments_eff763b6.body

Changes what it gets
  Comment.author: User! → User, may be null · 1 read; TypeScript reports the code that does not handle it once the schema module is generated
    src/TodoList.tsx:59:30  comment.author  -> TodoListQuery data.todos_10fafee0.comments_f42f3e5c.author when $showComments

Deprecated and read
  Query.openCount deprecated: Count todos(status: OPEN) instead. · 2 reads
    src/TodoList.tsx:41:72  query.openCount  -> TodoListQuery data.openCount
    src/TodoList.tsx:79:57  query.openCount  -> TodoListQuery data.openCount

Safe: 1 added.

Exit 1: --fail-on breaking.
```

| Group | Meaning |
| --- | --- |
| Breaking | A request fails, or the code reads or writes a field that is gone |
| May break | No read is known, but data of that type goes where the compiler can't follow. Those places are listed |
| Changes what it gets | A field may now be null or has another type, an argument has another default, or an enum or union changed |
| Deprecated and read | The schema's reason, with the reads |
| Safe | Nothing in the app depends on it |

A rename shows as a removal and an addition, with a guess (`a rename?`). Problems that exist against
the current schema are listed apart, after the report.

| Option | Effect |
| --- | --- |
| `--fail-on breaking` | The default: exit 1 when a change breaks the app or may break it |
| `--fail-on meaning` | Also for changes to what the app gets |
| `--fail-on deprecated` | Also for deprecations |
| `--project <config>` | Repeat it to check several apps at once, from their parent directory |
| `--manifest <file>` | Also check the [persisted operations](persisted.md) of a released build. Requests that only it sends say `deployed only` |
| `--schema <file>` | The current schema, for a manifest without any app source |

To check released builds alone, without a config or TypeScript:

```sh
npx --no -- tactiql impact next.graphql --manifest persisted-operations.json --schema current.graphql
```

Without the source, it reports only the requests that fail and the fields they fetch.

## Working with coding agents

An agent can use TactiQL the way you do: edit, run a command, fix what it says.

`tactiql init` tells the agents in your app that TactiQL is there. It adds a section of at most 15 lines to
`AGENTS.md`: when to use TactiQL and when not to, the file to copy, and the commands that check the work.
Your own text in the file stays as it is. Commit it with the rest.

Claude Code skips `AGENTS.md` where it finds a `CLAUDE.md` that does not import it. So the section also goes
into your package's `CLAUDE.md`. If the only `CLAUDE.md` is in a directory above, as in a monorepo, `init` writes
one next to your `AGENTS.md` with the line `@AGENTS.md`.

Agents that load skills can have those too. `npx --no -- tactiql init --skills` writes them to `.claude/skills`
and `.agents/skills`, one each for
[queries](../../skills/tactiql-query/SKILL.md),
[mutations](../../skills/tactiql-mutation/SKILL.md),
[pagination](../../skills/tactiql-pagination/SKILL.md),
[testing](../../skills/tactiql-test/SKILL.md),
[diagnostics](../../skills/tactiql-diagnose/SKILL.md) and, with Next.js,
[server rendering](../../skills/tactiql-server/SKILL.md).

- **In an app that already has TactiQL**, run `npx --no -- tactiql init` again to add the section.
- **After an update**, `tactiql check` notes when the section is from another version. Run `init` again: it
  updates the section and the skills you have.
- **Your own rules** go outside the section's markers. `init` leaves a section or a skill you changed as it is,
  and says so. That holds for the long guide that `init --agents` of 0.1.0 wrote, too.
- **To go without** the section, delete it, and run `init` with `--no-agents` from then on: without that option it
  adds the section again. Skills you delete stay deleted.

For an agent that sets TactiQL up in the first place, install the
[setup skill](../../skills/tactiql-setup/SKILL.md) with `npx skills add JoviDeCroock/TactiQL`.

The section points to a longer guide in the CLI, which always matches the installed version:

| Command | What it prints |
| --- | --- |
| `tactiql agents` | The guide: when to use TactiQL, the mental model, the argument rules, the [patterns](patterns.md#patterns), the workflow and every diagnostic |
| `tactiql agents <topic>` | One topic: `server-components`, `auth`, `pagination`, `mutations`, `client-state`, `testing`, `later-parts`, `again`, `costs` or `commands`. A task's name works too, such as `sign-in` |
| `tactiql agents --topics` | The list of topics |
| `tactiql agents --all` | The guide and every topic |

The loop for an agent:

1. Edit the code.
2. Run `tactiql check <changed files> --json`. Apply `fix.edits` or follow `help` until the exit
   code is 0. `topics` names the guide's topics for what those files use.
3. Verify with `tactiql print` and `tactiql why`.
4. Run `tactiql codegen` and `tactiql diff <changed files>`, and put the cost lines in the summary
   of the work.

## JSON output

With `--json`, a command prints exactly one object on stdout. `check --watch --json` prints one per
line, for each check.

```json
{ "version": 1, "ok": false, "topics": [],
  "diagnostics": [{ "code": "TACTIQL1002", "severity": "error", "title": "Field with arguments read without calling it",
    "message": "...", "help": "...",
    "recipe": { "id": "call-with-none", "title": "Call it with no arguments", "before": "todo.note", "after": "todo.note()" },
    "file": "src/TodoNote.tsx",
    "range": { "start": { "line": 4, "column": 14, "offset": 106 }, "end": { "line": 4, "column": 23, "offset": 115 } },
    "related": [],
    "fix": { "description": "Call note() without arguments",
             "edits": [{ "file": "src/TodoNote.tsx", "range": { ... }, "text": "()" }] } }],
  "operations": [{ "name": "TodoPageQuery", "kind": "query", "id": "6496...", "file": "src/TodoPage.tsx" }],
  "durationMs": 412 }
```

`...` stands for what is left out here.

| Field | Meaning |
| --- | --- |
| `ok` | `false` when there are errors |
| `error` | The message of a usage or config problem. Its one diagnostic has the `code` `usage`, `config`, `checker` or `internal` |
| `diagnostics[].fix` | Present when there is an edit to apply |
| `diagnostics[].related` | A second place involved, such as the other of two conflicting reads |
| `diagnostics[].severity` | `error`, `warning` or `note`. A note never changes the exit code |
| `notes` | Notes about the project as a whole, such as a missing snapshot |
| `feeds` | In `check <files>`: operations of other modules that the files' reads are part of |

Lines and columns start at 1. An `offset` counts UTF-16 code units from the start of the text, after
a byte order mark. Remove the mark before you apply edits, then put it back.

An `internal` error is a bug in TactiQL. Report it with its message. `TACTIQL_DEBUG=1` prints where
it was thrown.

### `print --json`

| Field | Meaning |
| --- | --- |
| `document`, `id` | What is sent |
| `variables` | `{ name, type, expression }`: the GraphQL type, and the source expression it is computed from |
| `rootFields` | `{ responseKey, field }`: where each root field's data is in the response |
| `typenames` | The object types the response can contain |
| `fragments` | `{ name, file, function, readsFrom?, definition?, merged?, into? }`: which functions contribute fields |
| `fields` | With `--fields`: `{ path, on, field, when?, because }` per field |
| `sent: false` | A feed that is only sent as part of another operation. It has no `document` or `id`: skip it |
| `scope` | `callers`, or `project` when the answer needed the whole project |

The `because` of a field lists every reason it is there:

| Reason | The field is there because |
| --- | --- |
| `read`, `structural` | Code reads it, or a type names it |
| `call` | It is the root field of a mutation or subscription |
| `key`, `typename` | It identifies the object |
| `cache`, `otherQueries` | The cache or another query needs it from a mutation's result |
| `feed`, `entity` | A feed's first page, or how later pages find their object |
| `optimistic` | An optimistic value writes it |
| `siteKey` | Two places read it with other arguments, so this one has a response key of its own |

`ignoredGuard` marks a read behind a condition
[the query can't keep](data-flow.md#when-a-condition-saves-a-fetch). With `--fields`, the
exit code is about the operations you asked for. `errors` counts the errors in other modules.

### `why --json`

The `kind` of an answer:

| Kind | Meaning |
| --- | --- |
| `read` | Fetched. `landings` says in which fragment or operation |
| `untraced` | An error. `untraced.lost` is the expression where the data was lost |
| `structural` | A read on a type such as `{ name: string }`. `selectedAt` lists the calls that pass schema data in |
| `argument` | An argument, with its `variable` and expression, or the `literal` it was folded into |
| `none` | Nothing there. `nearest` is the closest read on the line |

`--brief` rows have `line`, `column`, `text`, `kind`, `operation` and `path`, with `when` for a
condition and `lost` for an untraced read. Start with these. For `why Type.field`, each read has its
`file`, position, `on`, `field`, `arguments`, `deprecated` and `operations`.

### Other commands

- `transform`: `files: [{ file, compiled, dependencies, dependents, output?, map? }]`.
- `print --opportunities`: `opportunities` with `sharedRoots` and `readerLists`. It is left out when
  an operation did not compile. Each entry in `readerLists` includes `sites` with the `file`,
  `line`, `column`, `kind`, optional `function` and fragment chain (`via`) of each read of the list itself.
- `usage`: `fetched`, `unused`, `deprecated`, `notKnown` and `incomplete`.
- `impact`: `against`, `counts`, `changes`, `safe`, `current` and `incomplete`.
- `diff`: [its own shape](costs.md#the-json-of-tactiql-diff).

### When the type checker hangs

After 30 seconds on one question, a line on stderr names the module it is about. A checker that
makes no progress is ended after 60 seconds, and one that keeps working after 600 seconds of CPU
time. The command then stops with an error.

`TACTIQL_CHECKER_TIMEOUT=<seconds>` changes the 600. The 60 becomes a fifth of your value, at least
30 seconds. `0` never ends the checker. On Windows there is one limit, 600 seconds.

---

Next: [Errors and how to fix them](errors.md) · [All guides](README.md)
