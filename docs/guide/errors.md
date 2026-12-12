# Errors and how to fix them

Every diagnostic code the compiler reports, with its fix.

## What is an error, and how to fix it

Each of these would otherwise be a field that is silently missing, or a document the
server rejects. `nogql explain <code>` prints the reasoning and a before/after recipe for
each cause; `nogql check --json` names the one that fits (`recipe.id`).

| Code | Error | Fix |
| --- | --- | --- |
| NOGQL1001 | Read cannot be traced to a query | Take the data as a parameter, or read it from `startQuery()` |
| NOGQL1002 | Field with arguments read without calling it | Call it: `todo.comments({ first: 2 })`, or `todo.comments()` when no argument is required |
| NOGQL1003 | Arguments are not an object literal | Write `query.todos({ limit: 10 })`, or pass (or spread, or pick with `?:`) a value typed with only the field's arguments (`query.todos(filter)`, `filter: { limit: number }`), or keep what a call returns in a const before the query starts and pass that (`const args = make(paging)`); spreads (`...base`, `...(big && { offset: 1 })`, `...(big ? { offset: 1 } : {})`, `...(paging ?? {})`) are computed as JavaScript builds the object, a later one winning where it holds the argument; in a fragment, an argument several of them may write is computed by the caller and passed in; the message shows the code to write |
| NOGQL1004 | Argument is not known when the query starts | Compute it from props or state before `startQuery()` and leave what it reads alone until the read (change a copy), or start a second query in a child |
| NOGQL1005 | Value in a fragment is not a fragment argument | Take it as a prop, with a literal default if any |
| NOGQL1007 | Cannot see what is passed to a fragment prop, or what reads it, also a component of a package built to `dist/` (its `.d.ts`: types, not code), or a member the project adds to a library type (`declare global { interface ReadonlyArray<T> { ... } }`) | Pass the data to a function of the project, by its name (also in place of a member added to a library type); call a callback where it is passed in instead of storing it; pass an object literal at the call; consume a built package as source ([Monorepos](setup.md#monorepos)) or type its props with the fields it reads |
| NOGQL1008 | No GraphQL type for a parameter | Type it with a schema union or interface, or split it |
| NOGQL1009 | Argument is not known when the mutation or subscription is sent | Use values from before the call; read result-dependent data in a follow-up query |
| NOGQL1010 | Mutation or subscription field is not called directly | Call `mutation.addTodo(...)` where it is used; wrap it in a function to pass it around |
| NOGQL1011 | Required fragment argument is not passed | Pass the prop, or give it a literal default |
| NOGQL1012 | Fragment argument value is not known when the query starts | Pass a literal or a prop, after any `{...spread}`; when a helper of the module starts the query, start it in the component; under a definition, make the value part of its argument and read the field there |
| NOGQL1013 | Computed key on schema data does not name a field | Type the key as the field names it can be (`'text' \| 'done'`), or read the field by name |
| NOGQL1014 | Two field reads get the same response key | Read one of them from its own query, in a child component |
| NOGQL1015 | Query argument is guarded by something not known when the query starts | Guard it with values known before `startQuery()`, or pass the value to a child that starts its own query |
| NOGQL1016 | Field with arguments read as a plain property through a structural type | Call the field where the data is and pass the result |
| NOGQL1017 | Structural type nests deeper than the compiler follows | Take the schema type itself, or use a type that stops nesting |
| NOGQL1018 | Callback or component passed by reference could get data from anywhere | Pass the callback to a function of the project, or make an out-of-sight callee generic (`<T>`); type the callback's parameter with the fields it reads (`Pick<Todo, 'id'>`); render the component where the data is |
| NOGQL1030 | Mutation or subscription field is picked by a key the compiler cannot read | Name the field: `mutation.archiveTodo(...)` |
| NOGQL1031 | Subscription reducer cannot be followed | Pass one reducer function, inline or by name |
| NOGQL1032 | A mutation or subscription call does not have its arguments and options where they go | Arguments object first (none for a field without arguments), then one options object of `context`, `optimistic`, `refetch`, `remove`, `insert`; no spread |
| NOGQL1033 | Two rewrites of the same code overlap | A compiler bug: report it with the code; meanwhile give the inner call a statement of its own |
| NOGQL1040 | Component passes too many props on for the query to follow | Compute the value in the component that starts the query, and render the child that reads it from there |
| NOGQL1055 | Cannot see which function is passed for a callback that gets schema data | Pass a function written here or declared in the project; pass the callback explicitly after a spread; render the component by its name; call the function where its list or object is iterated, or by its key |
| NOGQL1056 | A callback returns data it does not get through its parameters | Return data from the parameters; read the fields in the callback instead |
| NOGQL1060 | `startPages()` is not given two inline functions | Write the page function and the next-parameter function inline in the call |
| NOGQL1061 | An operation is started inside a `startPages()` function | Read the data from the page's query, or start the operation in the component |
| NOGQL1062 | The query root of a page is used other than to read from it | Read the fields in the page function and return them |
| NOGQL1063 | A `startPages()` function has a shape the runtime cannot call | Take `(query, param)` / `(page, param)` and return synchronously |
| NOGQL1064 | The page function reads nothing from its query | Return what the page reads: `query.todos({ limit: 10, offset })` |
| NOGQL1065 | The page parameter holds schema data | Make it a cursor, an offset or an id |
| NOGQL1066 | `refetch()` is not given what `startQuery()` or `startPages()` returned | Refetch where the query starts; pass an `onRefresh` callback to children |
| NOGQL1070 | The optimistic value, remove or insert is not written where the compiler can read it | Write the value in the call as a literal or a condition between literals (`c ? { ... } : null`), its fields one by one; options with plain names, spread only without `optimistic`, `remove`, `insert` |
| NOGQL1071 | An object in the optimistic value has no key fields | Write its `id`; write a payload wrapper only as the path to the keyed objects inside it; show a created object with `insert: { into, value }` |
| NOGQL1072 | The optimistic value does not say which type its object is, or says it with a `string` | Write `__typename: 'Todo'`, a string literal of a type the field can return, or the `__typename` of query data (`subject.__typename`) |
| NOGQL1073 | A field with arguments that returns objects with key fields, or one in a `patch`, is in the optimistic value | Leave it out; it updates when the mutation returns. A field with arguments that returns a scalar or objects without key fields can be written as a value (NOGQL1370); an object (a connection's `totalCount`) is patched under each set of arguments |
| NOGQL1074 | The optimistic value writes a list of objects some way it cannot take | Write it from the list itself to remove or reorder (`todo.labels.filter(...)`), insert a new object with `insert`, or leave it out. A list of objects without key fields under an object with them is written whole: a list literal (`...(c ? [] : [{ ... }])` adds an item) or `xs.map((x) => ({ ... }))`, unless a query reads objects with key fields in its items (the error names the read) |
| NOGQL1075 | The optimistic value names a field the result does not have | Write fields of the object the mutation returns |
| NOGQL1085 | A field is read on schema data that cannot have it | Check `__typename` on a value that can be several types; read the field where the schema has it |
| NOGQL1090 | A definition is not a module-level const with an inline callback | `export const todo = defineQuery((query, id: string) => query.todo({ id }))` at the top of a module; pass what changes as the argument |
| NOGQL1091 | A definition takes more than one argument | Pass one object: `(query, { owner, name }: { owner: string; name: string }) => ...` |
| NOGQL1092 | A definition reads something other than its argument and module constants | Make the value (state, a signal) part of the argument and pass it where the definition runs |
| NOGQL1093 | An operation is started inside a definition or `api.query()`, there or in a function of the module it calls | Read the data from the query root it is given |
| NOGQL1094 | Two definitions are the same query (warning) | Import the one that exists and run it; never write the query twice |
| NOGQL1095 | A definition is run without its name | Pass the definition by its name (declared or imported) to `startQuery`, `api.fetch` and `api.watch` |
| NOGQL1096 | Schema data is serialized without reading its fields (warning) | Send the fields you mean (`todos.map((t) => ({ text: t.text }))`), or pass it where it is typed with them |
| NOGQL1097 | `api.query()` is not given an inline function of the query root | Write `api.query((query) => query.todos({ limit }))`, capturing the values it needs |
| NOGQL1098 | The listener of `api.watch()` is not written inline | Write `(state) => ...` in the call |
| NOGQL1099 | A subscription of `connect(client)` is not read with `for await` | Loop over the events: `for await (const event of api.subscription.field())` |
| NOGQL1100 | `errorsOf()` is given a query not started with `partial: true` | Start it with `startQuery({ partial: true })`, or handle the error in a `QueryBoundary` |
| NOGQL1101 | A guard around a root field cannot be decided when the query starts (warning) | Compute the condition into a `const` before `startQuery()` |
| NOGQL1102 | `startQuery()` is called in a function that is neither a component nor a hook (warning) | Name the function `use...` and call it while rendering; outside of rendering use `defineQuery()` and `connect()` |
| NOGQL1110 | A plain object passed to a component that reads fields with arguments | Wrap the fixture in `mock()` from `@nogql/runtime/testing` |
| NOGQL1120 | A method of `connect(client)` is taken off it instead of called on it | Call it on the object: `api.fetch(definition, arg)`, not `const { fetch } = api` |
| NOGQL1125 | The optimistic value of a mutation that returns no object is not a typed patch | Write `{ __typename: 'Todo', id, ...fields }`, a list of those, or `xs.map((x) => ({ __typename: 'Todo' as const, id: x.id, ... }))` |
| NOGQL1126 | `remove` does not name an object, or `remove.from` is not a list of a query or a feed | Pass the object from the query, or `{ __typename: 'Todo', id }`; `from` names a list where it is read (`issue.labels({ first: 10 })?.nodes`) or what `startPages()` returned; a type without key fields cannot be removed |
| NOGQL1127 | `insert.into` is not a list of a query | Write the field read (`query.todos({ limit })`, `todo.comments({ first })`, a connection or its `nodes`/`edges`: `issue.labels({ first: 10 })?.nodes`), the feed, or the list a definition returns as `startQuery()`/`api.live()` handed it out, or a `const` assigned such a read once, not an array made in code, a `let` or a parameter (the message names its declaration), or a list of an object without key fields (the message names it) |
| NOGQL1128 | The arguments of `insert.into` do not trace to a query | Name the list the way the component's query reads it, without function calls |
| NOGQL1129 | `insert.value` is not an object of the list, or lacks a field the list reads | An object literal with key fields (`id: temporaryId()`) and every field the list's items read (`null` / `[]` for none yet); lists as `[]`, literals or `xs.map(...)`; query data that selects what the list reads; into a connection's edges, the edge's own fields the page reads in `insert.edge` (`edge: { starredAt }`, without `node` and `cursor`), or leave `insert` out |
| NOGQL1135 | A value every query computes for itself is not exported | Export the const, signal, context or class (for a static) from its module |
| NOGQL1136 | A context read is not of a module-level context | Create it once at the top of a module: `export const Ctx = createContext(...)` |
| NOGQL1137 | A context is provided between the query and a read of it | Provide the context above the component that starts the query, or pass the value as a prop (a reader of a hook's or a context's data: render it outside the provider) |
| NOGQL1138 | A context is read where a query starts outside components | Take the value as a prop, and make it part of the definition's argument |
| NOGQL1139 | Schema data passed through a context cannot be followed | Provide query data (or an object literal or `useMemo` holding it); give the context a `null` default |
| NOGQL1145 | A live query is not bound to a module-level const | `export const todo = api.live(todoQuery, selected)` at module level; with a client per request, use `api.fetch()` or `startQuery()` |
| NOGQL1146 | The argument of a live query is neither a value nor a signal | Pass the signal itself, or `computed(() => ...)` |
| NOGQL1147 | `api.live()` needs `signals: true` | Set `signals: true` in `nogql.config.ts` |
| NOGQL1148 | A live query is handed somewhere the compiler cannot follow | Read `todo.data.value` where it is used; hand on a `computed()` projection of what is needed |
| NOGQL1149 | A field argument computed from the live query that fetches it | Fetch the field with a second definition taking the value as its argument: `api.live(second, computed(() => current.data.value?.tags.length))` |
| NOGQL1150 | A feed definition (`definePages()`) is run for one result, or a definition of one result read page by page | `startPages(feed, arg)`, `api.pages(feed, arg)` for a feed definition; `startQuery`, `api.fetch` for `defineQuery()` |
| NOGQL1160 | Schema data is typed `any` (an annotation, a cast, a parameter that gets it): the fields read from it are not fetched | Leave the annotation or cast out, or type it with the generated type |
| NOGQL1161 | `errorsOf()`, `isStale()` or `refetch()` is given a definition's result that may not be an object, away from where it starts | Call it on the name declared with `startQuery(definition, arg)`, or return an object from the definition |
| NOGQL1185 | A hook in a server component | Put `'use client'` at the top of the module that calls the hook, or `await api.fetch(definition, arg)` in the server component |
| NOGQL1186 | A client made once for every request of a server, or `connect(signal)` in a module the server runs (warning) | Make it per request: `const getApi = cache(() => connect({ url }))`; keep `connect(signal)` in a `'use client'` module |
| NOGQL1270 | A client flagged as the visitor's (`clientComponentsAsVisitor`) made where no visitor is known (warning) | Make it per request where `cookies()` or `headers()` is read, or drop the flag (never on an api with the server's own token) |
| NOGQL1271 | A `'use cache: private'` that runs a definition with a `stale` under 30 s, which Next.js leaves out of every prefetch (note, dev server) | `cacheLife({ stale: 30 })` or more, or keep it fresher on purpose with `// nogql-ignore NOGQL1271` |
| NOGQL1165 | A nested feed's type cannot be read again by its key, and a parent's query reaches it by a path that cannot be replayed (a list, `@include`/`@skip`, an earlier type condition); the message names the step | Add `refetch: { Type: 'field' }` to the config, or `refetchFrom: (query) => query.field({ ... })` to the call |
| NOGQL1166 | `refetchFrom` does not return the type the list belongs to | Return that entity from a root field: `refetchFrom: (query) => query.board({ name: board.name })`, written inline |
| NOGQL1167 | A nested page function captures a value the parent cannot supply | Pass it as a prop or parameter; a list filtered by local state is its own query, `startPages((query, after = null) => …)` |
| NOGQL1168 | A nested feed's page parameter has no literal default | `(author, after: string \| null = null) => ...`, `= 0` for an offset |
| NOGQL1169 | The source of a nested feed is not schema data the function received | Pass a parameter or prop typed with a schema type, data from `startQuery()`, or the query root |
| NOGQL1170 | A nested page function reads data other than its first parameter | Read it outside the page function and pass the value in as a prop |
| NOGQL1171 | The config's `refetch` entry does not fit the schema | Name a Query field that returns the type (not a list) and takes the type's key fields as arguments |
| NOGQL1235 | The source of a nested feed may be null or undefined | Start the feed in a component rendered once the value is there: `{viewer && <Todos user={viewer} />}`, with `startPages(user, …)` in it |
| NOGQL1250 | The installed Graphcache ignores the generated possibleTypes (warning) | Update `@urql/exchange-graphcache` to 8.1 or newer, or set `graphcache: false` |
| NOGQL1276 | An insert into a feed the compiler cannot follow to its `startPages()` is not checked (warning) | Provide the context it is read from where the feed starts, hand the feed down as a prop from the component that starts it, or start it in a hook the component calls |
| NOGQL1295 | A feed is given both `{ next }` and `{ previous }`: one feed pages one way | Keep one direction; for both ways around an entry, start two feeds from its cursor |
| NOGQL1296 | An insert into a `{ previous }` feed (read from its end) that does not say which end | Name it: `at: 'end'` for a new item (a message sent), `at: 'start'` for one before the oldest loaded |
| NOGQL1175 | Nothing is read from a query (warning) | Read the fields the component shows, hand the data to a component that does, or remove the call |
| NOGQL1245 | `connect()` is given the value of a signal of clients, read once when the module loads | Pass the signal itself: `connect(session)` |
| NOGQL1260 | An import names a file in other case (`./todorow` for `TodoRow.tsx`) | Write the file's name as it is on disk |
| NOGQL1261 | Graphcache with `persisted.stripDocuments` | Keep the documents (`stripDocuments: false`) and send ids with `@urql/exchange-persisted` (`generateHash: persistedHash`) |
| NOGQL1215 | Schema data typed `unknown` is cast back (`todo as Todo`) or narrowed by a type predicate: the cast fetches nothing | Type the parameter with the generated type, or with the fields it reads (`Pick<Todo, 'text'>`) |
| NOGQL1320 | A test reads a field of an app operation's data that the app does not fetch (a test cannot add to what the app fetches) | Start a query in the test, whose document is the test's own, or read the field in the app where that data is shown |
| NOGQL1340 | The operations snapshot is not what the operations are (`nogql check` of the whole project) | Run `nogql codegen` and commit the snapshot with the change, or set `snapshot: false` |
| NOGQL1341 | The config asks for an operations snapshot (`snapshot: true` or a path) that is not there | Run `nogql codegen` and commit the file it writes |
| NOGQL1342 | What a guard the query cannot keep covers (a component, a hook or function given the data, a list, a field with arguments) is fetched whatever it says, for every item of a list it is in (note) | Decide the guard before `startQuery()` (a prop, or state declared before it: `@include`; a `switch` on one as `if` or `?:`), give the part its own query by id, or keep it: `// nogql-ignore NOGQL1342` on the line before |
| NOGQL1343 | A computed key typed so that it can name several fields, one an object or a list, or more than five fields (`todo[k]` with `k: keyof Todo`, also a key passed to a helper, `cell(todo, k)`): each is selected wherever the read is followed, a list for every item | Type the key as the fields it reads (`'text' \| 'done'`), or read each by name |
| NOGQL1344 | A read of schema data inside `<Later>` written in the parent's own code (`{todo.comments().length}`, a prop of a child): it runs before the part arrives | Read it in a component rendered inside `<Later>`, given the object |
| NOGQL1345 | A `<Later>` that defers nothing: no component inside it is given query data, or every field its components read is read outside it too, or is a key field (warning); the message names where | Put the component that reads the slow fields inside `<Later>`, or use `QueryBoundary` |
| NOGQL1346 | A part of a mutation's or a subscription's result (it comes whole), or a value computed inside `<Later>` that it cannot be handed | Render the component outside `<Later>` (it comes with the result), or give the slow part a query of its own |
| NOGQL1347 | `<Later>` with a schema that does not declare `@defer` | `later: 'defer'` in the config if the server answers it; else give the slow part a query of its own |
| NOGQL1348 | `startQuery(todo)` that cannot ask the object again by its key: no `node(id:)` and no `refetch` for the type, a union with a member that does not implement Node, no key at all, in a list's callback, an object it cannot follow | the config's `refetch: { Board: 'board' }`; read it from the object itself; a component per item; pass the object the component is given |
| NOGQL1349 | A note: `startQuery(todo)` in a component rendered for every item of a list with no guard, a request per item | render it behind a guard; read `todo` itself (one request with the list); or keep it with `// nogql-ignore NOGQL1349` |
| NOGQL1350 | A member read off the promise a mutation's call returns (`mutation.addTodo(...).author`, `const { author } = mutation.addTodo(...)`), also through a `const` holding it, a function returning it, `?:`, `Promise.all([...])`, `Promise.resolve(...)`, an array it was put in, or a value typed as the promise (a ref, state): undefined whatever is selected (a warning for a `let` set again, which may hold either) | Await the call first, `(await mutation.addTodo(...)).author`, or take it in `.then((todo) => todo.author)` |
| NOGQL1351 | Schema data handed whole to a function that reads or lists every field: `JSON.stringify(todo)`, `Response.json`, `Object.keys`/`values`/`entries`, `for...in`, `Object.assign` into an object not made there | Name the fields it gets, `JSON.stringify({ id: todo.id, text: todo.text })`, or read them by name |
| NOGQL1352 | Schema data handed to a library at a place typed so it can read any field (`any`, `unknown`, `object`, an index signature, a list of those): `<BarChart data={todos}>` with `data: any[]` | Hand it the fields it needs as plain objects, `data={todos.map((todo) => ({ status: todo.status }))}` |
| NOGQL1360 | An insert with `refetch: false` whose mutation returns no object of the list's type (a `Boolean`, a count, a list): nothing takes the row's place, so its list is asked anyway (warning). Not where the value is query data (`value: label`): that object is the server's already | Call a mutation that returns the new object (`addTodo: Todo!`, or a payload with it), or leave `refetch: false` out |
| NOGQL1361 | A subscription inserts its events into a list whose items read a field with a value of their own query (a prop: `note({ locale })`): the subscription cannot ask for it with that value | Read the field with literals or constants, or leave `insert` out and refetch on each event (`refetch: ['Comment']`) |
| NOGQL1362 | A subscription's `insert` or `remove` names nothing its events have: no object of the list's type with a key (a scalar event, a type `keys` sets to `null`), or `remove: 'Comment'` where the event is no value of `Comment`'s key | Subscribe to the field whose events are the list's objects, write `remove: true` to remove the object each event is, or, for a type without a key, refetch the list on each event (`refetch: ['Comment']`) |
| NOGQL1363 | An insert or remove with `refetch: false` into a connection whose count (`totalCount`) or edges' cursors a page reads beside its rows: the row changes them and the client cannot write them, so the list is asked anyway (warning) | Leave `refetch: false` out (it asks the same), or read the count where no list the call changes shows it |
| NOGQL1364 | A subscription's `insert` or `remove: { from }` changes a connection whose count (`totalCount`) or edges' cursors a page reads beside its rows: an event asks nothing, so the page shows the count from before the events (warning) | Refetch the list on each event (`refetch: ['Label']`), or read the count where no list the events change shows it |
| NOGQL1370 | A value written whole in an optimistic value (a list of objects without key fields, a field with arguments) lacks a field a query reads there, or is one value for a field the project reads with several sets of arguments; the message names each read | Write every field the queries read in each object; write the field with arguments as a function, `reactors: (args) => ({ totalCount: n })` (`() => ...` for the same value under each) |
| NOGQL1371 | With `refetch: false`, a query reads a value written whole with a variable argument (`reactors(first: $n)`): it keeps the written value until its next answer (warning) | Leave `refetch: false` out: that query is asked once after the mutation |
| NOGQL2001 | Two operations or fragments have the same name, or two parts of one document (`<Later>`) the same label | Rename a function |
| NOGQL2002 | Fragment spreads itself | Start a query per level, passing the id down |
| NOGQL2003 | The generated document is not valid GraphQL | At a read: read it as the help says (a field with a different type on each union member). At the operation: a compiler bug, `nogql print` it and report it |
| NOGQL2004 | Spread fragment was not found | Include the module in `tsconfig.json`; when the message says it is in the project, report a compiler bug |
| NOGQL2005 | One field read with two sets of arguments on one object | Read the field where both are rendered and pass the value, pass the same values, or move one to its own query |
| NOGQL2006 | The schema has a field whose type it does not define, or a field returning a union with no member types: the compiler does not start, and the error names each type and field in the schema file | Download the schema again, list every file of it in the config's `schema`, or add the missing definition |
| NOGQL2007 | A read of an interface's field that a type the schema says implements the interface does not have: the server's answer for that type has no such field | Narrow the value by `__typename` to the types that have the field and read it there, or have the server's schema fixed |

---

Next: [Examples](examples.md) · [All guides](README.md)
