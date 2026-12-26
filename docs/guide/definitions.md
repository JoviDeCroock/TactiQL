# Definitions and preloading

Run a query from code that isn't a component: preload a page on hover, fetch in a route loader, or
export data from a script.

On this page:

- [Queries outside components](#queries-outside-components): `defineQuery()`, `connect()` and the
  `api`
- [Give a panel its own query](#give-a-panel-its-own-query) to keep lists out of a page preload
- [The same object again, by its key](#the-same-object-again-by-its-key): load more of an object on
  demand
- [Operation directives](#operation-directives), such as Shopify's `@inContext`

To hold a result in signals, see [Queries as signals](signals.md).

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
[own definitions](#give-a-panel-its-own-query).

### What the callback may read

It may read the query root, its argument, module constants and `const` locals made from them
(TACTIQL1092). Pass state, signals and store values as the argument. For several values, use one
object:

```ts fragment
defineQuery((query, { status = null, page = 0 }: Filter = {}) => query.todos({ status, limit: 10, offset: page * 10 }));
```

The callback returns a field, or several in an object or a tuple. When a condition on the argument
excludes every field, nothing is sent, as in [Skip a query](queries.md#skip-a-query).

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
| `live(definition, arg, options?)` | Holds the result in signals. See [Queries as signals](signals.md) |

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
  policy](loading.md#request-policies).
- If the preload failed, the render asks again.

## Give a panel its own query

A page needs the title of a todo. Its panel also shows five comments. If both use
the same definition, even a visitor who never opens the panel pays for the comments.
Use `tactiql print --opportunities` to find lists like this.

Give the two readers separate definitions. The callbacks can be identical. Their
names tell TactiQL which reads belong together. Preload the same definition that
the component starts.

```tsx
// src/details.ts
import { defineQuery } from './graphql';

export const title = defineQuery((query, id: string) => query.todo({ id }));
export const panel = defineQuery((query, id: string) => query.todo({ id }));

// src/Header.tsx
import { startQuery } from './graphql';
import { title } from './details';

export function Header({ id }: { id: string }) {
  const todo = startQuery(title, id);
  return todo ? <h1>{todo.text}</h1> : null;
}

// src/Panel.tsx
import { startQuery } from './graphql';
import { panel } from './details';

export function Panel({ id }: { id: string }) {
  const todo = startQuery(panel, id);
  return <ul>{todo?.comments({ first: 5 }).map(c => <li key={c.id}>{c.body}</li>)}</ul>;
}
```

The header skips the list. Mount `Panel` only when it opens, under its own loading
and error boundaries. Its reads then start the second request.

```graphql
query details_titleQuery($id: ID!) {
  todo_ddac779b: todo(id: $id) {
    id
    text
  }
}

query details_panelQuery($id: ID!) {
  todo_ddac779b: todo(id: $id) {
    comments_6b375b7f: comments(first: 5) {
      body
      id
    }
    id
  }
}
```

To check reuse with the document cache, preload the header, open the panel and
return to the header for the same todo. The last preload should send nothing.

```ts
// src/visits.test.ts
import { requestLog } from '@tactiql/runtime/testing';
import { title, panel } from './details';
import { connect } from './graphql';
import { mockClient } from './graphql.testing';

export async function visitPanel() {
  const client = mockClient({
    query: { todo: ({ id }) => ({ id, text: 'Write', comments: () => [{ id: 'c1', body: 'Ready' }] }) },
  });
  const api = connect(client);
  const log = requestLog(client);
  await api.preload(title, '1');
  await api.preload(panel, '1');
  await api.preload(title, '1');
  return log.sent;
}
```

```text
$ log visitPanel
query details_titleQuery (call: preload)
query details_panelQuery (call: preload)
```

If most visitors open the panel, sharing one definition can save a request and
give both components the same snapshot. Separate requests can see different
versions of the todo, and a normalized cache can still update both readers.
If everyone needs the comments and only their arrival can wait, see
[Loading part of a query later](later.md).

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
parent](nested-lists.md#how-later-pages-find-the-parent). Otherwise you get TACTIQL1348, with the
config line when a field fits.

A few more rules:

- It is a hook. Call it in a component or a hook, not in a list callback (TACTIQL1348).
- It takes the usual [options](loading.md#query-options), and `refetch(more)` refreshes that request
  alone.
- Two components with the same object share one request.
- `keepPrevious` keeps old data of the same object only. For another object the component suspends.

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
cookie](signed-in.md#directive-values-from-a-cookie).

## Details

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

**An object read again by its key:**

- For an object an optimistic insert added, it waits until the mutation returns the real key.
- With Graphcache, inserting a todo makes every row's own query run again. An updater for the
  mutation, even an empty one, prevents that: `updates: { Mutation: { addTodo: () => {} } }`.
- In Next.js, rows under a server component's list are asked while the HTML renders, and once per
  row in the browser after a soft navigation.

---

Next: [Queries as signals](signals.md) · [All guides](README.md)
