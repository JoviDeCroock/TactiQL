# The CLI and coding agents

Every `tactiql` command, and the loop an agent runs with them.

## The CLI

```
tactiql --version                 installed CLI version, even outside a project (-v for short)
tactiql init [--agents]            config, codegen, the Vite plugin, the first component; --schema <url>: introspect
                                 (--header "Name: value"); --dry-run; --agents writes the agent guide into AGENTS.md
tactiql codegen [--check]          generate the schema module (and graphql.cache.ts with graphcache: true), and the
                                 operations snapshot when the project keeps one (--snapshot: the first time);
                                 --check: exit 1 when a generated file is out of date, writing nothing
tactiql diff [files...]            what a change costs: the operations against the base's snapshot, most expensive
                                 first; files given: only what an edit of them costs (the operations they start or
                                 are part of); --base <ref>, --markdown, --json, --fail-on <kinds>
tactiql check [files...]           analyze the project, or the given modules, what their queries spread, and the
                                 operations elsewhere their reads are part of (a hook's query); --fix: apply
                                 every diagnostic's fix, say what changed, and exit as the check after it; a
                                 suggested fix (a nearest field name, TACTIQL1019) is listed, not applied
tactiql check --watch              check the project again on every change: prints the diagnostics that changed and a
                                 summary line; --json: one line per check (the envelope plus changed, configError?);
                                 --poll [ms]: no file system events, look every ms (1000) instead
tactiql print [files|names...]     the documents: variables, their source expressions, included fragments, and
                                 each fragment as its operations send it; --json --fields: why each field is there;
                                 --opportunities compares roots and shows which readers add lists
                                 --fixture <Component>: a mock() to paste
                                 (--type <Name>: an interface or union value printed as that object type)
tactiql why <file>:<line>[:<col>]  where the reads on a line or at a position end up, or where the data was lost;
                                 with the conditions each operation fetches it under; --brief: one row per read and
                                 operation (line, column, text, kind, operation, path, when)
tactiql why <Type.field>           every read of a field in the project, and the operations that fetch it for each
tactiql at <file>:<line>[:<col>]   what the editor shows there: the operations that fetch the read, with their
                                 limits, the schema's definition, the reads of the field (--reads); file(line,col)
                                 too; a file alone: the requests and fragments it makes (--resolve: what follows)
tactiql usage [Type...]            what the app fetches of the schema, field by field; --unused, --deprecated
tactiql impact <next schema>       what a proposed schema change does to the app, read by read; --fail-on,
                                 --project (several apps), --manifest with --schema (released builds, no source)
tactiql persist [file]             write the persisted operations manifest
tactiql transform [files...]       compile modules without a bundler plugin: --out-dir <dir>, or --stdout for one
tactiql explain [code]             explain a diagnostic and how to fix it
tactiql lsp --stdio                the language server for an editor: diagnostics of unsaved edits as you type,
                                 each diagnostic's fix as a quick fix; writes nothing into the project
tactiql agents [topic]             print the guide for coding agents, or one topic (--topics, --all)
```

`check --watch` follows the project's files, including additions and deletions, the
tsconfig and what it extends, the schema, the config and what it imports. If the
config file exists but can’t load at startup, or the schema is missing or invalid,
the watcher keeps running. In `--json` that check reports `ok: false`, an `error`
message and an empty `operations` list. The next check after a fix includes any
edits made while the file was broken.

If a later config edit fails, the watcher keeps checking with the last config that
loaded. Each result includes `ok: false` and `configError` until the new config loads.
If the edit points to a new schema file, creating that file retries the config.
Ctrl-C ends it, with exit code 1 when the last check had errors, else 0. It follows the file
system's events, and once a second it also looks at the time of every file it knows: an event
that comes late or never (a busy machine) delays a check by a second at most. On a volume that
sends no events (a network share, some containers), `--poll` stops listening for them and only
looks, every second or every `--poll <ms>`.

A compiler start (`check`, a dev server, a build) generates the schema module only when the
schema, the config or TactiQL changed, or the file is not as it was written: a record in
`node_modules/.cache/tactiql` says so. `tactiql codegen --check` always generates and compares.

