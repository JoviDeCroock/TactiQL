# Queries as signals

Hold a query's result in Preact signals that any module can read, and switch accounts by changing
one signal.

On this page:

- [Hold a result in signals](#hold-a-result-in-signals), also
  [with arguments that change](#arguments-that-change)
- [A feed as signals](#a-feed-as-signals)
- [Sign-in and sign-out](#sign-in-and-sign-out-connectsignal)

## Hold a result in signals

Set `signals: true` in the config, and `api.live(definition, arg)` holds a result in read-only
signals that any module can read. `tactiql init` sets this when a `@preact/signals` package is
installed. The samples need `npm install @preact/signals-core`.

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
  const todo = current.data.value;
  if (todo) return <h1>{todo.text} by {todo.author.name}</h1>;
  if (current.loading.value) return <p>Loading</p>;
  return <p>{current.error.value ? 'The todo could not load.' : 'No such todo.'}</p>;
}
```

Test `data` first: during a refresh, and after one that failed, it still holds the todo while
`loading` or `error` is set.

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
do for [`startQuery()`](loading.md#query-options).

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
  (query, offset = 0, filter: { status: Status } = { status: 'OPEN' }) => query.todos({ status: filter.status, limit: 11, offset }),
  // The 11th is not shown: it says that there is a next page.
  (page, offset) => (page.length > 10 ? offset + 10 : null),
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
        {shown.pages.value.flatMap((page) => page.slice(0, 10)).map((todo) => (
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

## Sign-in and sign-out: `connect(signal)`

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
  apps](signed-in.md#fetch-as-the-visitor).

`api.client` is the current client, or `null`.

## Details

**Reading without subscribing.** `.peek()`, and a `computed` that nobody watches, read what the
cache has and start no request.

**Server rendering.** `await api.preload(todo, id)` before you render. The first read then has the
data.

**Hot reload.** When you edit a module with a live query, the old query is disposed. A module-level
effect in a module that Vite does not run again keeps the old, stopped one. Accept the update there
with `import.meta.hot.accept()`, or reload the page.

**Tests.** `mockLive(shown, [page])` puts data into a live query. See [Testing](testing.md#testing).

---

Next: [Parts that come later](later.md) · [All guides](README.md)
