# Build a small app

Build a todo list from an empty folder: show a list, change a row, add one, load more and test it.
It takes about fifteen minutes. You need Node.js 22.18+ and npm. If you already have an app and an API,
[Setup](setup.md) is shorter.

1. [Start an app and an API](#start-an-app-and-an-api)
2. [Set up TactiQL](#set-up-tactiql)
3. [Show the list](#show-the-list)
4. [Give each row a component](#give-each-row-a-component)
5. [Mark a todo as done](#mark-a-todo-as-done)
6. [Add a todo](#add-a-todo)
7. [Load more](#load-more)
8. [Test it](#test-it)

## Start an app and an API

Create a React app and install a small GraphQL server for it to talk to:

```sh
npm create vite@latest todo-app -- --template react-ts --no-interactive
cd todo-app
npm install
npm install graphql graphql-yoga
```

Save the API's schema. It says which fields exist:

```graphql schema
# schema.graphql
type Query {
  todos(limit: Int, offset: Int): [Todo!]!
}

type Mutation {
  addTodo(text: String!): Todo!
  toggleTodo(id: ID!): Todo!
}

type Todo {
  id: ID!
  text: String!
  status: Status!
}

enum Status {
  OPEN
  DONE
}
```

Save the server. It keeps 25 todos in memory:

```js
// server.mjs
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createSchema, createYoga } from 'graphql-yoga';

const todos = Array.from({ length: 25 }, (_, i) => ({ id: `${25 - i}`, text: `Todo ${25 - i}`, status: 'OPEN' }));

const resolvers = {
  Query: {
    todos: (_, { limit = 10, offset = 0 }) => todos.slice(offset, offset + limit),
  },
  Mutation: {
    addTodo: (_, { text }) => {
      const todo = { id: `${todos.length + 1}`, text, status: 'OPEN' };
      todos.unshift(todo);
      return todo;
    },
    toggleTodo: (_, { id }) => {
      const todo = todos.find((todo) => todo.id === id);
      todo.status = todo.status === 'OPEN' ? 'DONE' : 'OPEN';
      return todo;
    },
  },
};

const schema = createSchema({ typeDefs: readFileSync('schema.graphql', 'utf8'), resolvers });
createServer(createYoga({ schema })).listen(4000);
```

Start it with `node server.mjs` and leave it running.

## Set up TactiQL

In a second terminal, in the same folder:

```sh
npm install @tactiql/runtime @urql/core urql
npm install -D @tactiql/cli @tactiql/compiler @tactiql/vite-plugin
npx --no -- tactiql init
```

`init` reads `schema.graphql` and writes `src/graphql.ts`, which your components import from. It also
writes `src/QueryRoot.tsx`, which shows a loading message and an error with a Retry button, and a first
component, `src/Todos.tsx`, which this guide does not use. Delete it once you have your own.

## Show the list

Write a component that reads five todos, and replace `src/main.tsx`:

```tsx
// src/TodoList.tsx
import { startQuery } from './graphql';

export function TodoList() {
  const todos = startQuery().todos({ limit: 5 });
  return <ul>{todos.map((todo) => <li key={todo.id}>{todo.text}</li>)}</ul>;
}

// src/main.tsx
import { Provider } from '@tactiql/runtime/react';
import { createRoot } from 'react-dom/client';
import { connect } from './graphql';
import { QueryRoot } from './QueryRoot';
import { TodoList } from './TodoList';

const api = connect({ url: 'http://localhost:4000/graphql' });

createRoot(document.getElementById('root')!).render(
  <Provider value={api.client}>
    <QueryRoot><TodoList /></QueryRoot>
  </Provider>,
);
```

Run `npm run dev` and open the address it prints. You see five todos.

You wrote no query. TactiQL wrote one from the fields you read, `id` and `text`. Print it with
`npx --no -- tactiql print src/TodoList.tsx`:

```graphql
query TodoListQuery {
  todos_c05b16f7: todos(limit: 5) {
    __typename
    id
    text
  }
}
```

## Give each row a component

Move the row to a component of its own, and read one more field in it:

```tsx
// src/TodoItem.tsx
import type { Todo } from './graphql';

export function TodoItem({ todo }: { todo: Todo }) {
  return <li>{todo.text} ({todo.status})</li>;
}

// src/TodoList.tsx
import { startQuery } from './graphql';
import { TodoItem } from './TodoItem';

export function TodoList() {
  const todos = startQuery().todos({ limit: 5 });
  return <ul>{todos.map((todo) => <TodoItem key={todo.id} todo={todo} />)}</ul>;
}
```

`status` shows on the page at once. The list's query now includes a fragment with what `TodoItem` reads:

```graphql
query TodoListQuery {
  todos_c05b16f7: todos(limit: 5) {
    __typename
    id
    ...TodoItem_todo
  }
}

fragment TodoItem_todo on Todo {
  __typename
  id
  status
  text
}
```

Remove `({todo.status})` and `status` leaves the query. Put it back before you go on.

## Mark a todo as done

Turn the row into a button that runs a mutation:

```tsx
// src/TodoItem.tsx
import { startMutation, useAction, type Todo } from './graphql';

export function TodoItem({ todo }: { todo: Todo }) {
  const mutation = startMutation();
  const [toggle, saving, error] = useAction(async () => {
    const status = todo.status === 'OPEN' ? 'DONE' : 'OPEN';
    const result = await mutation.toggleTodo({ id: todo.id }, { optimistic: { id: todo.id, status } });
    return result.status;
  });
  return (
    <li>
      <button disabled={saving} onClick={() => toggle()}>{todo.status === 'DONE' ? '✓' : '○'}</button> {todo.text}
      {error && <span role="alert"> Could not save.</span>}
    </li>
  );
}
```

Click a circle. The check mark shows before the server answers, because `optimistic` says what the
result will be. If the request fails, the row goes back and the message shows. Stop the server and click
again to see that. Then start it again.

## Add a todo

```tsx
// src/AddTodo.tsx
import { useState } from 'react';
import { startMutation, useAction } from './graphql';

export function AddTodo() {
  const mutation = startMutation();
  const [text, setText] = useState('');
  const [add, saving, error] = useAction(async () => {
    const todo = await mutation.addTodo({ text });
    setText('');
    return todo.id;
  });
  return (
    <form onSubmit={(event) => { event.preventDefault(); void add(); }}>
      <input aria-label="New todo" value={text} onChange={(event) => setText(event.target.value)} />
      <button disabled={saving || !text}>Add</button>
      {error && <span role="alert"> Could not save.</span>}
    </form>
  );
}

// src/App.tsx
import { AddTodo } from './AddTodo';
import { TodoList } from './TodoList';

export default function App() {
  return <><AddTodo /><TodoList /></>;
}
```

In `src/main.tsx`, import `App` from `./App` in place of `TodoList`, and render
`<QueryRoot><App /></QueryRoot>`.

Add a todo. It shows at the top of the list, although you wrote no code for that. `addTodo` returns a
`Todo`, so TactiQL asks every list of todos on screen again. [The
cache](cache.md#what-a-mutation-asks-again) has the rules, and [Changing lists](lists.md) shows how to
add the row without waiting.

## Load more

The list shows five of 25 todos. `startPages()` in place of `startQuery()` makes it grow:

```tsx
// src/TodoList.tsx
import { startPages } from './graphql';
import { TodoItem } from './TodoItem';

export function TodoList() {
  const feed = startPages(
    (query, offset = 0) => query.todos({ limit: 6, offset }),
    (page, offset) => (page.length > 5 ? offset + 5 : undefined),
  );
  const todos = feed.pages.flatMap((page) => page.slice(0, 5));
  return (
    <>
      <ul>{todos.map((todo) => <TodoItem key={todo.id} todo={todo} />)}</ul>
      {feed.hasMore && <button disabled={feed.loading} onClick={() => feed.loadMore()}>More</button>}
      {feed.error && <button onClick={() => feed.retry()}>Could not load. Try again</button>}
    </>
  );
}
```

The first function reads a page. The second returns where the next one starts, or `undefined` at the
end. It asks for one todo more than it shows: when the sixth comes back, there is another page. If your
API has cursors, see [Lists and pagination](pagination.md#a-feed-with-startpages).

## Test it

Tests need no server. Install the tools:

```sh
npm install -D vitest happy-dom @testing-library/react @testing-library/dom
```

`init` also wrote `src/graphql.testing.ts`. Its `mockClient()` answers from an object you write in the
test:

```tsx
// src/App.test.tsx
import { Provider } from '@tactiql/runtime/react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import App from './App';
import type { Status } from './graphql';
import { mockClient } from './graphql.testing';
import { QueryRoot } from './QueryRoot';

afterEach(cleanup);

it('marks a todo as done', async () => {
  const todo = { id: '1', text: 'Write a test', status: 'OPEN' as Status };
  const client = mockClient({
    query: { todos: () => [todo] },
    mutation: { toggleTodo: () => Object.assign(todo, { status: 'DONE' as Status }) },
  });
  render(<Provider value={client}><QueryRoot><App /></QueryRoot></Provider>);

  fireEvent.click(await screen.findByText('○'));
  await screen.findByText('✓');
  await expect.poll(() => todo.status).toBe('DONE');
});
```

Run it with `npx --no -- vitest run --environment happy-dom`. Vitest uses the TactiQL plugin from your
`vite.config.ts`.

## Before you commit

```sh
npx --no -- tactiql check
npx --no -- tactiql codegen --snapshot
```

`check` reports a read that the compiler can't follow. Run it in CI too. The snapshot,
`tactiql.operations.graphql`, lists every request of your app, so a pull request shows
[what a change costs](costs.md#what-a-change-costs).

To use your own API, replace `schema.graphql` and the address in `connect()`, as in
[Setup](setup.md#setup). Then read [Reading data](queries.md) for what you can write in a component.

---

Next: [Setup and build](setup.md) · [All guides](README.md)