The schema module's object and input types are type aliases (`type Todo = { ... }`), not interfaces, so the data
passes to a parameter typed `Record<string, unknown>` or `{ [key: string]: unknown }`; TactiQL still says when such a
function can read fields it cannot see (TACTIQL1352). Coming from a version that wrote interfaces: the first compiler
start or `tactiql codegen` writes the module again (until then `codegen --check` says it is out of date; commit what it
writes). Remove the `@ts-expect-error` comments written for "Index signature for type 'string' is missing": TypeScript
reports each as unused. A `declare module` that adds members to a generated interface no longer merges: put the extra
fields in a type of your own (`type Row = Todo & { pinned: boolean }`).

Run `tactiql print --opportunities` to compare all queries, or give it two or
more operation names to compare just those. It adds advice to the printout.
With `--json`, look under `opportunities` for two lists, empty when there is nothing to
compare; it is left out when the selected operations did not compile (`ok: false`).

- `sharedRoots` groups operations that ask for the same direct root field with
  the same printed arguments and variable declarations. The same `$id` can
  hold different values in two calls. Check the values, loading and error
  boundaries, cache policy and when each request runs before sharing a definition.
- `readerLists` shows which readers of a shared definition add a list. In
  [the todos app](../../examples/todos/src/TodoPage.tsx), the page reads the
  title from `todoDetails`. It also fetches `comments(first: 5)` because
  [the panel](../../examples/todos/src/TodoDetails.tsx) reads them. Use
  `readBy` and `otherReaders` to look up the fragments in the same printout.
  Consider a separate definition if fetching the list costs more than reusing
  a cached result saves.

The report skips test operations, feeds, deferred queries, operations with
directives and guarded roots or lists. It changes no requests or persisted ids.

Every command has `--help` with an example. Run it in the package that has the config
and depends on `@tactiql/cli`; elsewhere it says where it looked, names the directories below
that have a config, and fails. `--config <file>`
names the config (paths in it resolve against its directory), `--cwd <dir>` the directory
to run in. Diagnostics print with a code frame and the fix:

```
src/errors.ts:7:10 - error TACTIQL1001: Cannot tell where "todo" comes from. ...
  |
7 |   return todo.text;
  |          ^^^^
help: Receive the data as a parameter instead of loading it some other way:
        - function Title() {
        ...
```

Data lost once is reported once: when several reads follow from the same lost value (a
context, one library call), TACTIQL1001 is at the first, and the others are listed as
related locations, which the same fix resolves.

With `--json`, a command prints exactly one JSON object on stdout, with `durationMs`,
and nothing on stderr unless it failed to run or the checker is slow (below). The exit code is 0 without errors, 1
with errors, 2 for a usage or config problem, and 2 for an error in tactiql itself. A usage
or config problem is in the same envelope: `ok: false`, `operations: []`, `durationMs`,
`error` (the message) and one diagnostic whose `code` is `usage`, `config`, `checker` or `internal`,
with `file` (the config file of a config problem, else `null`), `range: null` and
`related: []`. An `internal` one is a bug in tactiql: its message says what the command was
doing, the operation and the module, and `file` is that module. Report it with the
message; `TACTIQL_DEBUG=1` adds where it was thrown on stderr.

The compiler asks the TypeScript checker about your code while it compiles. When one
question takes 30 seconds, one line on stderr says the module and the place it was about
and whether the checker is working on it. A checker that gives no answer for 60 seconds while
it uses no CPU and is never ready to run has hung: tactiql ends it, and the command stops with
an error that says so (`checker` with `--json`). A checker that is ready to run but gets no
core on a busy machine has not hung, and is not ended for it. One that keeps working on one
question is ended once it has used 600 seconds of CPU on it, a loop: the slowest question of
a real project takes under a second. `TACTIQL_CHECKER_TIMEOUT=<seconds>` sets that limit, and
the wait for a hang is a fifth of it, at least 30 seconds; `0` never ends the checker. Time the
machine sleeps does not count. Where the checker's CPU time and state cannot be read
(Windows), neither rule applies: a question is ended after 600 seconds.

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

This is `todo.note` read of a `note(format: String): String`: it can be null, so it has
to be called. `...` stands for what is left out here.

