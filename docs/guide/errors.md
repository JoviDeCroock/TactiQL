# Errors and how to fix them

Look up an error code and its fix. To see a before/after for each cause, run
`npx --no -- tactiql explain <code>`.

## What is an error, and how to fix it

An error means that a field you read would be missing at run time, or that your server would reject
the query. The build stops and tells you the place and the fix.

1. Read the `help` line under the error. It often has the code to write.
2. Run `npx --no -- tactiql check --fix` to apply every fix the compiler is sure of.
3. If the message is not enough, run `npx --no -- tactiql explain <code>`, or
   `npx --no -- tactiql why <file>:<line>` to see where the data was lost.

A **warning** points at code that probably does something else than you meant. A **note** points at
a cost. Neither fails the build. To silence one on purpose, write `// tactiql-ignore <code>` on the
line before, or change it for the whole project with [`diagnostics`](configuration.md#project) in
the config.

The most common causes:

- **Data that lost its type**, through `any`, a cast or a store: TACTIQL1001 and TACTIQL1160.
- **Data handed to a library** whose types don't say what it reads: TACTIQL1352.
- **An argument computed too late**, from the query's own data or by a function call: TACTIQL1004.
- **A condition that doesn't save a fetch**: TACTIQL1342.

Here is the first of these, with a store in between:

```tsx error TACTIQL1001
// src/Picked.tsx
import { create } from 'zustand';
import type { Todo } from './graphql';

export const usePicked = create<{ todo: Todo | null }>()(() => ({ todo: null }));

export function Picked() {
  const todo = usePicked((state) => state.todo);
  return <p>{todo?.text}</p>; // TACTIQL1001: which query did this todo come from?
}
```

Keep the id in the store and look the todo up where you show it:

```tsx
// src/Picked.tsx
import { create } from 'zustand';
import { startQuery } from './graphql';

export const usePicked = create<{ id: string | null }>()(() => ({ id: null }));

export function Picked() {
  const id = usePicked((state) => state.id);
  const query = startQuery();
  const todo = id ? query.todo({ id }) : null;
  return <p>{todo?.text}</p>;
}
```

## Codes by subject

Jump to [following data](#following-data),
[arguments and conditions](#arguments-and-conditions), [context](#context),
[queries and definitions](#queries-and-definitions), [signals](#signals),
[mutations and subscriptions](#mutations-and-subscriptions),
[optimistic updates and lists](#optimistic-updates-and-lists), [feeds](#feeds),
[`<Later>`](#parts-that-come-later), [server rendering](#server-rendering),
[cache and snapshot](#cache-and-snapshot), [project and schema](#project-and-schema).

### Following data

| Code | Error | Fix |
| --- | --- | --- |
| TACTIQL1001 | A read can't be traced to a query | Take the data as a parameter or prop, or read it from `startQuery()`. For data in state or a store, keep the id. For a path in a library call, name the whole path: `get(todo, 'author.name')` |
| TACTIQL1007 | The compiler can't see what is passed to a prop, or what reads it | Pass the data to a function or component of your project, by its name. Call a callback where it is passed in and don't store it. Use a package's source ([Monorepos](bundlers.md#monorepos)), or let its props name the fields they read |
| TACTIQL1008 | A parameter has no GraphQL type | Type it with a schema type, union or interface, or split it |
| TACTIQL1013 | A computed key doesn't name a field | Type the key as the names it can be, `'text' \| 'done'`, or read the field by name. Hand a key and its data to one call: `fp.map('text', todos)`. To test for a field by a computed name, `key in hit`, test `hit.__typename` |
| TACTIQL1017 | A structural type nests too deep | Use the schema type, or a type that stops nesting |
| TACTIQL1018 | A callback or component passed by reference could get data from anywhere | Pass it to a function of your project. Or type the parameter with the fields it reads, `Pick<Todo, 'id'>`, or make the function that calls it generic |
| TACTIQL1019 | A string that should name a field is close to one, but names none | Write the field's name. `check --fix` lists this guess and leaves it to you |
| TACTIQL1020 | A function reads schema data, but no query reaches it. `tactiql check` of the whole project and a production build report it. On a dev server the read throws when it runs | Call the function by its name where the data is. For one handed to a wrapper such as a debounce, type its parameter as the plain values it reads: `(t: { text: string }) => ...` |
| TACTIQL1055 | The compiler can't tell which function or component gets the data | Pass a function written in place or declared in the project. Render the component by its name. Write out a function that a library would make, such as lodash's `property`. Make a context at the top of a module |
| TACTIQL1056 | A callback returns data that it didn't get as a parameter | Return data from the parameters, or read the fields in the callback |
| TACTIQL1085 | A field is read on data that can't have it | Check `__typename` first, or read the field where the schema has it |
| TACTIQL1096 | Schema data is serialized without its fields (warning) | Send the fields you mean: `todos.map((t) => ({ text: t.text }))` |
| TACTIQL1160 | Schema data is typed `any`, so its reads are not fetched. Data that is thrown is too, in the `catch` | Remove the annotation or cast, or use the generated type. Give a parameter or prop the type of what it gets. Throw the fields: `throw new Error(problem.message)` |
| TACTIQL1215 | Schema data typed `unknown` is cast back, as in `todo as Todo` | Type the parameter with the generated type, or with the fields it reads: `Pick<Todo, 'text'>` |
| TACTIQL1343 | A key can name many fields, or a whole object or list, and each is fetched (warning) | Type the key as the fields it reads: `'text' \| 'done'` |
| TACTIQL1351 | Data is handed whole to something that reads every field, such as `JSON.stringify(todo)` or `Object.keys(todo)` | Name the fields: `JSON.stringify({ id: todo.id, text: todo.text })` |
| TACTIQL1352 | Data is handed to a library that could read any field, or a path given to a library can't be followed | Hand it plain objects with the fields it needs: `data={todos.map((todo) => ({ status: todo.status }))}`. Replace a path by a function: `(item) => item.row.text` |
| TACTIQL2002 | A fragment contains itself, or a loop goes one level deeper into the data each time | Start a query per level and pass the id down, or read each level you need by itself |
| TACTIQL2007 | An interface's field is read, but a type that implements the interface doesn't have it | Check `__typename` for the types that have the field, or have the schema fixed |

### Arguments and conditions

| Code | Error | Fix |
| --- | --- | --- |
| TACTIQL1002 | A field with arguments is read without a call | Call it: `todo.comments({ first: 2 })`, or `todo.comments()` when no argument is required. Call it on its object: taken out first, as in `const { comments } = todo`, it does not work. When a key may name it (`user[field]`), read it by its name instead |
| TACTIQL1003 | Arguments are not an object literal | Write `query.todos({ limit: 10 })`, or pass a value typed with only the field's arguments. Keep what a call returns in a `const` before the query starts |
| TACTIQL1004 | An argument is not known when the query starts, or changes after that | Compute it before `startQuery()`. For a value from the query's own data, start a second query in a child |
| TACTIQL1005 | A component that receives data uses an argument the query can't compute | Take the value as a prop, with a literal default if you need one |
| TACTIQL1011 | A prop that an argument needs is not passed | Pass the prop, or give it a literal default |
| TACTIQL1012 | A value passed for an argument is not known when the query starts | Pass a literal or a prop, after any `{...spread}`. For a value from the query's data or a list index, let the child start its own query |
| TACTIQL1014 | Two reads get the same response key | Read one of them in its own query, in a child component |
| TACTIQL1015 | An argument's condition is not known when the query starts | Use a condition known before `startQuery()`, or pass the value to a child that starts its own query |
| TACTIQL1016 | A field with arguments is read through a structural type | Call the field where the data is and pass the result, or type the parameter as the schema type (`todo: Todo`) |
| TACTIQL1040 | A component passes too many props on for the query to follow | Compute the value in the component that starts the query, and render the child from there |
| TACTIQL1101 | The condition around a root field can't be decided when the query starts, so the query is sent (warning) | Compute it into a `const` before `startQuery()` |
| TACTIQL1342 | A condition can't be decided when the query starts, so what it covers is always fetched (note) | [Compute it earlier, or give the part its own query](data-flow.md#when-a-condition-saves-a-fetch). To keep it: `// tactiql-ignore TACTIQL1342` |
| TACTIQL2005 | One field is read with two sets of arguments on one object | Pass the same value to both, read the field once where both are rendered, or move one to its own query |

### Context

| Code | Error | Fix |
| --- | --- | --- |
| TACTIQL1135 | A constant, signal, context or class that a query needs is not exported | Export it from its module |
| TACTIQL1136 | The context is not made at the top of a module | `export const Ctx = createContext(...)` at the top of a module. Provide it above the component that starts the query |
| TACTIQL1137 | A provider sits between the query and a read of the context | Provide the context above the component that starts the query, or pass the value as a prop |
| TACTIQL1138 | A context is read below a query that starts outside components | Take the value as a prop, and make it part of the definition's argument |
| TACTIQL1139 | Schema data in a context can't be followed | Provide query data, or an object literal or `useMemo` that holds it. Give the context a `null` default |

### Queries and definitions

| Code | Error | Fix |
| --- | --- | --- |
| TACTIQL1066 | `refetch()`, `errorsOf()`, `isStale()` or `isRefreshing()` gets something else than a query or feed | Pass what `startQuery()` or `startPages()` returned. Give children an `onRefresh` callback |
| TACTIQL1090 | A definition is not a `const` at the top of a module with an inline callback | `export const todo = defineQuery((query, id: string) => query.todo({ id }))` |
| TACTIQL1091 | A definition takes more than one argument | Take one object: `(query, { owner, name }: { owner: string; name: string }) => ...` |
| TACTIQL1092 | A definition reads something else than its argument and module constants | Make the value part of the argument |
| TACTIQL1093 | An operation starts inside a definition or `api.query()` | Read the data from the query you are given |
| TACTIQL1094 | Two definitions are the same query (warning) | Import the one that exists |
| TACTIQL1095 | A definition is run without its name | Pass it by its declared or imported name |
| TACTIQL1097 | `api.query()` doesn't get an inline function | `api.query((query) => query.todos({ limit }))` |
| TACTIQL1098 | The listener of `api.watch()` is not inline | Write `(state) => ...` in the call |
| TACTIQL1099 | A subscription of `connect(client)` is not read with `for await` | `for await (const event of api.subscription.field())` |
| TACTIQL1100 | `errorsOf()` gets a query without `partial: true` | Use `startQuery({ partial: true })`, or handle the error in a `QueryBoundary` |
| TACTIQL1102 | `startQuery()` is called in a function that is neither a component nor a hook (warning) | Name it `use...` and call it while rendering. Outside of rendering, use `defineQuery()` and `connect()` |
| TACTIQL1120 | A method is taken off the api: `const { fetch } = api` | Call it on the object: `api.fetch(definition, arg)` |
| TACTIQL1150 | A feed definition is run for one result, or the other way around | `startPages(feed, arg)` or `api.pages(feed, arg)` for `definePages()`. `startQuery` or `api.fetch` for `defineQuery()` |
| TACTIQL1161 | `errorsOf()`, `isStale()`, `isRefreshing()` or `refetch()` gets a definition's result that may not be an object | Call it on the name you declared with `startQuery(definition, arg)`, or return an object from the definition |
| TACTIQL1175 | Nothing is read from a query (warning) | Read the fields you show, or remove the call |
| TACTIQL1348 | `startQuery(todo)` can't ask for the object by its key | Name a field that can in the config: `refetch: { Board: 'board' }`. In a list, use a component per item |
| TACTIQL1349 | `startQuery(todo)` sends one request per item of a list (note) | Render it behind a condition, or read `todo` itself. To keep it: `// tactiql-ignore TACTIQL1349` |

### Signals

| Code | Error | Fix |
| --- | --- | --- |
| TACTIQL1145 | A live query is not a `const` at the top of a module | `export const todo = api.live(todoQuery, selected)`. With a client per request, use `api.fetch()` or `startQuery()` |
| TACTIQL1146 | The argument of a live query is neither a value nor a signal | Pass the signal itself, or `computed(() => ...)` |
| TACTIQL1147 | `api.live()` needs `signals: true` | Set it in `tactiql.config.ts` |
| TACTIQL1148 | A live query is handed somewhere the compiler can't follow | Read `todo.data.value` where you use it, or hand on a `computed()` with what is needed |
| TACTIQL1149 | An argument is computed from the live query that fetches it | Fetch the field with a second definition that takes the value |
| TACTIQL1245 | `connect()` gets the value of a signal, which is read once | Pass the signal: `connect(session)` |

### Mutations and subscriptions

| Code | Error | Fix |
| --- | --- | --- |
| TACTIQL1009 | An argument is not known when the call is sent | Use values from before the call |
| TACTIQL1010 | A mutation or subscription field is not called directly | Call `mutation.addTodo(...)` where you use it. Wrap it in a function to pass it around |
| TACTIQL1030 | A field is picked by a key: `mutation[name]` | Name the field: `mutation.archiveTodo(...)` |
| TACTIQL1031 | A subscription's reducer can't be followed | Pass one function, inline or by name |
| TACTIQL1032 | Arguments and options are not where they go | Arguments first, then one options object, without a spread. Leave the arguments out for a field that has none |
| TACTIQL1350 | A field is read from the promise that a mutation returns | Await it first: `(await mutation.addTodo(...)).author` |

### Optimistic updates and lists

| Code | Error | Fix |
| --- | --- | --- |
| TACTIQL1070 | The compiler can't read the optimistic value, `remove` or `insert` | Write it in the call as a literal, field by field, or as a condition between literals |
| TACTIQL1071 | An object in the optimistic value has no key fields | Write its `id`. Show a new object with `insert: { into, value }` |
| TACTIQL1072 | The optimistic value doesn't say which type it is | Write `__typename: 'Todo'` |
| TACTIQL1073 | The optimistic value holds a field with arguments that returns objects with keys | Leave it out. It updates when the mutation returns |
| TACTIQL1074 | A list of objects is written in a way it can't take | Remove or reorder from the list itself: `todo.labels.filter(...)`. Add an object with `insert` |
| TACTIQL1075 | The optimistic value names a field that the result doesn't have | Write fields of the object the mutation returns |
| TACTIQL1125 | A mutation that returns no object needs a typed value | Write `{ __typename: 'Todo', id, ...fields }`, or a list of those |
| TACTIQL1126 | `remove` doesn't name an object, or its `from` is not a list | Pass the object, or `{ __typename: 'Todo', id }`. `from` is a list where a query reads it, or a feed. A type without key fields can't be removed |
| TACTIQL1127 | `insert.into` is not a list of a query | Write the field you read, such as `query.todos({ limit })` or `todo.comments({ first })`, or pass the feed |
| TACTIQL1128 | The arguments of `insert.into` can't be traced | Name the list the way your query reads it, without function calls |
| TACTIQL1129 | `insert.value` is not an object of the list, or lacks a field that the list reads | Write the key, `id: temporaryId()`, and every field the items show, with `null` or `[]` for none yet. A connection's own fields go in `edge: { starredAt }` |
| TACTIQL1360 | An insert with `refetch: false` gets no complete row from the server, so its list is asked again anyway (warning) | Use a mutation that returns the new object, or leave `refetch: false` out |
| TACTIQL1361 | A subscription inserts into a list whose items read a field with their own query's value | Read the field with literals or constants, or refetch on each event: `refetch: ['Comment']` |
| TACTIQL1362 | A subscription's `insert` or `remove` names nothing that its events have | Subscribe to the field whose events are the list's objects. Write `remove: true` to remove the object that an event is. Without a key, use `refetch: ['Comment']` |
| TACTIQL1363 | A change with `refetch: false` alters a connection's `totalCount`, cursors or edge fields, which the client can't write, so the list is asked again anyway (warning) | Leave `refetch: false` out, or read the count elsewhere |
| TACTIQL1364 | A subscription changes a connection whose `totalCount` or cursors a page shows, and those stay old (warning) | Refetch on each event, `refetch: ['Label']`, or read the count elsewhere |
| TACTIQL1370 | A value that is written whole lacks a field that a query reads | Write every field the queries read. Write a field with arguments as a function: `reactors: (args) => ({ totalCount: n })` |
| TACTIQL1371 | With `refetch: false`, a query keeps a written value until its next answer (warning) | Leave `refetch: false` out |
| TACTIQL1373 | `stableUnder` is not a list of field names written in the call, or the query has no list it fits | Write the names in the call, for fields of the list's items. Leave it out where there is no list |
| TACTIQL1374 | A mutation that returns no object is called without saying what it changes (warning) | Add `{ remove: todo }`, `{ refetch: ['Todo'] }`, or `{ refetch: false }` when nothing on screen changes |

### Feeds

| Code | Error | Fix |
| --- | --- | --- |
| TACTIQL1060 | `startPages()` doesn't get two inline functions | Write the page function and the next-page function in the call |
| TACTIQL1061 | An operation starts inside a `startPages()` function | Read from the page's query, or start the operation in the component |
| TACTIQL1062 | The query of a page is used for something else than reading | Read the fields in the page function and return them |
| TACTIQL1063 | A `startPages()` function has the wrong shape | Take `(query, param)` and `(page, param)`, and don't make them async |
| TACTIQL1064 | The page function reads nothing | Return what the page reads: `query.todos({ limit: 10, offset })` |
| TACTIQL1065 | The page parameter holds schema data | Use a cursor, an offset or an id |
| TACTIQL1165 | A list's parent can't be loaded again by its key | Add a field that can to the config, `refetch: { Board: 'board' }`, or `refetchFrom: (query) => query.field({ ... })` to the call |
| TACTIQL1166 | `refetchFrom` returns another type than the list belongs to | Return that object from a root field |
| TACTIQL1167 | A nested page function uses a value that the parent can't supply | Pass it as a prop. Give a list filtered by local state its own query: `startPages((query, after = null) => …)` |
| TACTIQL1168 | A nested feed's page parameter has no literal default | `after: string \| null = null`, or `= 0` for an offset |
| TACTIQL1169 | A nested feed starts from something else than schema data | Pass a prop typed with a schema type, or data from `startQuery()` |
| TACTIQL1170 | A nested page function reads data besides its first parameter | Read it outside, and pass the value as a prop |
| TACTIQL1171 | The config's `refetch` entry doesn't fit the schema | Name a Query field that returns the type and takes its key fields |
| TACTIQL1235 | A nested feed's object may be null | Start the feed in a component that renders once the object is there: `{viewer && <Todos user={viewer} />}` |
| TACTIQL1276 | An insert into a feed that can't be followed to its `startPages()` is not checked (warning) | Pass the feed down as a prop, or provide its context where the feed starts |
| TACTIQL1295 | A feed gets both `{ next }` and `{ previous }` | Keep one. To page both ways around an item, start two feeds |
| TACTIQL1296 | An insert into a `{ previous }` feed doesn't say which end | `at: 'end'` for a new item, `at: 'start'` for one before the oldest |

### Parts that come later

| Code | Error | Fix |
| --- | --- | --- |
| TACTIQL1344 | Data inside `<Later>` is read by the parent, before it has arrived | Read it in a component rendered inside `<Later>` |
| TACTIQL1345 | A `<Later>` defers nothing (warning) | Put the component that reads the slow fields inside it, or use `QueryBoundary` |
| TACTIQL1346 | `<Later>` holds a mutation's or subscription's result, or a value it can't be handed | Render the component outside it, or give the slow part its own query |
| TACTIQL1347 | The schema doesn't declare `@defer` | Set `later: 'defer'` if your server answers it. Otherwise give the slow part its own query |

### Server rendering

| Code | Error | Fix |
| --- | --- | --- |
| TACTIQL1185 | A hook in a server component | Put `'use client'` at the top of the module, or `await api.fetch(definition, arg)` |
| TACTIQL1186 | One client is shared by every request of a server, or `connect(signal)` runs on the server (warning) | Make one per request: `const getApi = cache(() => connect({ url }))` |
| TACTIQL1270 | A client marked `clientComponentsAsVisitor` is made where no visitor is known (warning) | Make it per request where you read `cookies()` or `headers()`. Never set the flag on a client with the server's own token |
| TACTIQL1271 | A `'use cache: private'` with a `stale` under 30 s is left out of every prefetch (note in the dev server) | `cacheLife({ stale: 30 })` or more |

### Cache and snapshot

| Code | Error | Fix |
| --- | --- | --- |
| TACTIQL1250 | The installed Graphcache ignores the generated types (warning) | Update `@urql/exchange-graphcache` to version 9 |
| TACTIQL1251 | The project uses Graphcache and the config doesn't say so (warning) | Set `graphcache: true`, or `false` when the client keeps the document cache |
| TACTIQL1261 | Graphcache with `persisted.stripDocuments` | [Keep the documents and send ids](persisted.md#send-ids-and-keep-the-text) |
| TACTIQL1340 | The operations snapshot is out of date | Run `tactiql codegen` and commit the file |
| TACTIQL1341 | The config asks for a snapshot that isn't there | Run `tactiql codegen` and commit the file |

### Project and schema

| Code | Error | Fix |
| --- | --- | --- |
| TACTIQL1033 | Two rewrites of the same code overlap | A compiler bug: please report it. Until then, give the inner call a statement of its own |
| TACTIQL1110 | A test passes a plain object to a component that reads fields with arguments | Wrap it in `mock()` from `@tactiql/runtime/testing` |
| TACTIQL1260 | An import has another case than the file's name | Write the name as it is on disk |
| TACTIQL1262 | One file is in the project under two names | Link the folder once, or leave the second link out of the tsconfig's `include` |
| TACTIQL1263 | An import that leaves a linked folder means two different files | Import it by an alias of the tsconfig's `paths` |
| TACTIQL1265 | A bundled module is not in the TypeScript project | Add it to the tsconfig's `include`, or point the config's `tsconfig` to one that includes it |
| TACTIQL1320 | A test reads a field that the app doesn't fetch | Start a query in the test, or read the field in the app |
| TACTIQL1353 | An import of `startQuery()`, or of `@tactiql/runtime` in the generated module, isn't found | Install `@tactiql/runtime` in the package of the generated module, or map the alias in the tsconfig's `paths` |
| TACTIQL1372 | The code uses a deprecated field or argument (warning) | Use what the schema's reason names. To keep it: `// tactiql-ignore TACTIQL1372` |
| TACTIQL2001 | Two operations, fragments or `<Later>` parts have the same name | Rename a function |
| TACTIQL2003 | The generated document is not valid GraphQL | At a value the schema does not allow, run `tactiql codegen`. At an operation it is a compiler bug: please report what `tactiql print` shows |
| TACTIQL2004 | A fragment was not found | Include the module in `tsconfig.json`. If it is there already, please report a compiler bug |
| TACTIQL2006 | The schema uses a type it doesn't define, or a union without members | Download the schema again, or list all its files in the config's `schema` |
| TACTIQL2008 | A module doesn't parse | Fix the syntax error |
| TACTIQL2009 | The TypeScript checker failed or stopped answering | Run the command again, then report it with the message. For a slow one, raise [`TACTIQL_CHECKER_TIMEOUT`](cli.md#when-the-type-checker-hangs) |

---

Next: [Examples](examples.md) · [All guides](README.md)
