# Definitions, preloading and signals

Definitions, `connect`, preloading, reading an object by its key, operation directives, and queries held as signals.

## Queries outside components

A query that something outside a component needs (a route loader, a hover handler, a
Worker, a script) is a definition: a module-level const made with `defineQuery()`. Its
callback takes the query root and at most one argument, and returns what to read:

```tsx
// src/queries.ts
import { defineQuery } from './graphql';

export const todo = defineQuery((query, id: string) => query.todo({ id }));

// src/TodoLink.tsx
import { useClient } from 'urql';
import { connect } from './graphql';
import { todo } from './queries';

export function TodoLink({ id, onOpen }: { id: string; onOpen: (id: string) => void }) {
  const api = connect(useClient());
  // Hovering starts the request; the click usually finds the data in the cache.
  return <button onMouseEnter={() => void api.preload(todo, id)} onClick={() => onOpen(id)}>Open</button>;
}

// src/TodoPage.tsx
import { startQuery } from './graphql';
import { todo } from './queries';

export function TodoPage({ id }: { id: string }) {
  const data = startQuery(todo, id);
  return data ? <h1>{data.text} by {data.author.name}</h1> : <p>Not found</p>;
}
```

```graphql
query queries_todoQuery($id: ID!) {
  todo_ddac779b: todo(id: $id) { author { id name } id text }
}
```

- The definition is one operation, named after the binding. What every reader reads is
  in it, wherever they are: a component that renders `startQuery(todo, id)`, a hook that
  returns it, `await api.fetch(todo, id)`, an `api.watch()` listener. `tactiql print` lists
  them (`merges TodoPage_todo ... what it reads from the definition todo`), and a fragment
  spread on the data is included as usual.