`related` points at a second place involved (the first of two conflicting spreads, the
component that needs an argument); `fix` is present only when the fix is certain. Lines and
columns count from 1; an `offset` counts UTF-16 code units from the start of the file's text after
its byte order mark, if it has one, as TypeScript counts them, so apply edits to the text without
the mark and put it back, as `check --fix` does.
`print --json` adds `document`, `variables: [{ name, type, expression }]` (the GraphQL
type, and the source expression the value is computed from), `rootFields: [{ responseKey,
field }]` (where each root field's data is in the response: aliased when it has
arguments), `typenames` (the object types the response can contain) and
`fragments: [{ name, file, function, readsFrom?, definition?, merged?, into? }]` to each
operation: who contributes to it, down to the function (`readsFrom` names the hook, or with
`definition` the definition, whose query a caller's reads are merged into, `into` the
operation or fragment a merged fragment's fields landed in). Its `fragments` list each
fragment of the modules asked for as written (`document`)
and as the operations that include it send it (`sent`).
A feed read again by its parent's path is never sent itself: its entry in `operations`
has `sent: false`, `variables`, `firstPageWith`, `refetch` and `routes` (the pages
operations that send its pages), and no `id`, `document`, `rootFields` or `typenames`.
Skip it when you send or persist documents.
`print --json --fields` adds `fields` to each operation: a row per field its document
selects, `{ path, on, field, when?, because }`. `path` is by response keys and `when` is
as in `why --brief` rows, so the two join on `operation`, `path` and `when`. `because`
lists every reason the field is there, none left out: `read` and `structural` (where:
`file`, `line`, `column`, `text`, `function`, `via` the fragments), `call` (a mutation's or
subscription's root field), `key` (a key field, on every object), `typename`, `cache` (a
keyed object of a mutation's payload), `otherQueries` (what other queries select of its
type), `feed` (the first page of a nested feed, sent with its parent), `entity` (how a
feed's later pages find its entity), `optimistic` (an optimistic value writes it; with `list`,
a subscription's `insert` puts each event's object into that list, whose rows read it) and
`siteKey` (`site`: the response key is that JSX site's own, because another site reads the
field on that object with other arguments).
A read under a guard the query cannot compute where it starts has `ignoredGuard: { text,
file, line, column, why }` (`local state`, `query data`, `a call`, ...), unless another read
needs the field whatever its guard says. In text, `print` comments each field no read
selected with those reasons (`# key`, `# for the cache`), says
`# N fields are fetched whatever their guard says`, and names the command. With `--fields`
the exit code is about the operations asked for: 0 when they compiled, whatever errors
other modules have (`errors` counts them), 1 when a module given or one they are built from
(theirs, their fragments') has an error. Nothing to print (an app or a module without
operations) is 0 and `ok: true` with empty lists, with or without `--fields` and
`--opportunities`. A name no operation's contains is a usage problem (exit 2), as
a path that is not there, with or without `--fields`. A guard is reported wherever the read is
followed: in a handler or a `computed` (`in onClick`), around one (`the read is in
onClick`), in a helper; never one the document carries as `@include`, and never a feed's
own `next` function (`hasNextPage ? endCursor : null`). `check <files> --json` adds
`feeds`: operations of other modules that the reads of those files are part of.
`check --json` has `notes` when there is one: strings for what is no diagnostic at a place in
a file, the project's own (no operations snapshot kept: `tactiql codegen --snapshot` writes it;
`AGENTS.md` or `CLAUDE.md` holds another version's guide). A note at a place (TACTIQL1342, TACTIQL1349) is in
`diagnostics`, with `"severity": "note"`; neither changes the exit code.
`transform --json` adds `files: [{ file, compiled, dependencies, dependents, output?, map? }]`:
`dependencies` are the files a module's output is computed from (what it and the modules
whose reads or fragments its documents hold import, files declaring globals, the schema,
the generated module, the tsconfig, and the `package.json` nearest the project's files, which
says which of them TactiQL's own packages publish), `dependents` the modules whose output its reads, or the
reads of a module importing it, are part of, also those that do not list it yet (a
definition it starts running).

`print`, `why` and `print --fixture` answer from the modules their question can reach,
not the whole project: `print <Name>` analyses the modules whose text can make an
operation name containing it (and reports their diagnostics, as `print <file>` does), and
the operations that include a module's fragments are found by walking up from it (its
importers, the modules its reads are merged into, those its functions are handed to). The
answer is the one the whole project gives. With `--json` they add `scope`: `callers`, or
`project` when the question needed the whole project analysed (a module declaring
globals on the way, a type declared outside the project's modules, a name no module's
text makes, which `print` also says on stderr). A mutation's document under
`mutationResults: 'shared'` selects what every query of the project selects of its
types, so printing one analyses the whole project.

