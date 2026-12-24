# Definitions, preloading and signals

Run a query from code that isn't a component: preload a page on hover, fetch in a route loader,
export data from a script, or hold a result in signals.

On this page:

- [Queries outside components](#queries-outside-components): `defineQuery()`, `connect()` and the
  `api`
- [The same object again, by its key](#the-same-object-again-by-its-key): load more of an object on
  demand
- [Operation directives](#operation-directives), such as Shopify's `@inContext`
- [Queries as signals](#queries-as-signals)
- [Sign-in and sign-out](#sign-in-and-sign-out-connectsignal)

## Queries outside components

Declare the query at the top of a module with `defineQuery()`. Its callback takes the query root and
at most one argument. Components and other code then run it by name.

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

`api.preload` starts the request on hover. When the page opens, `startQuery(todo, id)` uses that
result, or waits for the request that is on its way.

```graphql
query queries_todoQuery($id: ID!) {
  todo_ddac779b: todo(id: $id) {
    author {
      id
      name
    }
    id
    text
  }
}
```

A definition is one query, and it fetches what **all** its readers read. If a script reads every
comment of a todo, each `TodoPage` fetches them too. Give readers with very different needs their
own definitions.

### What the callback may read

It may read the query root, its argument, module constants and `const` locals made from them
(TACTIQL1092). Pass state, signals and store values as the argument. For several values, use one
object:

```ts fragment
defineQuery((query, { status = null, page = 0 }: Filter = {}) => query.todos({ status, limit: 10, offset: page * 10 }));
```

The callback returns a field, or several in an object or a tuple. When a condition on the argument
excludes every field, nothing is sent, as in [Not running a query](queries.md#not-running-a-query).

### The `api`

`connect(client)` gives you the functions below. In a component, use `connect(useClient())`. You can
also pass options, and it makes the client: `connect({ url: '/graphql' })`.

| `api.` | What it does |
| --- | --- |
| `preload(definition, arg, { signal }?)` | Starts the request unless the cache has the data. Resolves when it is in, and never rejects unless `signal` aborts |
| `fetch(definition, arg, options?)` | Returns the result, from the network by default. Rejects with `CombinedError` on any GraphQL error |
| `query((query) => ..., options?)` | Runs a one-off query written in the call. Its options are those of `fetch` |
| `pages(definition, arg, options?)` | Yields the pages of a [feed definition](pagination.md#a-list-defined-outside-components-definepages) to `for await` |
| `watch(definition, arg, listener)` | Calls the listener with `{ data, loading, error }` on every change. Returns `stop`; `stop.update(arg)` runs it with a new argument |
| `mutation.field(args, options?)` | Runs a mutation, with the options of [`startMutation()`](mutations.md#what-a-mutation-call-takes-and-returns) |
| `subscription.field(args)` | Yields events to `for await`. Leaving the loop unsubscribes |
| `live(definition, arg, options?)` | Holds the result in signals. See [Queries as signals](#queries-as-signals) |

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

Call these on the object. `const { fetch } = api` is an error (TACTIQL1120), because the compiler
finds the readers of a definition by those calls.

In a Worker or a script without React, set `runtime: '@tactiql/runtime'` in the config. The
generated module then has definitions and `connect` without the hooks
([`examples/worker`](../../examples/worker/README.md)).

### Preload in a route loader

Start the preload and return, without `await`:

```ts fragment
void api.preload(todo, params.id);
```

The page then renders at once and waits on the request already in flight. If you await the preload,
the navigation waits for the data.

- The render must pass an equal argument, or it sends a second request. Development warns about
  that. Compute the argument once, from the route, for both.
- A preload counts for 30 seconds. A later render follows its own [request
  policy](queries.md#request-policies).
- If the preload failed, the render asks again.

### Details

**Cancelling.** `preload`, `fetch`, `pages` and `query` take an `AbortSignal` as `signal`. When it
aborts, the promise rejects at once, and the request is aborted if nothing else reads it. A mutation
can't be cancelled once sent.

**Sending data on.** `JSON.stringify(todos)` and `Response.json(todos)` are errors (TACTIQL1351),
because the query has only the fields your code reads by name. Name them:
`JSON.stringify(todos.map((t) => ({ id: t.id, text: t.text })))`. For `postMessage` and
`console.log` you get a warning when nothing reads a field (TACTIQL1096).

**Duplicates.** Two definitions that send the same request and read the same fields get a warning
(TACTIQL1094).

**Values captured by `api.query`** are copied when you call it, so changing them later doesn't
affect a request in flight. If you hand a whole object to a function inside the callback, read what
an argument needs into a `const` first.

## The same object again, by its key

A component that gets an object can load more of it in a request of its own. Call
`startQuery(todo)`. Use this for a part of a page that is shown on demand.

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

`Selected` fetches the key and `text`. The author's name comes with a second request when `Details`
mounts:

```graphql
query DetailsQuery($id: ID!, $keyed: Boolean!) {
  node_ddac779b: node(id: $id) @include(if: $keyed) {
    id
    ... on Todo {
      author {
        id
        name
      }
    }
  }
}

query SelectedQuery($id: ID!) {
  todo_ddac779b: todo(id: $id) {
    id
    ...Details_todo
  }
}

fragment Details_todo on Todo {
  id
  text
}
```

**Avoid it in every row of a list.** Without a condition, that is one request per row, and
`tactiql check` notes it (TACTIQL1349). Read `todo` itself there, and its fields come with the list.
Behind a condition, such as `{open && <Details todo={todo} />}`, only the open rows ask.

**The type needs a way to be fetched.** It implements `Node`, or the config's `refetch` names a
Query field for it, as in [How later pages find the
parent](pagination.md#how-later-pages-find-the-parent). Otherwise you get TACTIQL1348, with the
config line when a field fits.

A few more rules:

- It is a hook. Call it in a component or a hook, not in a list callback (TACTIQL1348).
- It takes the usual [options](queries.md#query-options), and `refetch(more)` refreshes that request
  alone.
- Two components with the same object share one request.
- `keepPrevious` keeps old data of the same object only. For another object the component suspends.
- For an object an optimistic insert added, it waits until the mutation returns the real key.
- With Graphcache, inserting a todo makes every row's own query run again. An updater for the
  mutation, even an empty one, prevents that: `updates: { Mutation: { addTodo: () => {} } }`.
- In Next.js, rows under a server component's list are asked while the HTML renders, and once per
  row in the browser after a soft navigation.

## Operation directives

Some schemas have a directive for the whole operation. Shopify's `@inContext(country:, language:)`
sets the prices and the language of every field. Name it in the config, with the arguments you send:

```ts
// tactiql.config.ts
import { defineConfig } from '@tactiql/compiler';

export default defineConfig({
  schema: 'schema.graphql',
  operationDirectives: { inContext: ['language'] },
});
```

Every operation then carries the directive. Set the values in `connect`, change them with
`api.setDirectives()`, or give one call its own:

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

| Where | What it changes |
| --- | --- |
| `connect({ url, directives })` | The values for every operation |
| `api.setDirectives(values)` | Replaces them. Everything on screen that uses them is asked again |
| The `directives` option of a call | That call only. Arguments it leaves out stay the api's |

The same query in two languages is two requests, and each reader gets its own result. Data that a
call fetched with its own values keeps them: `startQuery(todo)` on it and later pages of its lists
use the same values.

**Let `connect` make the client** if values can change. On a urql `Client` you made yourself,
`api.setDirectives()` and a call's own `directives` throw. You can still pass your own exchanges:

```ts fragment
connect({ url, exchanges: [cacheExchange, fetchExchange], directives: { inContext: { language: 'EN' } } });
```

**With Graphcache**, the normalized cache holds only results for the values given to `connect`.
Results in other values are cached per request. A mutation in one set of values asks the readers in
the others again.

**With server rendering**, `<Hydrate>` needs to know the values: pass `directives`, or
`directives={false}` for none. See [Directive values from a
cookie](server.md#directive-values-from-a-cookie).

## Queries as signals

Set `signals: true` in the config, and `api.live(definition, arg)` holds a result in read-only
signals that any module can read. `tactiql init` sets this when a `@preact/signals` package is
installed.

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

The request starts when a component or an effect first reads a signal, and is shared by all readers.
When the last reader goes away the query stops. With React, use the `@preact/signals-react` Babel
transform or `useSignals()`, so that components re-render.

| Member | What it holds |
| --- | --- |
| `data` | The result, `undefined` until the first load is in |
| `loading` | `true` while any request for the data is running |
| `error` | The error of a failed load. When a refresh fails, `data` stays |
| `dispose()` | Stops the live query for good |

`api.live` takes `requestPolicy`, `partial`, `keepPrevious` and `context` as options.
`refetch(current)`, `isStale(current)`, `isRefreshing(current)` and `errorsOf(current)` work as they
do for [`startQuery()`](queries.md#query-options).

### Arguments that change

Pass the signal itself, as `selectedId` above. When it changes, the query runs with the new value,
and `data` is `undefined` until the answer is in. With `keepPrevious: true` the old data stays.

- `selectedId.value` would be read only once (TACTIQL1146). Derive a value with
  `computed(() => ...)`.
- Readers can use signals too, as in `todo.comments({ first: size.value })`. While the new answer
  loads, read such a field with `?.`.
- A value that isn't a signal, such as `config.locale`, is not followed. Make it a signal, or call
  `refetch(current)` after a change.
- An argument can't come from the query's own data (TACTIQL1149). Make a second definition that
  follows the first: `api.live(comments, computed(() => current.data.value?.tags.length))`.

### Where to keep a live query

Declare it in a module-level `const` (TACTIQL1145), and import it where you read it. You can pass
`current.data.value` or `current.data` to a component, provide it in a context, or derive from it
with `computed()`. Putting it in another object, a class field or a package's function is an error
(TACTIQL1148).

On a server, where each request has its own client, run the definition there instead with
`api.fetch()` or `startQuery()`.

### A feed as signals

A [feed definition](pagination.md#a-list-defined-outside-components-definepages) works the same way.
It has `pages`, `hasMore`, `loading` and `error` as signals, with `loadMore()`, `retry()` and
`dispose()`.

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

`pages` is empty until the first page is in. `loading` is `true` for the first page and for
`loadMore()`. A new argument starts again at page one. `refetch(shown)` reloads the loaded pages.

### Details

**Reading without subscribing.** `.peek()`, and a `computed` that nobody watches, read what the
cache has and start no request.

**Server rendering.** `await api.preload(todo, id)` before you render. The first read then has the
data.

**Hot reload.** When you edit a module with a live query, the old query is disposed. A module-level
effect in a module that Vite does not run again keeps the old, stopped one. Accept the update there
with `import.meta.hot.accept()`, or reload the page.

**Tests.** `mockLive(shown, [page])` puts data into a live query. See [Testing](testing.md#testing).

### Sign-in and sign-out: `connect(signal)`

Each account needs its own client, so that nobody sees the last user's data. Put the client in a
signal and give `connect()` that signal. The api follows it.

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

At sign-in, set `token` and `sessionId` together in a `batch`. The session id is a non-secret id for
this session. Used as the Provider's `key`, it also resets component state, such as unsaved drafts.
Never put the token in the key. The [session example](../../examples/session/README.md) runs this
with Preact. In React, use the `@preact/signals-react` Babel transform.

When the client changes:

| | What happens |
| --- | --- |
| Live queries and `api.watch` | The old data is gone at once, also with `keepPrevious`. The new client's loads |
| `fetch` and `query` on their way | Reject with an `AbortError` |
| Subscriptions | End |
| A mutation on its way | Finishes on the old client. Code after your `await` may run in the next session |
| Calls while signed out (`null`) | `preload` resolves without sending. The others reject |

Rules to follow:

- **Pass the signal, not its value.** `connect(session.value)` at the top of a module keeps the
  first client forever (TACTIQL1245).
- **Don't make a new client to refresh a token.** A new client drops all data. Refresh inside the
  client with urql's auth exchange, among the `exchanges` you give `connect`:

  ```ts fragment
  connect({ url, exchanges: [cacheExchange, authExchange(async (utils) => ({ addAuthToOperation, didAuthError: (error) => error.response?.status === 401, refreshAuth })), fetchExchange] }).client;
  ```

- **Make the clients with `connect(options)`** if you use `<Hydrate>`, and give them `session`. A
  urql `new Client` throws under `<Hydrate>`. Without `session`, what the server renders after a
  switch is not restored, and the browser asks again.
- **Don't use this on a server.** Make a client per request there (TACTIQL1186). See [Signed-in
  apps](server.md#signed-in-apps).

`api.client` is the current client, or `null`.

---

Next: [Parts that come later](later.md) · [All guides](README.md)