- The callback may read only the query root, its argument, module constants (and members
  of one its module never writes, `page.limit`; also read through a namespace import, a
  `static` of a module-level class or a member of a default export, as in [Values every query
  can compute](queries.md#values-every-query-can-compute)) and `const` locals computed from them:
  state, signals and stores (an object its module writes) become the argument. Several
  values are one object, defaults included: `(query, { status = null, page = 0 }: Filter = {}) => ...`.
  It compiles to plain data: the operation and a function computing the variables from
  the argument, defaults evaluated once per run. So every way of running it sends the
  same document with the same variables, and a preload and a render have the same cache
  key. It returns what it reads: a field, a scalar, or several in an object, a tuple or
  `todos.map((todo) => ({ todo }))`, and readers' reads of them are in the operation.
- `connect(client)` returns the same object for the same client: in a component,
  `connect(useClient())` with urql's `useClient`. With `runtime: '@tactiql/runtime'` in the
  config the generated module has definitions and `connect` without the hooks, for a
  Worker or a server (see `examples/worker`). With `/react` or `/preact`, compiled code
  imports `connect` from `@tactiql/runtime` itself, so a module of definitions, or one that
  only runs them, loads no view library where it is imported.
- A definition whose root reads are all excluded for an argument
  (`(query, signedIn: boolean) => (signedIn ? query.viewer : null)` with `false`) sends
  nothing, as in [Not running a query](queries.md#not-running-a-query): its callback reads the empty
  root, so `startQuery(definition, arg)` and `await api.fetch(definition, arg)` give what
  it returns then (`null` here), `api.preload` resolves at once and `api.watch` calls the
  listener with that alone: no loading state before it.
- Call the methods on the object: `api.fetch(todo, id)`. A method taken off it
  (`const { fetch } = api`, `const fetch = api['fetch']`, `api.watch` passed as a value) is
  an error (TACTIQL1120): the compiler finds a definition's readers by those calls.
  `api['fetch'](todo, id)`, called where it is written, is the same call.

| `api.` | |
| --- | --- |
| `preload(definition, arg, { signal }?)` | for a feed definition, its first page (see [`definePages()`](pagination.md#a-list-defined-outside-components-definepages)). Starts the request unless the cache has it (from the network, whatever the client's default policy); resolves when it is in (on a server whose api streams, a query in parts with its first part: see [`<Later>` on the server](later.md#what-later-does-while-the-page-runs)), and rejects only when `signal` aborts. The first render of that request on that client within 30 seconds uses it, whatever its policy (with `network-only` or `cache-and-network`, the call's or the client's, it reads the cache); a later render, or one on another client, follows its policy. After a failure, or partial data with errors, the render asks again and follows the first-load rule ([Errors](queries.md#errors)); a render that started while the preload was still on its way shares that request, and its failure. `retry` of a `QueryBoundary` asks again either way. When the definition's default throws, nothing is sent and it resolves: the render throws the error. Throws while rendering, in development |
| `fetch(definition, arg, options?)` | the definition's result (`network-only` unless `requestPolicy` says otherwise: the answer to a request sent after this client's last mutation as of the call, not one urql shares from before it); rejects with `CombinedError` on any GraphQL error, partial data included (there is no `partial` here), with the error of a default that throws, and with `signal`'s reason when it aborts. On a server whose api streams, a query in parts answers with its first part, and the objects get each part when it comes (see [`<Later>` on the server](later.md#what-later-does-while-the-page-runs)) |
| `pages(definition, arg, options?)` | a feed definition's pages, read with `for await`: one request per page as the loop asks for it (`network-only` unless `requestPolicy` says otherwise), until the second function returns `null`; leaving the loop requests nothing more, and a failed page rejects as `fetch` does |
| `watch(definition, arg, listener)` | calls the listener with `{ data, loading, error }` as the result changes (cache updates, optimistic values); returns `stop`, and `stop.update(arg)` runs it with a new argument, keeping `data` until that is in |
| `query((query) => ..., options?)` | an operation of its own per call site, written inline; values it captures are variables, evaluated when it is called, and what it returns is read with that call's values: the properties it reads of an object around it (`settings.limit`, `flags[key]`, `'wide' in flags`, `settings.page?.limit`, and `this.limit`, `this.#limit` or `#limit in this` where the function is an arrow in a method, an accessor or a field of a class or an object literal) are copied at the call, so calls in flight at once each get their own (an argument that is an input object or a list is copied as deep as its input type goes, a type that holds itself included, so changing it while the request is in flight changes neither what is sent nor what the result is read with; an object it uses whole, `Object.keys(flags)`, passed to a function or with a method called on it (`this.#describe()`), is the object itself: a condition on its properties fetches the field regardless, and an argument read from it is an error that says to read it into a `const` before the call) |
| `mutation.field(args, options?)` | as `startMutation()`: optimistic values show in the components mounted on the client |
| `subscription.field(args)` | an async iterable of the events, read with `for await`; leaving the loop unsubscribes |
| `live(definition, arg, options?)` | with `signals: true`: the result as signals `{ data, loading, error }`, see [Queries as signals](#queries-as-signals) |

```ts
// src/report.ts
import type { Client } from '@urql/core';
import { connect, definePages } from './graphql';

export async function openTexts(client: Client): Promise<string[]> {
  const api = connect(client);
  const texts: string[] = [];
  for (let offset = 0; ; offset += 10) {
    const page = await api.query((query) => query.todos({ status: 'OPEN', limit: 10, offset }));
    texts.push(...page.map((todo) => todo.text));
    if (page.length < 10) return texts;
  }
}

// Every page of a connection, each after the cursor of the one before (examples/todos/src/report.ts).
const everyTodo = definePages(
  (query, after: string | null = null) => query.todoPages({ first: 50, after }),
  (page) => (page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null),
);

export async function allTexts(client: Client): Promise<string[]> {
  const texts: string[] = [];
  for await (const page of connect(client).pages(everyTodo)) texts.push(...page.edges.map((edge) => edge.node.text));
  return texts;
}

export async function firstAdded(client: Client): Promise<string> {
  for await (const todo of connect(client).subscription.todoAdded()) return todo.text;
  return '';
}
```

- Cancelling: `preload`, `fetch`, `pages` and `query` take `{ signal }` (an `AbortSignal`; urql's
  `context.fetchOptions.signal` works too). When it aborts, the promise rejects with its
  reason (an `AbortError`) at once and the request is let go: urql tears it down when no
  component or watcher reads it too, which aborts the fetch, and an answer that comes anyway
  reaches nothing of the call. An aborted signal sends nothing. `api.watch` stops with
  `stop()`. Mutations take no signal: urql never tears a mutation down, so its request
  cannot be aborted once sent.
- In a route loader, start the preload and return: `void api.preload(todo, params.id)`.
  Awaiting it holds the navigation until the data is in; without, the page renders at
  once and suspends on the request in flight. The preload is used when the render passes
  an equal argument (key order and `undefined` members do not count); in development, a
  render of the same definition with another argument within 5 seconds of a preload
  nothing used warns that it sends a second request: compute the argument once, from the
  route, for both.
- Data handed whole to `JSON.stringify` or `Response.json` is an error (TACTIQL1351): they
  read every field the object has, and the query has only the fields code reads by name.
  Name the fields: `JSON.stringify(todos.map((t) => ({ id: t.id, text: t.text })))`. Data
  handed to another place that takes anything (`postMessage`, `console.log`) is read there
  at runtime, where the compiler cannot see it: only the fields code reads are fetched.
  When nothing reads a field of it, that is a warning (TACTIQL1096): send the fields you mean.
- Costs: every preload, fetch and render of a definition fetches what all its readers
  read. A script that reads every comment of a todo makes each `TodoPage` fetch them too:
  when readers want very different fields, give them separate definitions. Two definitions
  of the same query are a warning (TACTIQL1094), only where running one in place of the other
  sends the same request and fetches what both readers read: arguments computed alike
  from the same constants (`size` declared in two modules is two values), readers
  that pass one fragment the same arguments, and readers of one that read nothing the
  readers of the other do not (two `node(id)` definitions for a page and a hovercard
  that read different fields are two queries). A component's own `startQuery()` that
  repeats a definition is not detected, so run the definition there instead.

## The same object again, by its key

A component given an object can read it again in a request of its own: `startQuery(todo)`. The
parent's query selects only the key; what is read from the result is asked by that key when the
component mounts, cached, refetched and suspending like any query. Reads of `todo` itself stay in
the parent's query.

```tsx
// src/Details.tsx
import { startQuery, type Todo } from './graphql';

export function Details({ todo }: { todo: Todo }) {
  const more = startQuery(todo); // this todo again, by its key: a request of its own, sent when Details mounts
  return <p>{todo.text} by {more.author.name}</p>;
}

// src/Selected.tsx
import { Details } from './Details';
import { startQuery } from './graphql';

export function Selected({ id }: { id: string }) {
  const todo = startQuery().todo({ id });
  return todo && <Details todo={todo} />;
}
```

```graphql
query DetailsQuery($id: ID!, $keyed: Boolean!) {
  node_ddac779b: node(id: $id) @include(if: $keyed) { id ... on Todo { author { id name } } }
}
query SelectedQuery($id: ID!) { todo_ddac779b: todo(id: $id) { id ...Details_todo } }
fragment Details_todo on Todo { id text }
```

- The object is asked the way later pages of `startPages(board, ...)` are: `node(id:)` when the
  type implements Node, else the Query field the config's `refetch` names for it (`refetch: {
  Board: 'board' }`). A type with neither is TACTIQL1348, with the config line when a Query field
  fits; a type with no key at all is TACTIQL1348 too: read it from the object itself. A union whose
  every member has the key and implements Node is asked by `node(id:)` with a fragment per member
  (`startQuery(item)`, `item: SearchResult`); a union with a member that cannot be asked so is
  TACTIQL1348, naming that member.
- One request per object shown: two components mounted with the same object share it. Behind a
  guard (`{todo.done && <Details todo={todo} />}`, even on query data) a row asks only when it
  shows the part: this is the way to fetch a part only where it is shown. In every row of a list with no guard it is a request per row: `tactiql check`
  notes it (TACTIQL1349, on the element that renders the component, also when a hook of it does the
  read, and for a definition's list rendered where `api.fetch(definition)` gives it, as a server
  component's rows), and the operations snapshot and `tactiql diff` say it on the operation (`# asked once per
  item of todos that renders Details`; `asked 2 times (todo, todo.parent) per item of todos` when
  a row hands it two different objects). Reading `todo` itself asks it with the list, in one
  request. Under a server component's list the rows' requests are the HTML pass's, and the
  browser's again after a soft navigation: a navigation's payload holds only what server
  components asked, and no HTML pass runs for it.
- `startQuery(todo)` is a hook: in a callback of a list it is TACTIQL1348; render each item with a
  component of its own. A hook of the project may call it. `startQuery(todo, { requestPolicy })`
  takes the options of any query, and `refetch(more)`, `errorsOf(more)` and `isStale(more)` are
  those of the component's own query. The object may come from either side of `??` or `?:`,
  in parentheses or with `!` (`startQuery(primary ?? secondary)`). The compiled call evaluates it
  once, as written, the options after it: its key is read off that value (`startQuery(holder.todo)`
  runs a getter once).
- `startQuery(todo, { keepPrevious: true })` keeps the previous data of the same object only.
  Handed another object, the component suspends until that one is in (or shows what the cache
  has of it), as without the option: one object's data never shows under another.
- While `todo` is an optimistic object not yet on the server (its key from `temporaryId()`),
  nothing is sent and the component suspends until the mutation's answer gives it its key; it
  waits on the mutation, not on a timer. When the mutation fails, the optimistic object goes away
  and the component with it; a component unmounted before then asks nothing. A mutation whose
  result is this todo updates both queries, as it does any query holding it. Once the insert
  settles, Graphcache (9.0.3) asks every row's query again, one request per row shown: the
  result is a todo it has not seen, and it drops every other todo it holds. A todo the list
  showed only while the insert was on its way counts as not seen too (an upstream hole), so the
  new row asks once more as well. An updater for the mutation, even an empty one
  (`updates: { Mutation: { addTodo: () => {} } }`), keeps them all; tactiql's own refetch rule still
  asks the list. urql's document cache asks nothing more.
- In Next.js, rows that a server component's list hands to a client component calling
  `startQuery(todo)` are asked by the HTML pass, one request per row, all at once. The browser
  hydrates them without a request; after a soft navigation it asks once per row, since the
  navigation's payload has the list but not what the HTML pass asked. Reading `todo` itself in
  the row fetches it with the list (see `examples/next`).
- More, for coding agents: `tactiql agents again`.

## Operation directives

Some schemas declare a directive that applies to a whole operation and changes what every field
of it answers: Shopify's `@inContext(country:, language:)` prices products in a country and
translates them. Name it in the config, with the arguments to send:

```ts
// tactiql.config.ts
import { defineConfig } from '@tactiql/compiler';

export default defineConfig({
  schema: 'schema.graphql',
  operationDirectives: { inContext: ['language'] },
});
```

Every operation of the kinds the schema declares the directive on carries it, each argument a
variable: `query PreviewQuery(..., $inContext_language: LanguageCode) @inContext(language: $inContext_language) { ... }`
(`tactiql print` names where each value comes from). The values come from `connect`, and a
call can give its own:

```tsx
// src/api.ts
import { connect } from './graphql';

// Every operation is sent in English unless its call says otherwise.
export const api = connect({ url: '/graphql', directives: { inContext: { language: 'EN' } } });

// src/LanguagePicker.tsx
import { api } from './api';

export function LanguagePicker() {
  // From now on every operation is sent in the language picked: what is on screen asks again.
  return (
    <select onChange={(event) => api.setDirectives({ inContext: { language: event.currentTarget.value === 'FR' ? 'FR' : 'EN' } })}>
      <option value="EN">English</option>
      <option value="FR">Français</option>
    </select>
  );
}

// src/Preview.tsx
import { startQuery, type Todo } from './graphql';

function Author({ todo }: { todo: Todo }) {
  const more = startQuery(todo); // asked in French, as the todo it was given was
  return <span>{more.author.name}</span>;
}

export function Preview({ id }: { id: string }) {
  // This call's own language: its request and its result are its own, beside the English ones.
  const todo = startQuery({ directives: { inContext: { language: 'FR' } } }).todo({ id });
  return todo && <p>{todo.text} <Author todo={todo} /></p>;
}
```

- **A call's own values.** `startQuery`, `startPages`, `api.fetch`, `api.preload`, `api.pages`,
  `api.live`, mutations and subscriptions take a `directives` option: each argument it gives is
  sent in place of the api's, the others stay the api's. The same query in two languages is two
  requests, and each reader gets the result in its own.
- **`api.setDirectives(values)`** replaces all the api's values. Every query, feed, live query
  and `api.watch` that uses them asks again (the request log's reason is `directives`, see
  [Why did it fetch?](testing.md#why-did-it-fetch)), and a component suspended for the old values renders with the new ones. Setting the
  same values again asks nothing. The arguments a call gave of its own stay its own.
- **Reads under data.** Data a call fetched with its own `directives` keeps them: reading one of
  its objects again by its key (`startQuery(todo)`) and the later pages of a list that belongs to
  it are asked with those values, unless that call gives its own. Data fetched with the api's
  values follows the api's: after `setDirectives()`, reads under it ask in the new values.
- **Under a normalized cache** (Graphcache), the store holds the results of the values given to
  `connect` only: it keeps one record per object and cannot tell an English title from a French
  one. An operation in other values (a call's own, or every operation after `setDirectives()`
  to other values) goes past it: it neither reads from the store nor writes into it, and its
  results are kept per request, as urql's document cache keeps them. A mutation's answer on
  one side asks again the readers on the other side that show one of the types it returned.
  Graphcache's own config (`updates`, `optimistic`, offline storage) acts on the values given to
  `connect` only. Back in those values after a mutation in others, a reader may show the store's
  older record until its one request answers.
- **A client the app made.** `connect(client, { directives })` with a urql `Client` the app made
  sends the values given. TactiQL can keep results in other values apart only in a client it
  makes, so on such a client `api.setDirectives()` and a call's own `directives` throw. Let
  `connect` make the client from options instead, with the app's own exchanges:
  `connect({ url, exchanges: [cacheExchange, fetchExchange], directives: { inContext: { language: 'EN' } } })`.
- **Server rendering.** `<Hydrate api={api}>` then requires `directives`: what the browser's
  client sends, read where both sides know it (a cookie, the URL), or `directives={false}` for
  none ([Server components](server.md#server-components); from a cookie:
  [Directive values from a cookie](server.md#directive-values-from-a-cookie)).

## Queries as signals

With `signals: true` in the config (`tactiql init` sets it when `@preact/signals`,
`@preact/signals-react` or `@preact/signals-core` is installed), `connect(client)` also has
`live(definition, arg?, options?)`: a definition's result as read-only signals of
`@preact/signals-core` that any module can read. Nothing is sent until something reads them.

```tsx
// src/client.ts
import { Client, cacheExchange, fetchExchange } from 'urql';
export const client = new Client({ url: '/graphql', exchanges: [cacheExchange, fetchExchange] });

// src/queries.ts
import { signal } from '@preact/signals-core';
import { client } from './client';
import { connect, defineQuery } from './graphql';

export const todo = defineQuery((query, id: string) => query.todo({ id }));
export const selectedId = signal('1');
/** The selected todo: every module that reads it adds what it reads to `todo`'s operation. */
export const current = connect(client).live(todo, selectedId);

// src/TodoTitle.tsx
import { current } from './queries';

export function TodoTitle() {
  if (current.loading.value) return <p>Loading</p>;
  if (current.error.value) return <p>The todo could not load.</p>;
  return <h1>{current.data.value?.text} by {current.data.value?.author.name}</h1>;
}
```

```graphql
query queries_todoQuery($id: ID!) { todo_ddac779b: todo(id: $id) { author { id name } id text } }
```

- `data`, `loading` and `error` are signals, changed together in one `batch`, and
  `dispose()` stops the live query for good (the signals keep what they show, `loading`
  false). They follow the rules of
  [Errors](queries.md#errors): on the first load `data` is `undefined` and `loading` is `true`; a first
  load that fails, or answers with GraphQL errors, sets `error` and leaves `data`
  `undefined`, unless `{ partial: true }` (then `errorsOf(current.data.value)` lists them); a
  refresh that fails keeps `data` and sets `error`. Mutation results, subscription events
  and optimistic values show in `data` as they do on screen.
- The argument is a value or a signal (`signal()`, `computed()`): when the signal changes the
  definition runs with the new value, `data` is `undefined` and `loading` `true` until it is
  in, or with `{ keepPrevious: true }` the previous data stays, with `isStale(data)` true. An
  answer for an earlier value is dropped. Pass the signal itself, not `selectedId.value`
  (read once, when the module loads: TACTIQL1146); derive one with `computed(() => ...)`. A
  definition whose reads are all excluded for an argument sends nothing and is not loading:
  `data` is what its callback returns on the empty root, with that argument (another such
  argument gives what the callback returns for it).
- Readers may read a field with an argument or under a condition that reads any signal
  (`todo.comments({ first: size.value })`, `details.value && todo.author?.name`), or pass a
  signal's value to a function that does (`firstComments(todo, size.value + 1)`): the live
  query computes every variable of its operation where it runs and follows the signals they
  read as it follows the argument. When one changes it runs again, once per batch, and an
  answer for the old variables is dropped. Meanwhile the argument's data stays, with
  `loading` true and `isStale(current)` true; a field only the new variables select reads
  `undefined` until the answer is in, so read it with `?.` (or check `isStale`).
- A condition on the live query's own `loading`, `error` or `data` selects the field
  whatever it says. A field argument computed from its own data is an error (TACTIQL1149):
  a query cannot depend on its own result. Make a second definition that follows the first,
  `api.live(comments, computed(() => current.data.value?.tags.length))`.
- A value that is not a signal (a property of a module-level object, `config.locale`) is
  read each time the live query runs, but a change of it is not followed: make it a signal,
  or call `refetch(current)` after changing it. A condition on a reader component's own
  props or state is no variable: the field is fetched whatever it says.
- Lazy and shared: the request starts when the first effect, component or `computed` that
  is watched reads a signal, and the live query stops a microtask after the last one goes
  (so StrictMode's second mount, or a component replacing another, keeps it). `.peek()`
  and a `computed` nobody watches read without starting anything: they read what the cache
  has for the argument and variables now (with nothing there, no data and `loading` true,
  or with `keepPrevious` the previous data, stale), and such a `computed` reads again when
  the argument or a signal of the variables changes. However many read it,
  there is one request. With the data in the cache, the first value is there at once, not
  loading, and a read nobody watches sees what another request (`api.fetch()`, a component)
  put in the cache since; `api.preload(definition, arg)` (finished or in flight) is used by the first live
  read as by the first render. `refetch(current)` asks the network again: it resolves when the
  answer is in and rejects when it fails. A request of the same data on its way is shared, as
  by `refetch(query)` ([Refetching](queries.md#refetching)). What it learns shows in the signals whether or
  not anything subscribes: a failure sets `error` and keeps the data (data with errors shows,
  with `partial`), until an answer without errors. One request is one result: every live
  query of the same request on the client shows that failure too, watched or not, as does a
  first load that failed elsewhere (`api.fetch()`, a component). Its request goes with the live query: one
  made while something subscribes is let go of when the last subscriber leaves, one made
  while nothing does by `dispose()` (which lets go of both); the promise then rejects with an
  `AbortError`, and urql aborts the fetch when nothing else reads it. `refetch`, `errorsOf`, `isStale` and
  `isRefreshing` also take `current.data.value`.
- `loading` is `true` while anything is on its way for the data: a first load, new
  variables, a refetch, a poll's request. `isRefreshing(current.data.value)` is `true` only
  while the data shown is asked again for the same variables, not by a poll, as for
  `startQuery()` ([Keeping data on screen](queries.md#keeping-data-on-screen)).
- Options: `requestPolicy`, `partial`, `keepPrevious` and `context`, as for `startQuery()`.
- The compiler follows the live query wherever it is read: `current.data.value?.text` and
  `.peek()`, destructured (`const { data } = current`), in components, hooks, effects,
  functions, `computed()` and `useComputed()` of any module that imports it (also through a
  re-export, or a module-level `computed()` of another module), through module-level
  aliases read in other modules (`export const data = current.data`, `export const { data }
  = current`, a `computed()` that maps the data, `export { queries }` of a namespace import),
  handed to a component as the data (`current.data.value`) or its signal (`current.data`,
  typed `ReadonlySignal<Todo | null | undefined>` when the definition's field is nullable),
  and given as the value of a context of the project. It must be a module-level `const`
  (TACTIQL1145): with a client per request (a server), run the definition there instead
  (`api.fetch()`, `startQuery()`). Where it goes out of sight (an object, a `let`, a class
  field, a package's function, a computed key) it is an error that names the hop
  (TACTIQL1148): hand on only what is needed,
  `computed(() => ({ name: current.data.value?.author.name }))`.
- React components need `@preact/signals-react` to re-render on a signal they read: its
  Babel transform, or `useSignals()` at the top of the component. A server render does not
  subscribe: `await api.preload(todo, id)` before rendering, and the first read has the
  data. Preact's `@preact/signals` needs nothing.
- Costs: as for any definition, every run fetches what every reader reads. A live query
  lives as long as its module; what it has fetched stays in urql's cache.
- Hot updates (the Vite plugin in `serve`): a module that runs again (it was edited, or what
  it imports was: the definition's module changes when a reader does) disposes the live
  queries and feeds of its previous run, and a module that leaves the graph disposes its
  own. Modules the update runs again, up to the one that accepts it (a component with Fast
  Refresh), read the new ones. A module-level effect of a module it does not run again still
  reads the old one: the data it last had, `loading` false, nothing requested any more. Make
  that module accept the update too (`import.meta.hot.accept()`, with
  `import.meta.hot.dispose(stop)` for the effect), or reload the page.

A feed definition ([`definePages()`](pagination.md#a-list-defined-outside-components-definepages)) as
signals is a live feed: `pages`, `hasMore`, `loading` and `error`, with `loadMore()`,
`retry()` and `dispose()`.

```tsx
// src/liveFeeds.ts
import { computed, signal } from '@preact/signals-core';
import { client } from './client';
import { connect, definePages, type Status } from './graphql';

export const todoPages = definePages(
  (query, offset = 0, filter: { status: Status } = { status: 'OPEN' }) => query.todos({ status: filter.status, limit: 10, offset }),
  (page, offset) => (page.length === 10 ? offset + 10 : null),
);
export const status = signal<Status>('OPEN');
/** The todos of the status chosen, page by page: a new status starts again at page one. */
export const shown = connect(client).live(todoPages, computed(() => ({ status: status.value })));

// src/TodoPages.tsx
import { startMutation, temporaryId } from './graphql';
import { shown } from './liveFeeds';

export function TodoPages() {
  const mutation = startMutation();
  const add = (text: string) => mutation.addTodo({ text }, { insert: { into: shown, value: { id: temporaryId(), text } } });
  return (
    <section>
      <ul>
        {shown.pages.value.flat().map((todo) => (
          <li key={todo.id}>
            {todo.text} <button onClick={() => mutation.deleteTodo({ id: todo.id }, { remove: { from: shown, value: todo } })}>Delete</button>
          </li>
        ))}
      </ul>
      <button onClick={() => add('Another one')}>Add</button>
      {shown.hasMore.value && <button onClick={() => void shown.loadMore()}>More</button>}
      {shown.error.value && <button onClick={() => void shown.retry()}>Retry</button>}
    </section>
  );
}
```

- It runs the same chain of pages as `startPages()`: `loadMore()` (one promise while a page
  loads), `refetch(shown)` (every loaded page again, the list kept until they are in),
  `error` with `during` and `retry()`, `insert: { into: shown }` and `remove: { from: shown }`.
  `pages` is empty until the first page is in.
- Lazy and shared as a live query: the first subscriber starts page one (from the cache or a
  preload when there), and the last one leaving stops it a microtask later; the pages it
  showed stay readable, and the next subscriber starts again at page one. A read nobody
  watches starts nothing. A new argument, client or variable starts again at page one;
  with `{ keepPrevious: true }` the previous pages stay meanwhile, with `isStale(shown)` true.
- `loading` is `true` while page one or a page `loadMore()` asked for is on its way.
  `isRefreshing(shown)` is `true` while a page the list shows is asked again (`refetch(shown)`,
  a mutation), not by a poll. The feed has no field for it, but the call is read as a signal: a component, an
  effect or a `computed` that calls it follows it.
- The compiler follows `shown.pages.value` as it follows a live query's `data.value`, under
  the same rules and errors (TACTIQL1145 to TACTIQL1148). `mockLive(shown, [page])` puts pages
  in it for a test.

### Sign-in and sign-out: `connect(signal)`

A browser session's client changes: none before sign-in, one per account after. Make the
client a signal of the token and give `connect()` the signal itself; the api follows it.

Set the token and a new, non-secret session id together in a `batch` at sign-in.
Changing clients starts the queries over. Changing the Provider's `key` also
resets component state, including unsaved drafts and validation messages.
Keep the token out of the key. The [session example](../../examples/session/README.md)
uses a counter for its local key. The React components below use the
`@preact/signals-react` Babel transform.

```tsx
// src/session.ts
import { computed, signal } from '@preact/signals-core';
import { connect, defineQuery } from './graphql';

export const token = signal<string | null>(null);
/** The session's opaque id, set with the token at sign-in: the same one the server's api names. */
export const sessionId = signal<string | undefined>(undefined);
/**
 * A client per token: a new account starts with an empty cache. Made by connect(options),
 * so that <Hydrate> can restore what the server sent into it, for this session only.
 */
export const session = computed(() =>
  token.value
    ? connect({ url: '/graphql', session: sessionId.value, fetchOptions: { headers: { authorization: `Bearer ${token.value}` } } }).client
    : null,
);
export const api = connect(session);
export const viewer = defineQuery((query) => query.viewer);
export const me = api.live(viewer);

// src/App.tsx
import { Provider } from '@tactiql/runtime/react';
import { me, session, sessionId } from './session';

function Profile() {
  return <p>{me.data.value?.name}</p>;
}

/** Components run on the same client: the Provider gets the signal's value. */
export function App() {
  const client = session.value;
  return client ? <Provider key={sessionId.value} value={client}><Profile /></Provider> : <p>Signed out</p>;
}
```

- A change of the signal shows nothing of the last client, in the same `batch` and before
  anything reads it: `data` and `error` are `undefined`, not stale, with no optimistic
  value of the last client; `loading` is `true` when there is a client and something reads
  the live query, `false` for `null` (nothing is sent). Not with `keepPrevious`, not through
  `.peek()` or a `computed` read in that batch, and not from a late answer for the old client.
  A live query nobody observes stays lazy and reads the new client's cache.
- `live` and `watch` follow the client (a watch's listener hears `{ data: undefined, loading }`).
  `fetch`, `query`, `preload`, mutations and subscriptions use the client current when called;
  while it is `null`, `preload` resolves without sending and the others reject: nothing waits
  for the next client. A `fetch` or `query` on its way at a change rejects with an
  `AbortError`, and a subscription ends with it: its stream closes at the change, what it
  received that nobody read yet is dropped, and its next read rejects. A mutation on its way settles on its own
  client: code after `await` may run in the next session. A feed's `loadMore()` on its way (a
  component's, under the Provider of the signal's value) resolves at the change, without its
  page: the feed starts again from the new client's first page, and the old client's answer
  is never shown.
- `api.client` is the client now, or `null`. The request log says `client` for the first
  request of the new one ([Why did it fetch?](testing.md#why-did-it-fetch)).
- `connect(session.value)` at the top of a module holds the client of that moment for good
  (TACTIQL1245). In development, a component that starts a query on another client of the
  same endpoint than the signal's value warns once; two `connect(signal)`s for two
  endpoints do not.
- A token refreshed for the same account is not a new client: a new client is a new
  account, and everything of the last one is dropped. Keep the client and refresh in it,
  with urql's auth exchange among the options' `exchanges` (a client made by
  `connect(options)`, which `<Hydrate>` can restore into):
  `connect({ url, exchanges: [cacheExchange, authExchange(async (utils) => ({ addAuthToOperation, didAuthError: (error) => error.response?.status === 401, refreshAuth })), fetchExchange] }).client`.
  A request the API refused with 401 is sent again with the new token, and the data on
  screen and in the cache stays.
- A server does not use this: a module the server runs makes a client per request
  (TACTIQL1186), and `<Hydrate>` hands what it fetched to the browser's session. That is
  why the session's clients are made by `connect(options)`: it adds what `<Hydrate>`
  restores through to the client's exchanges, which a urql `new Client` fixes when it is
  made (under `<Hydrate>` one throws, naming this fix). Give them `{ session }` to have
  what the server renders after a switch restored too ([Server components](server.md#server-components)):
  without it, a `<Hydrate>` that mounts under another client than the tab's last `<Hydrate>`
  had restores nothing that names no session, also after routes without one, and its readers
  ask the new client.

Feeds (`startPages()`) as signals come next.

---

Next: [Parts that come later](later.md) · [All guides](README.md)