`why --json` returns a `kind`, the `read`, its `landings` (fragment or
operation, type, field, response key and path) and every operation that includes it
with the fragments `via` which it does:

- `read`: selected. At a call site that passes data to a structural type, the fields
  that type names are landings too, marked `structural`.
- `untraced`: an error; `untraced` is the hop the compiler could not follow, and
  `untraced.lost` the expression where the data was lost (a library call, an array
  method it does not follow, a function), as TACTIQL1001 names it.
- `structural`: a read on a plain object type (`author.name` with
  `author: { name: string }`); `selectedAt` lists the call sites that pass schema data
  in, and the field each one selects.
- `none`: nothing at the position; `nearest` is the closest read on the line.
- `argument`: an argument expression; `arguments` holds the operation (or fragment), the
  `variable` it becomes with the expression computed where the query starts, or the
  `literal` it was folded into. A read's result lists the arguments at the position too
  (on a whole line: all of its call's), and `--brief` gives each a row of kind `argument`.

Without a column, `why` explains every read on the line, each with the column of its
name; a line without reads lists its `calls` (array methods, functions) and what each
does with schema data. A position anywhere in a read (or in its arguments: inside
`avatar({ size: 24 })` means `avatar`) explains that read. `--brief` gives one row per
read and operation that includes it: `{ line, column, text, kind, operation, path }`,
with `lost` for an untraced read and `when` for a conditional one; agents should start there.
A read behind a guard is fetched only when its `@include` variables hold: each operation
lists them (`conditions` in `--json`: one list per place the field is selected, any of which
fetches it), what each is computed as where the query starts, and where the guard is written,
in the component that starts the query or in the fragment that tests it:

```
$ tactiql why src/TodoItem.tsx:18:38
src/TodoItem.tsx:18:38: todo.author
  selects Todo.author in fragment TodoItem_todo (src/TodoItem.tsx) at author
  in query TodoListQuery via TodoItem_todo: data.todos_10fafee0.author
    fetched only when $detailed
      $detailed = !!(detailed), from "showAuthor" (src/TodoItem.tsx:18:8)
```

Under each operation, a line says how many objects it fetches the read for, in the words of the operations
snapshot: `up to 50 todos · up to 5 comments each · at most 250` for lists inside lists, `up to $limit todos` where a
variable sets the limit, `unbounded todos` where no argument does.

```
$ tactiql why src/TodoItem.tsx:6
src/TodoItem.tsx:6:25: user.avatar
  selects User.avatar in fragment TodoItem_Avatar_user (src/TodoItem.tsx) at avatar_70424ad1
  in subscription LatestTodo_todoAddedSubscription via TodoItem_todo → TodoItem_Avatar_user: data.todoAdded.author.avatar_70424ad1
    sent with size: 24
  in query TodoListQuery via TodoItem_todo → TodoItem_Avatar_user: data.todos_10fafee0.author.avatar_70424ad1
    up to $limit todos
    sent with size: 24
  in query feeds_allTodosPagesQuery via AllTodos_allTodos → TodoItem_todo → TodoItem_Avatar_user: data.todoPages_adc87858.edges.node.author.avatar_70424ad1
    up to 2 todoPages.edges
    sent with size: 24

src/TodoItem.tsx:6:57: user.name
  selects User.name in fragment TodoItem_Avatar_user (src/TodoItem.tsx) at name
  in subscription LatestTodo_todoAddedSubscription via TodoItem_todo → TodoItem_Avatar_user: data.todoAdded.author.name
  in query TodoListQuery via TodoItem_todo → TodoItem_Avatar_user: data.todos_10fafee0.author.name
    up to $limit todos
  in query feeds_allTodosPagesQuery via AllTodos_allTodos → TodoItem_todo → TodoItem_Avatar_user: data.todoPages_adc87858.edges.node.author.name
    up to 2 todoPages.edges
```

`tactiql why Todo.text` lists every read of a field in the project, one line each: where it is, its text, and the
operations that fetch the field because of it (`-> TodoListQuery data.todos_10fafee0.text`), with `when` for a
conditional one; a field the schema deprecates is said first, with the schema's reason. Ask it before renaming, removing
or deprecating a field. A read on an interface the type implements
counts, and so does, asked about an interface, a read on any type implementing it (the line says `on`). `--json` gives
each read's `file`, `line`, `column`, `text`, `kind`, `on`, `field`, `arguments`, `deprecated` and `operations` (`name`,
`path`, `via`, `when`, `sent`, `bound`, `limits`); a read the compiler lost (`untraced`) has none. When nothing reads the field the list is
empty and the exit code 0; a type or field the schema does not have exits 2 and names the nearest one.

`console.log(todo)` prints what the query fetched: the fields the code reads by name, not every field of the type. To see
where a read lands, ask `tactiql why`; handing the data whole to `JSON.stringify()` or `Object.keys()` is an error (TACTIQL1351).

### In your editor

`tactiql lsp --stdio` is a language server. An editor that runs it for TypeScript and TSX files,
beside its own TypeScript server, shows TactiQL's diagnostics while you type, in files you have not
saved, and offers each diagnostic's fix (what `check --fix` applies) as a quick fix. It checks in
three steps: after each change, what the module you edit reads (a field with arguments read without
calling it, data cast to `any`); when you stop typing, what the queries of every open file fetch,
with the queries of other modules their reads are part of, so that an edit in one file shows and
clears problems in another, open or not; on save, the whole project, as `tactiql check` reports it
(an operations snapshot that is not what codegen would write is a problem of its file, whose quick
fix, also from the problems list, writes it again; opening the snapshot alone, with none of the
project's modules open, checks the whole project for it, and on each save of it, which takes as long
as `tactiql check`). The whole project is also checked again after a
change on disk that can move problems into files you have not opened: a module of the project
created, changed or deleted, the snapshot written, or the config, the schema or a tsconfig changed.
A step shows only what it can know: a problem only a later step sees stays until that step runs,
so a snapshot that your edits make out of date shows when you save them. A step that a change makes
out of date stops before the next module it would check, shows nothing, and runs again on the new
text, so what you type is checked next: within about 0.1 seconds during a save's whole check of a
test app of 340 modules, and within 1 to 1.5 seconds while that app's queries are checked again
after an edit, the time one module takes. A file that does not parse
keeps the diagnostics it had until it parses again, where `tactiql check` reports the parse error
(TACTIQL2008) that your editor's TypeScript already shows. A diagnostic kept that way follows the
text it points at, and goes away as soon as you edit a line it covers (one only a save finds: the
text it covers); the step that found it shows it again if it is still true.

A quick fix for a file you have open is an edit of the version that was checked, which the editor
refuses once you have changed the text. A fix that writes a file you have not opened (the snapshot,
another module), or any fix in an editor that cannot apply an edit to a given version, runs on the
server when you choose it: the server makes the edit only if the files are still the text it
checked, and otherwise says so and leaves them alone; ask for the fix again once the file is
checked. An editor that can do neither is offered no quick fix for such a diagnostic. A file open
under two paths, through a symbolic link, is checked as the text of the path you opened or changed
last; the other path shows the same diagnostics while its text is the same, and none while it
differs, rather than ones found in other text.

Hovering a read shows what it fetches: the field, the fragment or operation it lands in, the
operations that fetch it with the condition each fetches it under and how many objects at most (`up
to 50 todos · up to 5 comments each · at most 250`), and the schema's reason when the field is
deprecated. It lists up to six operations; past six it says how many more and gives the `tactiql
why` command, with the file and the read's line and column, that lists every one. Elsewhere the
editor's own hover shows. A hover answers for the text you see: asked while a change is not checked
yet, it waits for the server to have that text, and a hover of a version you have since changed
shows nothing. It lists the operations once the project's whole check holds them, after a save (or a
find references, which runs it); until then it shows the field, where it lands and any deprecation,
and says that the operations are not computed yet and that saving the file computes them. On a read
of a value typed with part of a schema type (`Pick<User, 'name'>`, an interface that extends
`User`), it says until then which types have that field and that whether the value is schema data
is not computed yet; after the save it shows the read's hover when the value is schema data, and
nothing when it is not. On a property of any other object (`SIZES.avatar`, a parameter typed
`{ name: string }`), the editor's own hover shows. A hover costs about as much as checking the
module you edit, whatever the size of the app: on a test app of 340 modules, 30 to 90 milliseconds
before the whole check and under 5 after it.

Find references on a read, or on a field's member in the generated module (`readonly title:
string`), lists every read of that field in the project, the list `tactiql why Todo.title` gives,
with the member itself when the editor asks for the declaration too. Reads through an interface
count: a type's field also lists the reads of it on an interface the type implements, and an
interface's field lists its reads on every type that implements it. Each place is where your
buffer has it: the list is made once the server has the text of every document you changed and
has checked the whole project for those texts, and a document you change before the answer comes
makes the server ask once more, in the new text. When you have typed since the last whole check,
find references costs that check first, the one a save runs, whose diagnostics it shows too: on
the same test app, about 17 seconds, and about 2 seconds once the check is held.

The server answers one question at a time (a hover, find references, go to definition, the code
lenses or inlay hints of a file), between its checks: one asked while a check runs waits for it (on
the same test app, about 5 seconds during the first whole check after the server starts, about a
second at most during a later one). What you type is checked before a question that waits, a
question about a version you have since changed is answered with nothing without being asked, a
newer question of the same kind about the same file replaces one that waits, and one the editor
cancels before it is asked is never asked. A question the server has started runs to its end, and
the checks of what you type meanwhile wait for it.

Go to definition on a read, or on a field's member in the generated module, opens the schema file
at the field (the file of the `extend type` that adds it, for one added that way); your editor's
TypeScript still offers the member itself. A schema read from an introspection result has no line
of the field: there the server adds nothing, and the definition is the member.

Above each request a module starts and each fragment its reads make, a code lens says what it is:
the operation, how many fields it selects and how many objects each list fetches at most (`ListQuery
· query · 11 fields · unbounded search; up to 50 todos · up to 5 comments each · at most 250`), or
the fragment and the operations it is part of, and for a mutation what each query does after it.
After a read of a list inside a list, an inlay hint gives the most objects it is fetched for
(`×250`), the worst of the operations it is in; its tooltip has each operation's. What other modules
decide (the operations a fragment is part of, what a mutation asks again, the hint of a list read in
a fragment) needs the whole project checked, which a save does: until then a lens says what its own
module says and such a read has no hint, and after the save the server asks the editor for the
lenses and hints again (VS Code asks at once; an editor that does not take that request shows them
at its next one). Showing lenses or hints never starts a check. Neovim shows code lenses after
`vim.lsp.codelens.refresh()` and inlay hints after `vim.lsp.inlay_hint.enable()`.

In a git repository with an operations snapshot, the lenses of a module you edit also say what the
edit costs, against the snapshot at the base branch as `tactiql diff` compares (read again when you
check out another commit): after an operation's lens, its first two changes and how many more.
Choosing one shows all of that operation's lines, as a message from the server (VS Code shows a
notification; Neovim, where `vim.lsp.codelens.run()` chooses one, its message area). Until the
project is checked whole, on save, what other modules decide (what a mutation asks again, what it
selects for other queries) is not counted, and a lens on the line says so; after the save they count
it, with the lenses asked again as above. Costs show only on a line that has a lens already, so the
text does not move while you type: an operation that includes a fragment of the module shows on that
fragment's lens once the project is checked whole, and one with no lens to sit on shows nowhere
(`tactiql diff` lists it).

Each project, the nearest `tactiql.config.*` above an open file, gets a checker of its own, started
when its first file opens and stopped 30 seconds after its last one closes. The server loads the
config as the CLI and the plugins do, running a `tactiql.config.ts` as code: start it for projects
you would run. The server writes nothing into the project: when the schema module on disk is
missing or out of date, it checks against the one `tactiql codegen` would write, from memory, and
warns as it starts, since your editor's TypeScript reads the file on disk: the warning names the
file and the codegen command to run. A change of the config, the schema or a tsconfig starts the
project's checker again. For a tsconfig extended from outside the workspace, the server asks the
editor to watch that file; an editor that cannot watch files outside its workspace does not tell
it, so restart the server after changing one.

There is no editor extension yet. To start it by hand, give your editor's language client the
command, run in the package that depends on `@tactiql/cli`. In Neovim (0.10 or later):

```lua
vim.lsp.start({
  name = 'tactiql',
  cmd = { 'npx', '--no', '--', 'tactiql', 'lsp', '--stdio' },
  root_dir = vim.fs.root(0, { 'tactiql.config.ts', 'tactiql.config.json' }),
})
```

### Can this field go? `tactiql usage`

When the API's owner asks whether a field can be removed or changed, `tactiql usage` answers for your app: every field
its operations fetch, by type, with the reads in the code that make it fetched and the operations that fetch it. A key
field is fetched without a read (`key, no read`). As in the todos example's README:

```
$ tactiql usage Todo
Fields fetched by this app's operations (1 type; other clients of the API are not seen):

Todo
  author    8 reads in 4 modules · 9 operations
  comments  3 reads in 3 modules · 3 operations
  id        14 reads in 5 modules · 12 operations
  status    4 reads in 3 modules · 8 operations
  text      9 reads in 6 modules · 10 operations
```

`--unused` lists the fields of the types the app fetches that no operation fetches, and `--deprecated` the deprecated
fields it fetches with every read of each (where the TACTIQL1372 warning is). Name types to narrow it, `tactiql usage
Todo User`. Before you answer "nothing here reads it", mind what the report cannot see:

- Only this app: other clients of the API are not seen, which is why the first line says "fetched by this app's
  operations". Operations of tests are not counted.
- Where schema data goes that the compiler cannot follow, any field of its type may be read: data handed to a library
  typed `any` (TACTIQL1352) or to `JSON.stringify` whole (TACTIQL1351), and a read the compiler lost (TACTIQL1001 and
  the like). Those places are listed under "Not known", a field one of them could read says `may be read at`, and
  `--unused` exits 1 while there are any. Fix them (`tactiql check` shows each) and ask again.

`--json` gives `fetched` (`type`, `field`, `reads`, `modules`, `operations`, `key`, `deprecated`), `unused` (with
`mayBeReadAt`, indexes into `notKnown`), `deprecated` (`reason`, `reads`), `notKnown` (`file`, `line`, `column`, `text`,
`code`, `message`, `types`) and `incomplete`. A type the schema does not have exits 2 and names the nearest one. It
costs one check of the project.

### What does this schema change do? `tactiql impact`

Before the API's owner ships a change, give `tactiql impact` the schema they propose: SDL files, or an introspection
result (`.json`), read as the config reads its own. It compares it with the current schema and says, for each change,
what in the app depends on it. Here the next schema renames `Comment.body` to `text`, lets `Comment.author` be null and
deprecates `openCount`; in the todos example:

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

Each read line is the line `tactiql why Type.field` prints for that read. Under a change come:

- the requests that fail against the next schema, in GraphQL's own words (an argument now required, an input field
  added as required, an enum value or a union member gone, a fragment that can no longer be spread), with the operation
  and the path in its response; a request already listed by a read is not listed again;
- the code that names a field without a request: a mutation's `patch`, the optimistic value of one that returns a scalar
  (it selects nothing) or an `insert` value that writes it, the config's `keys` that find an object by it, and an
  `operationDirectives` directive the next schema no longer declares;
- the enum values and input fields the app sends, for a change to what it sends.

The groups, worst first:

- **Breaking**: a request fails, or the code reads or writes a field that is gone.
- **May break**: nothing reads the field where the compiler can see, but data of its type goes where it cannot follow
  (a library typed `any`, TACTIQL1352; `JSON.stringify` of it whole, TACTIQL1351; a read it lost, TACTIQL1001), or an
  optimistic value or `patch` it refused may write it (`may be written at`: a spread, TACTIQL1070, or a value that is
  not an object literal, TACTIQL1125, may write any type's fields). Those places are listed with the change:
  `tactiql impact` never calls such a change safe.
- **Changes what it gets**: a field that may now be null, of another type, a new default for an argument, a new or
  removed enum value or union member. Where TypeScript reports the code that does not handle it once the schema module is
  generated, the line says so; the others need a look at the reads listed.
- **Deprecated and read**: the schema's reason, with the reads.
- **Safe**: removed fields no request fetches, additions, and changes nothing in the app depends on.

A rename is a removal and an addition; when one field of a type goes and one of the same type comes, the line guesses
`a rename?`. What already fails against the current schema is not an effect of the change: it is listed apart, after the
report. `--fail-on breaking` (the default) exits 1 when a change breaks the app or may; `meaning` adds the changes to
what it gets, `deprecated` the deprecations too; 2 is a schema it cannot read. `--json` gives `against`, `counts`,
`changes` (`kind`, `coordinate`, `change`, `severity`, `typescript`, `reads`, `requests`, `mentions`, `sends`,
`notKnown`), `safe`, `current` and `incomplete`.

Several apps on one schema: run it at their parent with `--project` for each config (`--project web/tactiql.config.ts
--project admin/tactiql.config.ts`); each line starts with its project, and apps that read different schemas are each
compared with their own. Builds that are still deployed send the documents they were built with: `--manifest
persisted-operations.json` beside the source adds the requests they send that the code no longer does
(`deployed only`). Where there is no app at all, only the manifests of released builds, give the current schema too:

```sh
tactiql impact next.graphql --manifest persisted-operations.json --schema current.graphql
```

That needs no config and no TypeScript: a manifest is only GraphQL text, whatever version of TactiQL wrote it. Without
the source there are no reads, writes or places the compiler cannot follow, so only the requests' failures and the
fields they fetch are said. It costs one check of each project.

## Working with coding agents

Install the [TactiQL application skills](../../skills/) from your app directory with `npx skills add JoviDeCroock/TactiQL`. Choose [setup](../../skills/tactiql-setup/SKILL.md) when connecting an API, [queries](../../skills/tactiql-query/SKILL.md) or [mutations](../../skills/tactiql-mutation/SKILL.md) when building a screen, and [pagination](../../skills/tactiql-pagination/SKILL.md) for a load-more list. The [server rendering](../../skills/tactiql-server/SKILL.md), [testing](../../skills/tactiql-test/SKILL.md), and [diagnostic](../../skills/tactiql-diagnose/SKILL.md) skills work with the same installed CLI.


tactiql is built to be driven by an agent that edits code, runs a command and fixes what it says. Run each command in the package that has `tactiql.config.*`.

- `tactiql init --agents` writes the guide into `AGENTS.md` between markers that carry its version; `tactiql check` notes once when they hold another version's.
- `tactiql agents` prints the guide (mental model, argument rules, the [patterns](queries.md#patterns), workflow, every diagnostic), to pipe into `CLAUDE.md`; it starts with an index of topics.
- `tactiql agents <topic>` prints one, from the installed version so always current: `server-components`, `auth`, `pagination`, `mutations`, `client-state`, `testing`, `later-parts`, `again`, `costs`, `commands`; a task's name finds its topic too (`sign-in`, `load-more`, `defer`).
- `tactiql agents --topics` lists them, one line each with what goes wrong without it; `--all` prints the guide and every topic.
- `tactiql check --json` names the topics of what the checked files use (`topics`, and each diagnostic's `topic`); the text form ends with the commands to print them.
- The loop: edit; `tactiql check <changed files> --json`; apply `fix.edits` (`--fix` applies all but a `suggested` one, a guess such as the nearest field name of TACTIQL1019, which you or the agent choose) or follow `help` until exit code 0; verify with `tactiql print` and `tactiql why` (`tactiql at` a diagnostic's position: what an editor's hover says); then `tactiql codegen` and `tactiql diff <changed files>`, whose cost lines (a new request, `per item of`, a mutation's response) go in the summary of the work.

---

Next: [Errors and how to fix them](errors.md) · [All guides](README.md)
